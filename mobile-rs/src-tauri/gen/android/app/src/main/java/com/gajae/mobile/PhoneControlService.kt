package com.gajae.mobile

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Path
import android.graphics.Point
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import kotlin.math.hypot
import org.json.JSONObject

/** A run ends, and needs a new approval, after this long without requests. */
private const val RUN_IDLE_MS = 2 * 60_000L
// A tap settles in half a second. Leave time to open the card between gestures.
private const val DRIVE_LINGER_MS = 4_000L
/** Shorter than the server's 90 second action timeout, so the user's answer still arrives. */
private const val PROMPT_MS = 75_000L
private const val TAP_MS = 60L
private const val SWIPE_MS = 350L
/** Time for the app below to react before the agent reads the screen again. */
private const val SETTLE_MS = 500L
private const val OPEN_SETTLE_MS = 1_200L
/** A command must end before the server stops waiting for the phone. */
private const val SHELL_MS = 60_000L
private const val SHELL_AFTER_PROMPT_MS = 10_000L
/** A shorter swipe is a tap to the app that receives it. */
private const val MIN_SWIPE_DP = 32
private val DRIVING_ACTIONS = setOf("open", "tap", "swipe", "back", "home", "type")
private val ACTIONS = DRIVING_ACTIONS + setOf("screen", "shell")

/** Approval and status span requests, but a bubble belongs to one driving action only. */
internal class PhoneRun {
  var approved = false
  var running = false
    private set
  private var steps = 0
  var drivingStep: Int? = null
    private set

  fun start(action: String) {
    running = true
    drivingStep = if (action in DRIVING_ACTIONS) ++steps else null
  }

  fun finish() {
    drivingStep = null
  }
}

/**
 * Performs the agent's actions on this phone and shows them in [PhoneOverlay].
 * Android starts it when the user turns it on in accessibility settings; it
 * acts only between [startControl] and a stop. Everything runs on the main thread.
 */
class PhoneControlService : AccessibilityService() {
  /**
   * The session's permission mode decides. [trusted]: never ask. [each]: ask for
   * this action, whatever was allowed before, but not to start a run.
   */
  private class Request(val shell: Boolean, approval: String, val reply: (JSONObject) -> Unit) {
    val trusted = approval == "skip"
    val each = approval == "each"
    val deadline = SystemClock.elapsedRealtime() + PROMPT_MS
  }

  private val main = Handler(Looper.getMainLooper())
  private val hideDrive = Runnable { overlay.hide() }
  private val endRun = Runnable {
    main.removeCallbacks(hideDrive)
    run = PhoneRun()
    overlay.hide()
    watchApps(false)
  }
  private lateinit var screen: PhoneScreen
  private lateinit var overlay: PhoneOverlay
  private var onStop: ((revoked: Boolean) -> Unit)? = null
  private var current: Request? = null
  private var run = PhoneRun()

  override fun onServiceConnected() {
    screen = PhoneScreen(this)
    overlay = PhoneOverlay(this, screen) { end("The user stopped phone control.", notify = true) }
    service = this
    watchApps(false)
    PhoneLink.restore(this)
  }

  /**
   * Android and every app prepare accessibility events for a service that listens
   * to them, which costs battery. They are needed only to keep the screen content
   * current during a run. Setting the info also clears cached content.
   */
  private fun watchApps(on: Boolean) {
    val info: AccessibilityServiceInfo = serviceInfo ?: return
    info.packageNames = if (on) null else arrayOf(packageName)
    serviceInfo = info
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent) = Unit

  override fun onInterrupt() = Unit

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (service === this) overlay.keepOnScreen()
  }

  override fun onUnbind(intent: Intent?): Boolean {
    disconnect()
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    disconnect()
    super.onDestroy()
  }

  private fun disconnect() {
    if (service !== this) return
    service = null
    // Android also stops the service to update the app, and starts it again afterwards.
    val enabled = Settings.Secure.getString(contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
    val revoked = !isListed(enabled, packageName, PhoneControlService::class.java.name)
    end(
      if (revoked) "Phone control was turned off in accessibility settings." else "Android stopped phone control.",
      notify = true, revoked,
    )
  }

  private fun begin(onStop: (revoked: Boolean) -> Unit) {
    end("Phone control was restarted.", notify = false)
    this.onStop = onStop
  }

  private fun end(reason: String, notify: Boolean, revoked: Boolean = true) {
    val stopped = onStop
    onStop = null
    run = PhoneRun()
    current?.let { finish(it, failure(reason)) }
    main.removeCallbacks(endRun)
    main.removeCallbacks(hideDrive)
    overlay.hide()
    PhoneShell.release()
    if (service === this) watchApps(false)
    if (notify) stopped?.invoke(revoked)
  }

  private fun handle(action: JSONObject, reply: (JSONObject) -> Unit) {
    val name = action.optString("action")
    if (name == "status") {
      return reply(success(JSONObject().put("active", onStop != null).put("running", run.running)))
    }
    if (onStop == null) return reply(failure("Phone control is off. Ask the user to turn it on in the Gajae app."))
    if (name !in ACTIONS) return reply(failure("Unknown phone action."))
    if (current != null) return reply(failure("Another phone action is still running."))
    val request = Request(name == "shell", action.optString("approval"), reply)
    current = request
    main.removeCallbacks(endRun)
    main.removeCallbacks(hideDrive)
    if (name !in DRIVING_ACTIONS) overlay.hide()
    if (!run.running) watchApps(true)
    attempt(request) {
      requireAllowed(name)
      // A command always brings its own question.
      if (request.trusted || if (request.each) request.shell else run.approved) {
        perform(request, name, action)
      } else {
        ask(request, getString(R.string.phone_allow_run)) {
          if (!request.each) run.approved = true
          requireAllowed(name)
          perform(request, name, action)
        }
      }
    }
  }

  private fun requireAllowed(name: String) {
    screen.requireUnlocked()
    // Leaving a guarded screen is always fine.
    if (name != "back" && name != "home" && name != "open" && name != "shell") screen.requireOpenToAgent()
  }

  private fun perform(request: Request, name: String, action: JSONObject) {
    run.start(name)
    when (name) {
      "screen" -> finish(request, success(screen.describe()))
      "open" -> open(request, action.optString("app").trim())
      "tap" -> tap(request, point(action, "x", "y"))
      "swipe" -> swipe(request, point(action, "x", "y"), point(action, "endX", "endY"))
      "back" -> global(request, GLOBAL_ACTION_BACK, R.string.phone_back)
      "home" -> global(request, GLOBAL_ACTION_HOME, R.string.phone_home)
      "type" -> type(request, action)
      "shell" -> shell(request, action.optString("command"))
    }
  }

  /** ADB access can do far more than a tap, so every command is a question of its own. */
  private fun shell(request: Request, command: String, confirmed: Boolean = request.trusted) {
    if (command.isBlank()) throw PhoneRefusal("shell needs a command.")
    if (!confirmed) {
      return ask(request, getString(R.string.phone_allow_shell, command)) { shell(request, command, confirmed = true) }
    }
    val left = request.deadline + SHELL_AFTER_PROMPT_MS - SystemClock.elapsedRealtime()
    PhoneShell.run(this, command, left.coerceIn(SHELL_AFTER_PROMPT_MS, SHELL_MS)) { finish(request, it) }
  }

  private fun open(request: Request, query: String) {
    if (query.isEmpty()) throw PhoneRefusal("open needs the name or package of an app.")
    val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    val apps = packageManager.queryIntentActivities(launcher, PackageManager.MATCH_ALL)
      .map { it.activityInfo.packageName to it.loadLabel(packageManager).toString() }
    val matches = apps.filter { it.first == query }
      .ifEmpty { apps.filter { it.second.equals(query, ignoreCase = true) } }
      .ifEmpty { apps.filter { it.second.contains(query, ignoreCase = true) } }
      .distinctBy { it.first }
    if (matches.isEmpty()) throw PhoneRefusal("No installed app matches \"$query\".")
    if (matches.size > 1) {
      val names = matches.take(10).joinToString { "${it.second} (${it.first})" }
      throw PhoneRefusal("Several apps match \"$query\": $names. Use the package name.")
    }
    val (app, label) = matches.single()
    val intent = packageManager.getLaunchIntentForPackage(app)
      ?: throw PhoneRefusal("$label cannot be opened.")
    working(getString(R.string.phone_opening, label), app)
    startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    settle(request, OPEN_SETTLE_MS)
  }

  /** [confirmed] is the sensitive control the user has just allowed. */
  private fun tap(request: Request, at: Point, confirmed: PhoneScreen.Target? = null) {
    if (confirmed != null) requireAllowed("tap")
    if (!request.trusted) screen.requireKeyboardAllowed(at.x, at.y)
    val target = screen.target(at.x, at.y)
    if (confirmed != null && !confirmed.sameAs(target)) {
      throw PhoneRefusal("The screen changed while the user was deciding. Read it again.")
    }
    if (target.sensitive && confirmed == null && !request.trusted) {
      return ask(request, getString(R.string.phone_allow_tap, target.label.ifEmpty { getString(R.string.phone_unnamed) }, appName(target.app))) {
        tap(request, at, target)
      }
    }
    working(
      if (target.label.isEmpty()) getString(R.string.phone_tapping)
      else getString(R.string.phone_tapping_label, target.label),
      "${appName(target.app)} · (${at.x}, ${at.y})"
    )
    reach(request, at) {
      // Attaching and moving the bubble can take a frame or more.
      val actual = screen.target(at.x, at.y)
      if (!target.sameAs(actual) || target.sensitive != actual.sensitive) {
        throw PhoneRefusal("The screen changed before the tap. Read it again.")
      }
      gesture(request, Path().apply { moveTo(at.x.toFloat(), at.y.toFloat()) }, TAP_MS)
    }
  }

  private fun swipe(request: Request, from: Point, to: Point) {
    val distance = hypot((to.x - from.x).toFloat(), (to.y - from.y).toFloat())
    if (distance < MIN_SWIPE_DP * resources.displayMetrics.density) {
      throw PhoneRefusal("The swipe is too short. Use tap to press something.")
    }
    working(getString(R.string.phone_swiping), "(${from.x}, ${from.y}) → (${to.x}, ${to.y})")
    reach(request, from) {
      gesture(request, Path().apply {
        moveTo(from.x.toFloat(), from.y.toFloat())
        lineTo(to.x.toFloat(), to.y.toFloat())
      }, SWIPE_MS)
    }
  }

  /** Moves the overlay off the start of a gesture, so the gesture cannot press our own buttons. */
  private fun reach(request: Request, at: Point, then: () -> Unit) {
    overlay.clear(at.x, at.y) {
      attempt(request) {
        requireAllowed("tap")
        if (overlay.covers(at.x, at.y)) throw PhoneRefusal("The Gajae control card covers that position.")
        if (!request.trusted) screen.requireKeyboardAllowed(at.x, at.y)
        then()
      }
    }
  }

  private fun gesture(request: Request, path: Path, duration: Long) {
    val description = GestureDescription.Builder()
      .addStroke(GestureDescription.StrokeDescription(path, 0, duration))
      .build()
    val started = dispatchGesture(description, object : GestureResultCallback() {
      override fun onCompleted(gestureDescription: GestureDescription) = settle(request, SETTLE_MS)
      override fun onCancelled(gestureDescription: GestureDescription) =
        finish(request, failure("The gesture was interrupted, possibly because the user touched the screen."))
    }, main)
    if (!started) throw PhoneRefusal("Android did not accept the gesture.")
  }

  private fun working(action: String, detail: String) {
    run.drivingStep?.let { overlay.working(action, it, detail) }
  }

  private fun global(request: Request, id: Int, label: Int) {
    working(getString(label), screen.foreground?.let(::appName).orEmpty())
    if (!performGlobalAction(id)) throw PhoneRefusal("Android did not accept the action.")
    settle(request, SETTLE_MS)
  }

  /** Replaces the content of the field, so a repeated request does not type twice. */
  private fun type(request: Request, action: JSONObject, passwordAllowed: Boolean = request.trusted) {
    if (action.isNull("text")) throw PhoneRefusal("type needs text.")
    val at = if (action.isNull("x") && action.isNull("y")) null else point(action, "x", "y")
    val field = screen.textField(at)
    if (screen.isSecret(field) && !passwordAllowed) {
      val app = field.packageName?.toString().orEmpty()
      return ask(request, getString(R.string.phone_allow_password, appName(app))) {
        requireAllowed("type")
        if (screen.textField(at) != field) throw PhoneRefusal("The screen changed while the user was deciding. Read it again.")
        type(request, action, passwordAllowed = true)
      }
    }
    working(getString(R.string.phone_typing), field.packageName?.toString()?.let(::appName).orEmpty())
    if (at != null) field.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
    val text = Bundle().apply {
      putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, action.getString("text"))
    }
    if (!field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, text)) {
      throw PhoneRefusal("This field does not accept text.")
    }
    settle(request, SETTLE_MS)
  }

  private fun point(action: JSONObject, xName: String, yName: String): Point {
    val x = action.optDouble(xName)
    val y = action.optDouble(yName)
    val size = screen.size
    if (x.isNaN() || y.isNaN()) throw PhoneRefusal("This action needs $xName and $yName.")
    if (x < 0 || y < 0 || x >= size.x || y >= size.y) {
      throw PhoneRefusal("$xName and $yName must be inside the ${size.x} x ${size.y} screen.")
    }
    return Point(x.toInt(), y.toInt())
  }

  private fun appName(app: String): String = try {
    packageManager.getApplicationLabel(packageManager.getApplicationInfo(app, 0)).toString()
  } catch (_: PackageManager.NameNotFoundException) {
    app
  }

  private fun ask(request: Request, question: String, onAllowed: () -> Unit) {
    val expire = Runnable {
      if (current === request) finish(request, failure("The user did not answer the approval on the phone, so it was denied."))
    }
    main.postDelayed(expire, (request.deadline - SystemClock.elapsedRealtime()).coerceAtLeast(0))
    overlay.ask(question) { allowed ->
      main.removeCallbacks(expire)
      if (allowed) {
        // A prompt is not a driving indicator, especially for reads and shell commands.
        overlay.hide()
        main.postDelayed({ attempt(request, onAllowed) }, SETTLE_MS)
      } else {
        finish(request, failure("The user denied this on the phone. Do not retry without asking them."))
      }
    }
  }

  private fun settle(request: Request, delay: Long) {
    main.postDelayed({
      attempt(request) {
        finish(request, success(JSONObject().put("package", screen.foreground ?: JSONObject.NULL)))
      }
    }, delay)
  }

  /** Runs a step of a request unless it was stopped or cancelled in the meantime. */
  private fun attempt(request: Request, step: () -> Unit) {
    if (current !== request) return
    try {
      step()
    } catch (refusal: PhoneRefusal) {
      finish(request, failure(refusal.message!!))
    } catch (error: Exception) {
      Log.e("PhoneControl", "Phone action failed", error)
      finish(request, failure("The phone could not do this: ${error.message ?: error.javaClass.simpleName}"))
    }
  }

  private fun finish(request: Request, result: JSONObject) {
    if (current !== request) return
    current = null
    if (request.shell) PhoneShell.cancel()
    val showLastStep = run.drivingStep != null && result.optBoolean("ok")
    run.finish()
    if (showLastStep) {
      overlay.settled()
      main.postDelayed(hideDrive, DRIVE_LINGER_MS)
    } else overlay.hide()
    if (run.running) {
      main.postDelayed(endRun, RUN_IDLE_MS)
    } else {
      watchApps(false)
    }
    request.reply(result)
  }

  companion object {
    /** Whether [enabled], Android's list of accessibility services, has this one in its full or short form. */
    internal fun isListed(enabled: String?, packageName: String, className: String): Boolean =
      enabled.orEmpty().split(':').any {
        it == "$packageName/$className" || it == "$packageName/${className.removePrefix(packageName)}"
      }

    private var service: PhoneControlService? = null

    /** Whether the user has turned the service on in accessibility settings. */
    fun available(): Boolean = service != null

    /**
     * [onStop] runs when control ends other than by [stopControl]. It is revoked when the
     * user stopped it or turned the service off, not when Android stopped the service.
     */
    fun startControl(onStop: (revoked: Boolean) -> Unit): Boolean {
      val target = service ?: return false
      target.begin(onStop)
      return true
    }

    fun stopControl() {
      service?.end("Phone control was turned off.", notify = false)
    }

    /** [reply] is called exactly once. */
    fun request(action: JSONObject, reply: (JSONObject) -> Unit) {
      val target = service
        ?: return reply(failure("Phone control is off. Ask the user to turn it on in Android's accessibility settings."))
      target.handle(action, reply)
    }

    /** No session needs the phone any more, so the bubble goes at once and a next run asks again. */
    fun finishRun() {
      val target = service ?: return
      if (target.current != null) return
      target.main.removeCallbacks(target.endRun)
      target.endRun.run()
      PhoneShell.release()
    }

    /** Drops the running request, for example when the agent's turn was cancelled. */
    fun cancelRequest() {
      val target = service ?: return
      target.current?.let { target.finish(it, failure("The action was cancelled.")) }
    }

    private fun success(result: JSONObject) = JSONObject().put("ok", true).put("result", result)

    private fun failure(error: String) = JSONObject().put("ok", false).put("error", error)
  }
}
