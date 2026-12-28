package com.gajae.mobile

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.webkit.CookieManager
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject

private const val PREFERENCES = "phone-control"
private const val ENABLED_ORIGIN = "origin"
private const val MAX_RETRY_MS = 60_000L
/** Long enough for a screen that is turned straight back on. */
private const val LOCKED_MS = 10_000L
private const val CLOSE_LOCKED = 4001

/**
 * Carries agent actions from the server to [PhoneControlService]. It is native
 * rather than part of the page because Android suspends the page while the
 * agent works in another app. A locked phone cannot be controlled, so it does
 * not stay connected either: an open connection would keep waking it. Everything here runs on the main thread.
 */
object PhoneLink {
  private val main = Handler(Looper.getMainLooper())
  // A redirect must not carry the session cookie to another server.
  private val client = OkHttpClient.Builder()
    // Reverse proxies commonly drop a connection after 60 quiet seconds.
    .pingInterval(50, TimeUnit.SECONDS)
    .followRedirects(false)
    .build()
  private val connect = Runnable { open() }
  private val sleep = Runnable {
    if (usable()) return@Runnable
    main.removeCallbacks(connect)
    val closing = socket
    socket = null
    closing?.close(CLOSE_LOCKED, null)
  }
  private val screen = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (!usable()) {
        main.postDelayed(sleep, LOCKED_MS)
        return
      }
      main.removeCallbacks(sleep)
      if (socket != null) return
      retryMs = 1_000L
      main.removeCallbacks(connect)
      open()
    }
  }
  private var context: Context? = null
  private var origin: String? = null
  private var userAgent = ""
  private var socket: WebSocket? = null
  private var retryMs = 1_000L

  val active: Boolean get() = origin != null

  fun start(context: Context, origin: String, userAgent: String): Boolean {
    if (active) stop()
    if (!PhoneControlService.startControl { disconnect() }) return false
    this.context = context.applicationContext
    this.origin = origin
    this.userAgent = userAgent
    remember(origin)
    retryMs = 1_000L
    this.context?.registerReceiver(screen, IntentFilter(Intent.ACTION_SCREEN_OFF).apply {
      addAction(Intent.ACTION_SCREEN_ON)
      addAction(Intent.ACTION_USER_PRESENT)
    })
    open()
    return true
  }

  /** Continues after the app was restarted, but only for the server it was allowed for. */
  fun resume(context: Context, origin: String, userAgent: String) {
    if (this.origin == origin) return
    if (active) stop()
    val enabled = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getString(ENABLED_ORIGIN, null)
    if (enabled == origin && PhoneControlService.available()) start(context, origin, userAgent)
  }

  fun stop() {
    disconnect()
    PhoneControlService.stopControl()
  }

  private fun disconnect() {
    if (!active) return
    remember(null)
    origin = null
    context?.unregisterReceiver(screen)
    main.removeCallbacks(connect)
    main.removeCallbacks(sleep)
    val closing = socket
    socket = null
    closing?.close(1000, null)
  }

  private fun remember(origin: String?) {
    context?.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)?.edit()
      ?.putString(ENABLED_ORIGIN, origin)?.apply()
  }

  private fun usable(): Boolean {
    val context = context ?: return false
    return context.getSystemService(PowerManager::class.java).isInteractive &&
      !context.getSystemService(KeyguardManager::class.java).isKeyguardLocked
  }

  private fun open() {
    val server = origin ?: return
    if (!usable()) return
    val request = Request.Builder()
      .url("$server/phone")
      .header("Origin", server)
      .header("User-Agent", userAgent)
    CookieManager.getInstance().getCookie(server)?.let { request.header("Cookie", it) }
    socket = AcceptedCertificate.trust(client).newWebSocket(request.build(), Listener())
  }

  private fun lost(from: WebSocket) {
    if (socket !== from) return
    socket = null
    main.postDelayed(connect, retryMs)
    retryMs = (retryMs * 2).coerceAtMost(MAX_RETRY_MS)
  }

  private fun receive(from: WebSocket, raw: String) {
    if (socket !== from) return
    val frame = JSONObject(raw)
    val id = frame.getString("id")
    when (frame.getString("type")) {
      "action" -> PhoneControlService.request(frame.getJSONObject("action")) { reply ->
        from.send(JSONObject(reply.toString()).put("id", id).toString())
      }
      "cancel" -> PhoneControlService.cancelRequest()
    }
  }

  private class Listener : WebSocketListener() {
    override fun onOpen(webSocket: WebSocket, response: Response) {
      main.post { if (socket === webSocket) retryMs = 1_000L }
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
      main.post { receive(webSocket, text) }
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
      webSocket.close(1000, null)
      main.post {
        // 4000: the user enabled another phone, so this one must not fight for the slot.
        if (code == 4000 && socket === webSocket) stop() else lost(webSocket)
      }
    }

    override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) {
      main.post { lost(webSocket) }
    }
  }
}
