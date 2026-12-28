package com.gajae.mobile

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject

private const val UPDATES_DIR = "updates"
private const val MAX_APK_BYTES = 150L * 1024L * 1024L
private const val MAX_JSON_BYTES = 2 * 1024 * 1024
private const val CHECK_TIMEOUT_S = 15L
private const val DOWNLOAD_TIMEOUT_S = 120L

/**
 * Checks GitHub releases for newer `mobile-vX.Y.Z` APKs, verifies SHA-256 and
 * signing certificate, and installs silently through Shizuku when ready or via
 * Android's package installer otherwise.
 */
object AppUpdater {
  private val main = Handler(Looper.getMainLooper())
  private val lock = Any()

  private val client = OkHttpClient.Builder()
    .connectTimeout(CHECK_TIMEOUT_S, TimeUnit.SECONDS)
    .readTimeout(DOWNLOAD_TIMEOUT_S, TimeUnit.SECONDS)
    .followRedirects(false)
    .followSslRedirects(false)
    .build()

  private var state = "idle"
  private var latest: UpdateLogic.UpdateRelease? = null
  private var progress = 0
  private var error: String? = null
  private var busy = false

  fun status(context: Context): JSONObject {
    val shizukuReady = PhoneShell.state(context) == "ready"
    synchronized(lock) {
      return JSONObject()
        .put("version", BuildConfig.VERSION_NAME)
        .put("state", state)
        .put("progress", progress)
        .put("error", error ?: JSONObject.NULL)
        .put("shizukuReady", shizukuReady)
        .put("method", if (shizukuReady) "shizuku" else "system")
        .put("latest", latest?.toJson() ?: JSONObject.NULL)
    }
  }

  fun check(context: Context, done: (JSONObject) -> Unit) {
    val app = context.applicationContext
    synchronized(lock) {
      if (busy) {
        main.post { done(status(app)) }
        return
      }
      busy = true
      state = "checking"
      progress = 0
      error = null
    }
    thread(name = "app-update-check") {
      try {
        val body = fetchText(UpdateLogic.RELEASES_URL, accept = "application/vnd.github+json")
        val candidates = parseCandidates(body)
        val found = UpdateLogic.selectLatestUpdate(candidates, BuildConfig.VERSION_NAME)
        synchronized(lock) {
          latest = found
          state = if (found != null) "available" else "upToDate"
          error = null
        }
        if (found == null) cleanUpdates(app)
      } catch (failure: Exception) {
        synchronized(lock) {
          state = "error"
          error = failure.message ?: "Could not check for updates."
        }
      } finally {
        synchronized(lock) { busy = false }
        main.post { done(status(app)) }
      }
    }
  }

  fun install(context: Context, done: (JSONObject) -> Unit) {
    val app = context.applicationContext
    val release = synchronized(lock) {
      if (busy) {
        main.post { done(status(app)) }
        return
      }
      val candidate = latest
      if (candidate == null) {
        main.post {
          done(
            status(app)
              .put("state", "error")
              .put("error", "Check for updates first.")
          )
        }
        return
      }
      busy = true
      state = "downloading"
      progress = 0
      error = null
      candidate
    }

    thread(name = "app-update-install") {
      var apkFile: File? = null
      var handedToShizuku = false
      try {
        val sumsText = fetchText(release.checksumUrl, accept = "text/plain")
        val expectedHash = UpdateLogic.parseSha256Sums(sumsText, release.apkName)
          ?: throw IOException("Release SHA256SUMS is missing an entry for ${release.apkName}.")

        val dir = File(app.cacheDir, UPDATES_DIR).apply { mkdirs() }
        // Remove stale APKs from earlier checks.
        dir.listFiles()?.forEach { if (it.name != release.apkName) it.delete() }
        val target = File(dir, release.apkName)
        apkFile = target

        val actualHash = downloadAndHash(release.apkUrl, release.apkSize, target)
        if (actualHash != expectedHash) {
          target.delete()
          throw IOException("Downloaded APK failed SHA-256 verification.")
        }

        synchronized(lock) {
          state = "verifying"
          progress = 100
        }
        verifyApk(app, target)

        val useShizuku = PhoneShell.state(app) == "ready"
        if (useShizuku) {
          handedToShizuku = true
          synchronized(lock) { state = "installing" }
          PhoneShell.installApk(app, target) { result ->
            synchronized(lock) {
              busy = false
              result.fold(
                onSuccess = {
                  state = "installing"
                  error = null
                },
                onFailure = { failure ->
                  state = "error"
                  error = failure.message ?: "Shizuku installation failed."
                }
              )
            }
            done(status(app))
          }
          return@thread
        }

        main.post {
          val next = launchSystemInstaller(app, target)
          synchronized(lock) { busy = false }
          done(next)
        }
      } catch (failure: Exception) {
        if (!handedToShizuku) {
          apkFile?.delete()
          synchronized(lock) {
            busy = false
            state = "error"
            error = failure.message ?: "Update failed."
          }
          main.post { done(status(app)) }
        }
      }
    }
  }

  private fun launchSystemInstaller(app: Context, apkFile: File): JSONObject {
    if (!app.packageManager.canRequestPackageInstalls()) {
      val settings = Intent(
        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
        Uri.parse("package:${app.packageName}")
      ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        app.startActivity(settings)
      } catch (_: ActivityNotFoundException) {
        synchronized(lock) {
          state = "error"
          error = "Allow installing apps from Gajae in Android settings."
        }
        return status(app)
      }
      synchronized(lock) {
        state = "needsPermission"
        error = "Allow Gajae to install unknown apps, then tap Install again."
      }
      return status(app)
    }

    val uri = FileProvider.getUriForFile(app, "${app.packageName}.fileprovider", apkFile)
    val intent = Intent(Intent.ACTION_VIEW)
      .setDataAndType(uri, "application/vnd.android.package-archive")
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    return try {
      app.startActivity(intent)
      synchronized(lock) {
        state = "installing"
        error = null
      }
      status(app)
    } catch (_: ActivityNotFoundException) {
      synchronized(lock) {
        state = "error"
        error = "No app installer is available on this phone."
      }
      status(app)
    }
  }

  private fun verifyApk(app: Context, apkFile: File) {
    val pm = app.packageManager
    val flags = PackageManager.GET_SIGNING_CERTIFICATES
    val installed = packageInfo(pm, app.packageName, flags)
      ?: throw IOException("Could not read installed app signature.")
    val archive = archiveInfo(pm, apkFile.absolutePath, flags)
      ?: throw IOException("Downloaded file is not a valid Android APK.")
    if (archive.packageName != app.packageName) {
      throw IOException("Downloaded APK belongs to a different app (${archive.packageName}).")
    }
    if (archive.longVersionCode < installed.longVersionCode) {
      throw IOException("Refusing to downgrade from ${installed.longVersionCode} to ${archive.longVersionCode}.")
    }
    val installedCerts = signingCertDigests(installed)
    val archiveCerts = signingCertDigests(archive)
    if (installedCerts.isEmpty() || archiveCerts.isEmpty()) {
      throw IOException("Could not verify APK signing certificate.")
    }
    if (installedCerts != archiveCerts) {
      throw IOException("Downloaded APK signing certificate does not match the installed app.")
    }
  }

  @Suppress("DEPRECATION")
  private fun packageInfo(pm: PackageManager, name: String, flags: Int): PackageInfo? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      pm.getPackageInfo(name, PackageManager.PackageInfoFlags.of(flags.toLong()))
    } else {
      pm.getPackageInfo(name, flags)
    }

  @Suppress("DEPRECATION")
  private fun archiveInfo(pm: PackageManager, path: String, flags: Int): PackageInfo? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      pm.getPackageArchiveInfo(path, PackageManager.PackageInfoFlags.of(flags.toLong()))
    } else {
      pm.getPackageArchiveInfo(path, flags)
    }

  private fun signingCertDigests(info: PackageInfo): Set<String> {
    val signing = info.signingInfo ?: return emptySet()
    val signers = if (signing.hasMultipleSigners()) {
      signing.apkContentsSigners
    } else {
      signing.signingCertificateHistory
    }
    return signers.orEmpty().mapTo(mutableSetOf()) { cert ->
      MessageDigest.getInstance("SHA-256").digest(cert.toByteArray())
        .joinToString("") { "%02x".format(it) }
    }
  }

  private fun fetchText(url: String, accept: String): String {
    executeWithGitHubRedirects(url, accept) { response ->
      if (!response.isSuccessful) {
        throw IOException("GitHub returned HTTP ${response.code}.")
      }
      val body = response.body ?: throw IOException("Empty response from GitHub.")
      val length = body.contentLength()
      if (length > MAX_JSON_BYTES) throw IOException("GitHub response is too large.")
      val text = body.string()
      if (text.length > MAX_JSON_BYTES) throw IOException("GitHub response is too large.")
      return text
    }
  }

  private fun downloadAndHash(url: String, expectedSize: Long, target: File): String {
    val temp = File(target.parentFile, "${target.name}.part")
    temp.delete()
    if (expectedSize > MAX_APK_BYTES) throw IOException("APK exceeds the maximum allowed size.")
    val digest = MessageDigest.getInstance("SHA-256")
    try {
      executeWithGitHubRedirects(url, accept = "application/octet-stream") { response ->
        if (!response.isSuccessful) {
          throw IOException("Download failed (HTTP ${response.code}).")
        }
        val body = response.body ?: throw IOException("Download body was empty.")
        val total = if (body.contentLength() > 0) body.contentLength() else expectedSize
        var copied = 0L
        body.byteStream().use { input ->
          FileOutputStream(temp).use { output ->
            val buffer = ByteArray(16 * 1024)
            while (true) {
              val read = input.read(buffer)
              if (read < 0) break
              copied += read
              if (copied > MAX_APK_BYTES) throw IOException("APK exceeds the maximum allowed size.")
              digest.update(buffer, 0, read)
              output.write(buffer, 0, read)
              if (total > 0) {
                val pct = ((copied * 100L) / total).toInt().coerceIn(0, 99)
                synchronized(lock) { progress = pct }
              }
            }
          }
        }
      }
      if (!temp.renameTo(target)) {
        temp.copyTo(target, overwrite = true)
        temp.delete()
      }
      return digest.digest().joinToString("") { "%02x".format(it) }
    } catch (error: Exception) {
      temp.delete()
      throw error
    }
  }

  private inline fun <T> executeWithGitHubRedirects(
    startUrl: String,
    accept: String,
    block: (okhttp3.Response) -> T,
  ): T {
    var current = startUrl
    repeat(6) {
      if (!UpdateLogic.isAllowedUpdateUrl(current)) {
        throw IOException("Refused redirect to an untrusted host.")
      }
      val request = Request.Builder()
        .url(current)
        .header("Accept", accept)
        .header("User-Agent", "GajaeMobile/${BuildConfig.VERSION_NAME}")
        .build()
      client.newCall(request).execute().use { response ->
        if (response.isRedirect) {
          val location = response.header("Location")
            ?: throw IOException("Redirect without Location header.")
          current = response.request.url.resolve(location)?.toString()
            ?: throw IOException("Invalid redirect URL.")
          return@use
        }
        return block(response)
      }
    }
    throw IOException("Too many redirects while contacting GitHub.")
  }

  private fun parseCandidates(raw: String): List<UpdateLogic.ReleaseCandidate> {
    val array = JSONArray(raw)
    val candidates = mutableListOf<UpdateLogic.ReleaseCandidate>()
    for (i in 0 until array.length()) {
      val item = array.optJSONObject(i) ?: continue
      val assetsJson = item.optJSONArray("assets") ?: JSONArray()
      val assets = mutableListOf<UpdateLogic.ReleaseAsset>()
      for (j in 0 until assetsJson.length()) {
        val asset = assetsJson.optJSONObject(j) ?: continue
        assets += UpdateLogic.ReleaseAsset(
          name = asset.optString("name"),
          url = asset.optString("browser_download_url"),
          size = asset.optLong("size", 0L),
        )
      }
      candidates += UpdateLogic.ReleaseCandidate(
        tag = item.optString("tag_name"),
        draft = item.optBoolean("draft", false),
        name = item.optString("name"),
        notes = item.optString("body"),
        publishedAt = item.optString("published_at"),
        assets = assets,
      )
    }
    return candidates
  }

  private fun cleanUpdates(app: Context) {
    File(app.cacheDir, UPDATES_DIR).listFiles()?.forEach { it.delete() }
  }

  private fun UpdateLogic.UpdateRelease.toJson(): JSONObject = JSONObject()
    .put("version", version)
    .put("tag", tag)
    .put("name", name)
    .put("notes", notes)
    .put("publishedAt", publishedAt)
    .put("apkName", apkName)
    .put("apkSize", apkSize)
}
