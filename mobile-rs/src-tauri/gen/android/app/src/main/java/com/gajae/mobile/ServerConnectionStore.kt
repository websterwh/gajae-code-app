package com.gajae.mobile

import android.content.Context
import android.webkit.CookieManager
import java.io.File
import org.json.JSONObject

/**
 * Remembers server origin(s), accepted certificate fingerprints, open tabs,
 * and theme preference so the Compose client runs natively without WebView.
 */
data class SavedServer(
  val origin: String,
  val certificate: String?,
  val localOrigin: String? = null,
  val localCertificate: String? = null,
)

object ServerConnectionStore {
  private const val PREFS = "native_server"
  private const val KEY_ORIGIN = "origin"
  private const val KEY_CERT = "certificate"
  private const val KEY_LOCAL_ORIGIN = "local_origin"
  private const val KEY_LOCAL_CERT = "local_certificate"
  private const val KEY_TABS = "open_tabs"
  private const val KEY_THEME = "theme_mode"

  fun save(
    context: Context,
    origin: String,
    certificate: String?,
    localOrigin: String? = null,
    localCertificate: String? = null,
  ) {
    val clean = origin.trim().trimEnd('/')
    if (clean.isEmpty()) return
    val cleanLocal = localOrigin?.trim()?.trimEnd('/')?.takeIf { it.isNotEmpty() }
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().apply {
      putString(KEY_ORIGIN, clean)
      if (certificate.isNullOrBlank()) remove(KEY_CERT) else putString(KEY_CERT, certificate.trim())
      if (cleanLocal == null) {
        remove(KEY_LOCAL_ORIGIN)
        remove(KEY_LOCAL_CERT)
      } else {
        putString(KEY_LOCAL_ORIGIN, cleanLocal)
        if (localCertificate.isNullOrBlank()) remove(KEY_LOCAL_CERT) else putString(KEY_LOCAL_CERT, localCertificate.trim())
      }
      apply()
    }
    AcceptedCertificate.use(clean, certificate?.trim()?.takeIf { it.isNotEmpty() })
  }

  fun clear(context: Context) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
      .remove(KEY_ORIGIN)
      .remove(KEY_CERT)
      .remove(KEY_LOCAL_ORIGIN)
      .remove(KEY_LOCAL_CERT)
      .apply()
  }

  fun load(context: Context): SavedServer? {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val storedOrigin = prefs.getString(KEY_ORIGIN, null)?.trim()?.trimEnd('/')?.takeIf { it.isNotEmpty() }
    if (storedOrigin != null) {
      val cert = prefs.getString(KEY_CERT, null)?.trim()?.takeIf { it.isNotEmpty() }
        ?: AcceptedCertificate.current()
      val localOrigin = prefs.getString(KEY_LOCAL_ORIGIN, null)?.trim()?.trimEnd('/')?.takeIf { it.isNotEmpty() }
      val localCert = prefs.getString(KEY_LOCAL_CERT, null)?.trim()?.takeIf { it.isNotEmpty() }
      AcceptedCertificate.use(storedOrigin, cert)
      return SavedServer(
        origin = storedOrigin,
        certificate = cert,
        localOrigin = localOrigin,
        localCertificate = localCert,
      )
    }
    // Upgrade fallback: import existing Tauri settings.json if present.
    return loadFromTauriSettings(context)?.also { imported ->
      save(context, imported.origin, imported.certificate, imported.localOrigin, imported.localCertificate)
    }
  }

  private fun loadFromTauriSettings(context: Context): SavedServer? {
    val candidates = listOf(
      File(context.filesDir, "settings.json"),
      File(context.filesDir.parentFile, "app_config/settings.json"),
      File(context.noBackupFilesDir, "settings.json"),
    )
    val file = candidates.firstOrNull { it.isFile } ?: return null
    return runCatching {
      val obj = JSONObject(file.readText())
      val usingLocal = obj.optBoolean("usingLocal", false)
      val serverUrl = obj.optString("serverUrl").trim().trimEnd('/').takeIf { it.isNotEmpty() }
      val localUrl = obj.optString("localUrl").trim().trimEnd('/').takeIf { it.isNotEmpty() }
      val activeRaw = (if (usingLocal && localUrl != null) localUrl else serverUrl) ?: return null
      val otherRaw = if (usingLocal) serverUrl else localUrl
      val activeOrigin = normalizeServerOrigin(activeRaw) ?: return null
      val otherOrigin = otherRaw?.let(::normalizeServerOrigin)
      val certs = obj.optJSONObject("certificates")
      val activeCert = certs?.optString(activeOrigin)?.trim()?.takeIf { it.isNotEmpty() }
      val otherCert = otherOrigin?.let { certs?.optString(it)?.trim()?.takeIf { c -> c.isNotEmpty() } }
      SavedServer(
        origin = activeOrigin,
        certificate = activeCert,
        localOrigin = otherOrigin,
        localCertificate = otherCert,
      )
    }.getOrNull()
  }

  fun cookieFor(origin: String): String? {
    return runCatching {
      CookieManager.getInstance().getCookie(origin)?.takeIf { it.isNotBlank() }
    }.getOrNull()
  }

  fun storeCookies(origin: String, setCookies: List<String>) {
    if (setCookies.isEmpty()) return
    runCatching {
      val manager = CookieManager.getInstance()
      setCookies.forEach { header -> manager.setCookie(origin, header) }
      manager.flush()
    }
  }

  fun clearCookies(origin: String) {
    runCatching {
      val manager = CookieManager.getInstance()
      val existing = manager.getCookie(origin).orEmpty()
      existing.split(';').forEach { part ->
        val name = part.substringBefore('=').trim()
        if (name.isNotEmpty()) {
          manager.setCookie(origin, "$name=; Max-Age=0; Path=/")
        }
      }
      manager.flush()
    }
  }

  fun saveOpenTabs(context: Context, origin: String, tabIds: List<String>) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
      .putString("${KEY_TABS}_$origin", tabIds.joinToString("\n"))
      .apply()
  }

  fun loadOpenTabs(context: Context, origin: String): List<String> {
    val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      .getString("${KEY_TABS}_$origin", null)
      ?: return emptyList()
    return raw.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
  }

  fun saveThemeMode(context: Context, mode: ThemeMode) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
      .putString(KEY_THEME, mode.id)
      .apply()
  }

  fun loadThemeMode(context: Context): ThemeMode {
    val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_THEME, null)
    return ThemeMode.fromId(raw)
  }

  /** Session tabs are a per-device choice and off by default, as on the web. */
  fun loadTabPreferences(context: Context): SessionTabPreferences {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    return SessionTabPreferences(
      enabled = prefs.getBoolean("session_tabs_enabled", false),
      sync = prefs.getBoolean("session_tabs_sync", true),
    )
  }

  fun saveTabPreferences(context: Context, value: SessionTabPreferences) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
      .putBoolean("session_tabs_enabled", value.enabled)
      .putBoolean("session_tabs_sync", value.sync)
      .apply()
  }

  fun loadToolDensity(context: Context): ToolOutputDensity {
    val saved = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("tool_density", null)
    return ToolOutputDensity.entries.firstOrNull { it.name == saved } ?: ToolOutputDensity.NORMAL
  }

  fun saveToolDensity(context: Context, value: ToolOutputDensity) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("tool_density", value.name).apply()
  }

  /** Per device, as the web keeps it in localStorage. */
  fun loadFontSize(context: Context): InterfaceFontSize {
    val saved = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("interface_font_size", null)
    return InterfaceFontSize.entries.firstOrNull { it.id == saved } ?: InterfaceFontSize.MEDIUM
  }

  fun saveFontSize(context: Context, value: InterfaceFontSize) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("interface_font_size", value.id).apply()
  }

  /** Per device, as the web keeps it in localStorage. */
  fun loadProjectSortOrder(context: Context): ProjectSortOrder {
    val saved = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("project_sort_order", null)
    return ProjectSortOrder.entries.firstOrNull { it.id == saved } ?: ProjectSortOrder.DATE
  }

  fun saveProjectSortOrder(context: Context, value: ProjectSortOrder) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("project_sort_order", value.id).apply()
  }
}

data class SessionTabPreferences(val enabled: Boolean = false, val sync: Boolean = true)
