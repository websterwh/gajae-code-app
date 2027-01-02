package com.gajae.mobile

import android.Manifest
import android.app.Activity
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.WebView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.app.NotificationManagerCompat
import androidx.core.view.inputmethod.InputContentInfoCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginManager
import java.io.OutputStream
import kotlin.concurrent.thread
import org.json.JSONObject
import org.unifiedpush.android.connector.UnifiedPush

const val ACTION_CHANGE_SERVER = "com.gajae.mobile.CHANGE_SERVER"
private const val BRIDGE = "GajaeMobile"
private const val CONNECT_SCREEN = "http://tauri.localhost/index.html"

@InvokeArg
class AddressArgs {
  lateinit var origin: String
  var certificate: String? = null
}

@InvokeArg
class AttachArgs {
  lateinit var origin: String
  var certificate: String? = null
  /** A second address of the same server. */
  var other: AddressArgs? = null
}

@InvokeArg
class OpenArgs {
  lateinit var url: String
}

@InvokeArg
class MessageArgs {
  lateinit var text: String
}

@InvokeArg
class ProbeArgs {
  lateinit var origin: String
  var certificate: String? = null
}

private class Download(val uri: Uri, val stream: OutputStream)

/**
 * Native features for the app. Rust calls the commands; the Gajae page reaches
 * only [onPageMessage], through a listener limited to the configured origin.
 */
@TauriPlugin
class ShellPlugin(private val activity: Activity) : Plugin(activity) {
  private var webView: WebView? = null
  private var origin: String? = null
  private var addresses = emptyList<PhoneLink.Address>()
  private var page: JavaScriptReplyProxy? = null
  private var dropHistory = false
  private var changeServer = false
  private var pendingSession: String? = null
  private var signIn: Invoke? = null
  private val downloads = HashMap<String, Download>()
  private val voice = VoiceCapture(activity)
  private var voicePage: JavaScriptReplyProxy? = null

  override fun load(webView: WebView) {
    this.webView = webView
    // Selects the longer sign-in lifetime on the server; it grants nothing.
    webView.settings.userAgentString += " GajaeMobile/${BuildConfig.VERSION_NAME}"
    webView.setDownloadListener { url, userAgent, disposition, mime, _ ->
      downloadFromServer(url, userAgent, disposition, mime)
    }
    webView.setTag(R.id.image_paste_handler, ImagePaste.Handler(::pasteImage))
    receive((activity as MainActivity).freshIntent)
    maybeRequestNotificationsOnFirstLaunch()
  }

  private fun maybeRequestNotificationsOnFirstLaunch() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    if (NotificationManagerCompat.from(activity).areNotificationsEnabled()) return
    val prefs = activity.getSharedPreferences("shell", Activity.MODE_PRIVATE)
    if (prefs.getBoolean("asked_notifications", false)) return
    prefs.edit().putBoolean("asked_notifications", true).apply()
    PluginManager.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) { }
  }

  override fun onNewIntent(intent: Intent) {
    intent.data?.takeIf { it.scheme == activity.packageName && it.host == "signed-in" }?.let {
      endSignIn(it.toString())
      return
    }
    receive(intent)
    if (changeServer) {
      voice.stop()
      webView?.loadUrl(CONNECT_SCREEN)
    }
    val session = pendingSession ?: return
    page?.let {
      it.postMessage(JSONObject().put("event", "navigate").put("sessionId", session).toString())
      pendingSession = null
    }
  }

  private fun receive(intent: Intent?) {
    if (intent?.action == ACTION_CHANGE_SERVER) changeServer = true
    validSessionId(intent?.getStringExtra(EXTRA_SESSION_ID))?.let { pendingSession = it }
  }

  /** A finished sign-in arrives as a new intent first, so this means the tab was closed. */
  override fun onResume(activity: AppCompatActivity) = endSignIn(null)

  private fun endSignIn(url: String?) {
    signIn?.resolve(JSObject().put("url", url ?: JSONObject.NULL))
    signIn = null
  }

  /** The provider's page in a browser tab over the app: passkeys and SSO work there. */
  @Command
  fun signIn(invoke: Invoke) {
    val uri = Uri.parse(invoke.parseArgs(OpenArgs::class.java).url)
    activity.runOnUiThread {
      endSignIn(null)
      try {
        CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(activity, uri)
        signIn = invoke
      } catch (_: ActivityNotFoundException) {
        invoke.reject("Install a web browser to sign in.")
      }
    }
  }

  override fun onPause(activity: AppCompatActivity) {
    voice.pause()
    // Android writes cookies lazily; a killed app must still be signed in.
    CookieManager.getInstance().flush()
  }

  override fun onDestroy(activity: AppCompatActivity) {
    voice.stop()
    webView?.setTag(R.id.image_paste_handler, null)
    page = null
  }

  private fun pasteImage(content: InputContentInfoCompat): Boolean {
    val target = page ?: return false
    val capture = java.util.UUID.randomUUID().toString()
    target.postMessage(JSONObject().put("event", "paste.begin").put("capture", capture).toString())
    thread(name = "image-paste") {
      val event = runCatching {
        ImagePaste.event(activity, content.contentUri, content.description.getMimeType(0), capture)
      }
      runCatching { content.releasePermission() }
      activity.runOnUiThread {
        if (page !== target) return@runOnUiThread
        event.onSuccess(target::postMessage)
          .onFailure {
            target.postMessage(JSONObject().put("event", "paste.image").put("capture", capture).toString())
            Toast.makeText(activity, R.string.image_paste_failed, Toast.LENGTH_LONG).show()
          }
      }
    }
    return true
  }

  override fun onWebViewHistoryChanged(webView: WebView) {
    if (dropHistory && webView.url?.startsWith("$origin/") == true) {
      // Back must leave the app, not return to the connect screen.
      dropHistory = false
      webView.clearHistory()
    }
  }

  /** Whether the user asked to change servers, cleared once read. */
  @Command
  fun takeChangeServer(invoke: Invoke) {
    invoke.resolve(JSObject().put("requested", changeServer))
    changeServer = false
  }

  @Command
  fun attach(invoke: Invoke) {
    val args = invoke.parseArgs(AttachArgs::class.java)
    val next = args.origin
    activity.runOnUiThread {
      val view = webView
      if (view == null || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
        invoke.reject("Update Android System WebView to use Gajae.")
        return@runOnUiThread
      }
      voice.stop()
      WebViewCompat.removeWebMessageListener(view, BRIDGE)
      page = null
      WebViewCompat.addWebMessageListener(view, BRIDGE, setOf(next)) { _, message, _, isMainFrame, reply ->
        if (isMainFrame) message.data?.let { onPageMessage(it, reply) }
      }
      AcceptedCertificate.use(next, args.certificate)
      view.clearSslPreferences()
      origin = next
      dropHistory = true
      addresses = listOfNotNull(
        PhoneLink.Address(next, args.certificate),
        args.other?.let { PhoneLink.Address(it.origin, it.certificate) }
      )
      PhoneLink.resume(activity, addresses, view.settings.userAgentString)
      invoke.resolve()
    }
  }

  /** The previous server must stop reaching this phone. */
  @Command
  fun forgetPush(invoke: Invoke) {
    activity.runOnUiThread {
      PhoneLink.stop(activity)
      if (PushStore.read(activity) != null) UnifiedPush.unregister(activity)
      PushStore.write(activity, null)
      invoke.resolve()
    }
  }

  @Command
  fun openExternal(invoke: Invoke) {
    val uri = Uri.parse(invoke.parseArgs(OpenArgs::class.java).url)
    if (uri.scheme !in setOf("https", "http", "mailto", "tel")) {
      invoke.reject("Unsupported link.")
      return
    }
    try {
      activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
      invoke.resolve()
    } catch (_: ActivityNotFoundException) {
      invoke.reject("No app can open this link.")
    }
  }

  @Command
  fun showMessage(invoke: Invoke) {
    val text = invoke.parseArgs(MessageArgs::class.java).text
    activity.runOnUiThread { Toast.makeText(activity, text, Toast.LENGTH_LONG).show() }
    invoke.resolve()
  }

  @Command
  fun probeServer(invoke: Invoke) {
    val args = invoke.parseArgs(ProbeArgs::class.java)
    val userAgent = "GajaeMobile/${BuildConfig.VERSION_NAME}"
    thread(name = "server-probe") {
      val result = ServerProbe.probe(args.origin, args.certificate, userAgent)
      invoke.resolve(JSObject(result.toString()))
    }
  }

  @Command
  fun updateStatus(invoke: Invoke) {
    invoke.resolve(JSObject(AppUpdater.status(activity).toString()))
  }

  @Command
  fun checkUpdate(invoke: Invoke) {
    AppUpdater.check(activity) { status -> invoke.resolve(JSObject(status.toString())) }
  }

  @Command
  fun installUpdate(invoke: Invoke) {
    AppUpdater.install(activity) { status -> invoke.resolve(JSObject(status.toString())) }
  }

  private fun onPageMessage(raw: String, reply: JavaScriptReplyProxy) {
    val request = JSONObject(raw)
    val id = request.getInt("id")
    val succeed = { value: Any? ->
      reply.postMessage(JSONObject().put("id", id).put("value", value ?: JSONObject.NULL).toString())
    }
    val fail = { error: String ->
      reply.postMessage(JSONObject().put("id", id).put("error", error).toString())
    }
    if (voicePage !== reply) {
      // Each document has its own proxy: the page that was recording is gone.
      voice.stop()
      voicePage = reply
    }
    try {
      when (request.getString("op")) {
        "hello" -> {
          page = reply
          val restored = (activity as MainActivity).takePage()
          succeed(JSONObject().put("sessionId", pendingSession ?: JSONObject.NULL).put("path", restored ?: JSONObject.NULL))
          pendingSession = null
        }
        "server.change" -> {
          changeServer = true
          voice.stop()
          succeed(null)
          webView?.loadUrl(CONNECT_SCREEN)
        }
        "phone.status" -> succeed(phoneStatus())
        "phone.start" -> {
          val view = webView
          if (view != null && PhoneLink.start(activity, addresses, view.settings.userAgentString)) {
            succeed(phoneStatus())
          } else {
            fail("Turn on Gajae in Android's accessibility settings first.")
          }
        }
        "phone.stop" -> {
          PhoneLink.stop(activity)
          succeed(phoneStatus())
        }
        "phone.accessibility" -> {
          activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
          succeed(null)
        }
        "phone.enable" -> PhoneShell.enableAccessibility(activity) { enabled ->
          if (enabled) whenAvailable { succeed(phoneStatus()) } else fail("Shizuku could not turn on accessibility access.")
        }
        "phone.shell" ->
          if (PhoneShell.state(activity) == "denied") {
            PhoneShell.requestPermission(activity) { succeed(phoneStatus()) }
          } else {
            PhoneShell.open(activity)
            succeed(phoneStatus())
          }
        "voice.start" ->
          voice.start(request.getString("capture"), { reply.postMessage(it.toString()) }, { succeed(null) }, fail)
        "voice.stop" -> {
          voice.stop(request.getString("capture"))
          succeed(null)
        }
        "push.current" -> succeed(PushStore.read(activity)?.let(PushStore::describe))
        "push.subscribe" -> subscribe(request.getString("publicKey"), succeed, fail)
        "push.unsubscribe" -> {
          UnifiedPush.unregister(activity)
          PushStore.write(activity, null)
          succeed(null)
        }
        "download.begin" -> succeed(beginDownload(request.getString("name"), request.getString("mime")))
        "download.chunk" -> {
          val target = downloads.getValue(request.getString("download"))
          target.stream.write(Base64.decode(request.getString("data"), Base64.DEFAULT))
          succeed(null)
        }
        "download.end" -> {
          endDownload(request.getString("download"), request.getBoolean("complete"))
          succeed(null)
        }
        "update.status" -> succeed(AppUpdater.status(activity))
        "update.check" -> AppUpdater.check(activity) { status -> succeed(status) }
        "update.install" -> AppUpdater.install(activity) { status -> succeed(status) }
        else -> fail("Unknown request.")
      }
    } catch (error: Exception) {
      fail(error.message ?: error.javaClass.simpleName)
    }
  }

  private fun phoneStatus() = JSONObject()
    .put("active", PhoneLink.active)
    .put("available", PhoneControlService.available())
    .put("shell", PhoneShell.state(activity))

  /** Android connects a service shortly after it is turned on. */
  private fun whenAvailable(attempts: Int = 20, then: () -> Unit) {
    if (attempts == 0 || PhoneControlService.available()) return then()
    Handler(Looper.getMainLooper()).postDelayed({ whenAvailable(attempts - 1, then) }, 150)
  }

  private fun subscribe(publicKey: String, succeed: (Any?) -> Unit, fail: (String) -> Unit) {
    val register = {
      UnifiedPush.tryUseCurrentOrDefaultDistributor(activity) { found ->
        // Without a UnifiedPush app, the embedded distributor uses Play services.
        if (!found) UnifiedPush.saveDistributor(activity, activity.packageName)
        PushStore.onSettled = { subscription, error ->
          PushStore.onSettled = null
          if (subscription != null) succeed(PushStore.describe(subscription)) else fail(error ?: "Push registration failed.")
        }
        try {
          UnifiedPush.register(activity, vapid = publicKey)
        } catch (error: UnifiedPush.VapidNotValidException) {
          PushStore.onSettled = null
          fail("The server's push key is invalid.")
        }
      }
    }
    if (NotificationManagerCompat.from(activity).areNotificationsEnabled()) {
      register()
    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      PluginManager.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) { granted ->
        if (granted.values.all { it }) register() else fail("notifications-denied")
      }
    } else {
      fail("notifications-denied")
    }
  }

  private fun beginDownload(name: String, mime: String): String {
    val values = ContentValues().apply {
      put(MediaStore.Downloads.DISPLAY_NAME, name.substringAfterLast('/').ifEmpty { "download" })
      put(MediaStore.Downloads.MIME_TYPE, mime.ifEmpty { "application/octet-stream" })
      put(MediaStore.Downloads.IS_PENDING, 1)
    }
    val resolver = activity.contentResolver
    val uri = checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)) {
      "Could not create the download."
    }
    downloads[uri.toString()] = Download(uri, checkNotNull(resolver.openOutputStream(uri)))
    return uri.toString()
  }

  private fun endDownload(key: String, complete: Boolean) {
    val target = downloads.remove(key) ?: return
    target.stream.close()
    val resolver = activity.contentResolver
    if (!complete) {
      resolver.delete(target.uri, null, null)
      return
    }
    resolver.update(target.uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
    Toast.makeText(activity, R.string.download_saved, Toast.LENGTH_SHORT).show()
  }

  /** Ordinary attachment links. The session cookie goes to the configured server only. */
  private fun downloadFromServer(url: String, userAgent: String, disposition: String?, mime: String?) {
    if (!url.startsWith("$origin/")) return
    val name = URLUtil.guessFileName(url, disposition, mime)
    AcceptedCertificate.current()?.let { return downloadPinned(url, it, userAgent, name, mime.orEmpty()) }
    val request = DownloadManager.Request(Uri.parse(url))
      .setMimeType(mime)
      .addRequestHeader("User-Agent", userAgent)
      .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
      .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
    CookieManager.getInstance().getCookie(url)?.let { request.addRequestHeader("Cookie", it) }
    activity.getSystemService(DownloadManager::class.java).enqueue(request)
  }

  private fun downloadPinned(url: String, fingerprint: String, userAgent: String, name: String, mime: String) {
    val headers = mutableMapOf("User-Agent" to userAgent)
    CookieManager.getInstance().getCookie(url)?.let { headers["Cookie"] = it }
    val key = beginDownload(name, mime)
    val target = downloads.getValue(key).stream
    thread {
      val result = runCatching { AcceptedCertificate.download(url, fingerprint, headers, target) }
      activity.runOnUiThread {
        endDownload(key, result.isSuccess)
        if (result.isFailure) Toast.makeText(activity, R.string.download_failed, Toast.LENGTH_LONG).show()
      }
    }
  }
}
