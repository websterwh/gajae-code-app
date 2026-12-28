package com.gajae.mobile

const val CLOSE_NORMAL = 1000
/** Tells the server that the phone is locked. */
const val CLOSE_LOCKED = 4001
private const val FIRST_RETRY_MS = 1_000L
private const val MAX_RETRY_MS = 60_000L
/** Long enough for a screen that is turned straight back on. */
private const val LOCKED_MS = 10_000L
/** In case the server never says that the phone is no longer needed. */
private const val IDLE_MS = 5 * 60_000L
/** An agent that asked for a locked phone may still be there when it is unlocked. */
private const val UNLOCK_MS = 2 * 60_000L
/** The server waits this long for a phone it woke, so even a locked one keeps trying to answer. */
private const val ANSWER_MS = 20_000L
/** The server discards an undelivered wake after this long, so a later one is about a new need. */
private const val WAKE_TTL_MS = 30_000L

/**
 * Decides when the phone control socket is open; [PhoneLink] does the work.
 * With push, the phone connects only while an agent needs it. Without push
 * nothing could wake it, so it stays connected while it is unlocked.
 */
class PhoneConnection(private val port: Port) {
  enum class Timer { RETRY, LOCK, IDLE, UNLOCK }

  interface Port {
    /** Monotonic, and counting while the phone sleeps. */
    fun now(): Long
    /** Whether the screen is on and unlocked. */
    fun usable(): Boolean
    fun open()
    fun close(code: Int)
    fun watchScreen(on: Boolean)
    /** Replaces a pending timer of the same kind. */
    fun schedule(timer: Timer, delayMs: Long)
    fun cancel(timer: Timer)
  }

  private var armed = false
  var onDemand = false
    private set
  /** Whether there should be a socket whenever the phone is usable. */
  private var wanted = false
  private var connected = false
  /** Closed because of the lock, until the phone is unlocked. */
  private var locked = false
  private var retryMs = FIRST_RETRY_MS
  private var wokenAt: Long? = null
  private var activeAt = 0L

  fun arm(onDemand: Boolean) {
    armed = true
    this.onDemand = onDemand
    // The wake may be what started this process, and then arrives first.
    if (!onDemand || wokenWithin(UNLOCK_MS)) want()
  }

  fun disarm() {
    armed = false
    rest(CLOSE_NORMAL)
  }

  /** The push subscription appeared or disappeared. */
  fun setOnDemand(value: Boolean) {
    if (!armed || onDemand == value) return
    onDemand = value
    if (!value) {
      port.cancel(Timer.IDLE)
      port.cancel(Timer.UNLOCK)
      want()
    } else if (connected) {
      // An agent may be using this connection.
      port.schedule(Timer.IDLE, IDLE_MS)
    } else {
      rest(CLOSE_NORMAL)
    }
  }

  fun wake() {
    wokenAt = port.now()
    if (!armed) return
    if (connected && port.now() - activeAt > WAKE_TTL_MS) {
      // The server would not ask if it still had this connection.
      connected = false
      port.close(CLOSE_NORMAL)
    }
    want()
  }

  fun opened() {
    retryMs = FIRST_RETRY_MS
    if (!port.usable()) lock()
  }

  fun action() {
    activeAt = port.now()
    if (onDemand) port.schedule(Timer.IDLE, IDLE_MS)
  }

  /** No session needs the phone any more. */
  fun released() {
    if (onDemand) rest(CLOSE_NORMAL)
  }

  fun lost() {
    connected = false
    if (!wanted) return
    if (!mayOpen()) return lock()
    port.schedule(Timer.RETRY, retryMs)
    retryMs = (retryMs * 2).coerceAtMost(MAX_RETRY_MS)
  }

  fun screenChanged() {
    if (!wanted) return
    if (!port.usable()) return port.schedule(Timer.LOCK, LOCKED_MS)
    port.cancel(Timer.LOCK)
    if (connected) return
    // Timers stand still while the phone sleeps, so the wake may have expired unnoticed.
    if (onDemand && locked && !wokenWithin(UNLOCK_MS)) return rest(CLOSE_NORMAL)
    want()
  }

  fun expired(timer: Timer) {
    if (!wanted) return
    when (timer) {
      Timer.RETRY -> if (!connected) connect()
      Timer.LOCK -> if (!port.usable()) lock()
      Timer.IDLE, Timer.UNLOCK -> rest(CLOSE_NORMAL)
    }
  }

  private fun want() {
    wanted = true
    port.watchScreen(true)
    if (onDemand) port.schedule(Timer.IDLE, IDLE_MS)
    if (connected) return
    retryMs = FIRST_RETRY_MS
    connect()
  }

  private fun connect() {
    port.cancel(Timer.RETRY)
    if (!mayOpen()) return lock()
    locked = false
    port.cancel(Timer.UNLOCK)
    connected = true
    activeAt = port.now()
    port.open()
  }

  /** A locked phone connects only to tell the server that it is locked. */
  private fun mayOpen() = port.usable() || wokenWithin(ANSWER_MS)

  private fun lock() {
    if (onDemand && !wokenWithin(UNLOCK_MS)) return rest(CLOSE_LOCKED)
    locked = true
    port.cancel(Timer.RETRY)
    port.cancel(Timer.LOCK)
    port.cancel(Timer.IDLE)
    if (onDemand) port.schedule(Timer.UNLOCK, wokenAt!! + UNLOCK_MS - port.now())
    disconnect(CLOSE_LOCKED)
  }

  private fun rest(code: Int) {
    wanted = false
    locked = false
    wokenAt = null
    Timer.entries.forEach(port::cancel)
    port.watchScreen(false)
    disconnect(code)
  }

  private fun disconnect(code: Int) {
    if (!connected) return
    connected = false
    port.close(code)
  }

  private fun wokenWithin(ms: Long): Boolean = wokenAt?.let { port.now() - it < ms } ?: false
}
