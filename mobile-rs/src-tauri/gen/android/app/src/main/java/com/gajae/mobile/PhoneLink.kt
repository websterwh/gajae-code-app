package com.gajae.mobile

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.webkit.CookieManager
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject

private const val PREFERENCES = "phone-control"
private const val ADDRESSES = "addresses"
private const val USER_AGENT = "userAgent"
/** Leaves time for the other address before the server stops waiting. */
private const val CONNECT_TIMEOUT_S = 5L
/** Enough for a sleeping phone to connect and say that it is locked. */
private const val WAKE_LOCK_MS = 10_000L

/**
 * Carries agent actions from the server to [PhoneControlService]. It is native
 * rather than part of the page because Android suspends the page while the
 * agent works in another app. [PhoneConnection] decides when it is connected:
 * an open connection keeps waking the phone. Everything here runs on the main thread.
 */
object PhoneLink {
  /** [certificate] is the fingerprint of the untrusted one the user accepted. */
  data class Address(val origin: String, val certificate: String?)

  /** The server that may control this phone, with the address that worked last in front. */
  private data class Server(val addresses: List<Address>, val userAgent: String)

  private val main = Handler(Looper.getMainLooper())
  // A redirect must not carry the session cookie to another server.
  private val client = OkHttpClient.Builder()
    // Reverse proxies commonly drop a connection after 60 quiet seconds.
    .pingInterval(50, TimeUnit.SECONDS)
    .connectTimeout(CONNECT_TIMEOUT_S, TimeUnit.SECONDS)
    .followRedirects(false)
    .build()
  private val screen = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = connection.screenChanged()
  }
  private var watching = false
  private var context: Context? = null
  private var server: Server? = null
  private var socket: WebSocket? = null
  private var reached = false
  private var activeRun: String? = null

  private val connection: PhoneConnection = PhoneConnection(object : PhoneConnection.Port {
    private val timers = PhoneConnection.Timer.entries.associateWith { Runnable { connection.expired(it) } }

    override fun now(): Long = SystemClock.elapsedRealtime()

    override fun usable(): Boolean = context?.let { isUsable(it) } ?: false

    override fun open() = this@PhoneLink.open()

    override fun close(code: Int) {
      val closing = socket
      socket = null
      endActions()
      closing?.close(code, null)
    }

    override fun watchScreen(on: Boolean) {
      if (on == watching) return
      val context = context ?: return
      watching = on
      if (!on) return context.unregisterReceiver(screen)
      context.registerReceiver(screen, IntentFilter(Intent.ACTION_SCREEN_OFF).apply {
        addAction(Intent.ACTION_SCREEN_ON)
        addAction(Intent.ACTION_USER_PRESENT)
      })
    }

    override fun schedule(timer: PhoneConnection.Timer, delayMs: Long) {
      cancel(timer)
      main.postDelayed(timers.getValue(timer), delayMs)
    }

    override fun cancel(timer: PhoneConnection.Timer) = main.removeCallbacks(timers.getValue(timer))
  })

  /** Whether the user allows control. The phone need not be connected. */
  val active: Boolean get() = server != null

  fun start(context: Context, addresses: List<Address>, userAgent: String): Boolean {
    stop(context)
    return arm(context, Server(addresses, userAgent))
  }

  /** The app connected to a server. Control continues only for the one it was allowed for. */
  fun resume(context: Context, addresses: List<Address>, userAgent: String) {
    val allowed = saved(context) ?: return
    if (allowed.addresses.none { known -> addresses.any { it.origin == known.origin } }) return stop(context)
    val next = Server(addresses, userAgent)
    if (active) {
      server = next
      remember(context, next)
    } else if (!arm(context, next)) {
      remember(context, next) // For restore(), once Android has connected the service.
    }
  }

  /** Continues after the process was restarted, possibly without the app being opened. */
  fun restore(context: Context) {
    if (active) return
    arm(context, saved(context) ?: return)
  }

  fun stop(context: Context) {
    disarm(context)
    PhoneControlService.stopControl()
  }

  /** An agent needs the phone. The service may still be connecting; then [restore] continues. */
  fun wake(context: Context) {
    if (saved(context) == null) return
    if (!isUsable(context)) {
      context.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "gajae:phone-wake")
        .acquire(WAKE_LOCK_MS)
    }
    connection.wake()
  }

  /** May be called on any thread. */
  fun pushChanged(context: Context) {
    val app = context.applicationContext
    main.post { connection.setOnDemand(canBeWoken(app)) }
  }

  private fun canBeWoken(context: Context) = PushStore.read(context) != null

  private fun arm(context: Context, next: Server): Boolean {
    val app = context.applicationContext
    if (!PhoneControlService.startControl { revoked -> if (revoked) disarm(app) else pause() }) return false
    this.context = app
    server = next
    remember(app, next)
    connection.arm(canBeWoken(app))
    return true
  }

  private fun disarm(context: Context) {
    remember(context, null)
    pause()
  }

  /** Disconnects but stays allowed: [restore] continues when Android starts the service again. */
  private fun pause() {
    server = null
    connection.disarm()
  }

  private fun preferences(context: Context) = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  private fun remember(context: Context, server: Server?) {
    val addresses = server?.addresses?.map {
      JSONObject().put("origin", it.origin).put("certificate", it.certificate ?: JSONObject.NULL)
    }
    preferences(context).edit()
      .putString(ADDRESSES, addresses?.let { JSONArray(it).toString() })
      .putString(USER_AGENT, server?.userAgent)
      .apply()
  }

  private fun saved(context: Context): Server? {
    val preferences = preferences(context)
    val userAgent = preferences.getString(USER_AGENT, null) ?: return null
    val addresses = JSONArray(preferences.getString(ADDRESSES, null) ?: return null)
    return Server((0 until addresses.length()).map(addresses::getJSONObject).map {
      Address(it.getString("origin"), if (it.isNull("certificate")) null else it.getString("certificate"))
    }, userAgent)
  }

  private fun isUsable(context: Context): Boolean =
    context.getSystemService(PowerManager::class.java).isInteractive &&
      !context.getSystemService(KeyguardManager::class.java).isKeyguardLocked

  private fun open() {
    val (addresses, userAgent) = server ?: return
    val (origin, certificate) = addresses.first()
    reached = false
    val request = Request.Builder()
      // The server lets go of a phone only if it can wake it again.
      .url("$origin/phone${if (connection.onDemand) "?ondemand=1" else ""}")
      .header("Origin", origin)
      .header("User-Agent", userAgent)
    CookieManager.getInstance().getCookie(origin)?.let { request.header("Cookie", it) }
    socket = AcceptedCertificate.trust(client, certificate).newWebSocket(request.build(), Listener())
  }

  private fun endActions() {
    PhoneAdbTunnel.closeAll()
    endRun()
  }

  /** The tunnel is not part of an agent's run and outlives it. */
  private fun endRun() {
    activeRun = null
    PhoneControlService.cancelRequest()
    PhoneControlService.finishRun()
  }

  private fun lost(from: WebSocket) {
    if (socket !== from) return
    socket = null
    endActions()
    // At home and away, a different address of the same server answers.
    if (!reached) server = server?.let { it.copy(addresses = it.addresses.drop(1) + it.addresses.first()) }
    connection.lost()
  }

  private fun receive(from: WebSocket, raw: String) {
    if (socket !== from) return
    val frame = JSONObject(raw)
    when (frame.getString("type")) {
      "action" -> {
        val id = frame.getString("id")
        val run = frame.optString("runId", frame.optString("sessionId", id))
        if (activeRun != run) {
          endRun()
          activeRun = run
        }
        connection.action()
        PhoneControlService.request(frame.getJSONObject("action")) { reply ->
          from.send(JSONObject(reply.toString()).put("id", id).toString())
        }
      }
      "cancel" -> PhoneControlService.cancelRequest()
      "release" -> connection.released()
      "adb.open" -> {
        val streamId = frame.optString("streamId")
        val port = frame.optInt("port", 5555)
        connection.action()
        PhoneAdbTunnel.open(streamId, port) { reply ->
          from.send(reply.toString())
        }
      }
      "adb.data" -> {
        val streamId = frame.optString("streamId")
        val data = frame.optString("data")
        connection.action()
        PhoneAdbTunnel.write(streamId, data) { reply ->
          from.send(reply.toString())
        }
      }
      "adb.close" -> {
        val streamId = frame.optString("streamId")
        PhoneAdbTunnel.close(streamId, notify = false)
      }
    }
  }

  private class Listener : WebSocketListener() {
    override fun onOpen(webSocket: WebSocket, response: Response) {
      main.post {
        if (socket !== webSocket) return@post
        reached = true
        connection.opened()
      }
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
      main.post { receive(webSocket, text) }
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
      webSocket.close(1000, null)
      main.post {
        val context = context
        // 4000: the user enabled another phone, so this one must not fight for the slot.
        if (code == 4000 && socket === webSocket && context != null) stop(context) else lost(webSocket)
      }
    }

    override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) {
      main.post { lost(webSocket) }
    }
  }
}
