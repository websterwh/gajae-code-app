package com.gajae.mobile

import android.content.Context
import android.webkit.CookieManager

/**
 * Remembers the last server origin and accepted certificate fingerprint so the
 * native Compose client can reuse the same server connection and WebView cookie.
 */
data class SavedServer(
  val origin: String,
  val certificate: String?,
)

object ServerConnectionStore {
  private const val PREFS = "native_server"
  private const val KEY_ORIGIN = "origin"
  private const val KEY_CERT = "certificate"
  private const val KEY_TABS = "open_tabs"

  fun save(context: Context, origin: String, certificate: String?) {
    val clean = origin.trim().trimEnd('/')
    if (clean.isEmpty()) return
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().apply {
      putString(KEY_ORIGIN, clean)
      if (certificate.isNullOrBlank()) remove(KEY_CERT) else putString(KEY_CERT, certificate.trim())
      apply()
    }
  }

  fun load(context: Context): SavedServer? {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val origin = prefs.getString(KEY_ORIGIN, null)?.trim()?.trimEnd('/')?.takeIf { it.isNotEmpty() }
      ?: return null
    val cert = prefs.getString(KEY_CERT, null)?.trim()?.takeIf { it.isNotEmpty() }
      ?: AcceptedCertificate.current()
    return SavedServer(origin = origin, certificate = cert)
  }

  fun cookieFor(origin: String): String? {
    return runCatching {
      CookieManager.getInstance().getCookie(origin)?.takeIf { it.isNotBlank() }
    }.getOrNull()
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
}
