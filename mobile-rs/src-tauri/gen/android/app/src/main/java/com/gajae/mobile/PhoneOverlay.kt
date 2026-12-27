package com.gajae.mobile

import android.accessibilityservice.AccessibilityService
import android.annotation.SuppressLint
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.TextView

private const val MOVE_MS = 350L

/** The floating card shown over other apps while the agent works. */
class PhoneOverlay(private val service: AccessibilityService, private val screen: PhoneScreen, onStop: () -> Unit) {
  private val main = Handler(Looper.getMainLooper())
  private val manager = service.getSystemService(WindowManager::class.java)
  private val density = service.resources.displayMetrics.density
  private val margin = (12 * density).toInt()

  @SuppressLint("InflateParams")
  private val view: View = LayoutInflater.from(ContextThemeWrapper(service, R.style.Theme_gajae_mobile))
    .inflate(R.layout.phone_overlay, null)
  private val status: TextView = view.findViewById(R.id.phone_status)
  private val step: TextView = view.findViewById(R.id.phone_step)
  private val progress: View = view.findViewById(R.id.phone_progress)
  private val prompt: View = view.findViewById(R.id.phone_prompt)
  private val question: TextView = view.findViewById(R.id.phone_question)
  private var answer: ((Boolean) -> Unit)? = null

  private val layout = WindowManager.LayoutParams(
    (300 * density).toInt(),
    WindowManager.LayoutParams.WRAP_CONTENT,
    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
    // Not focusable: touches outside the card and the keyboard stay with the app below.
    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
      WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
      WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
    PixelFormat.TRANSLUCENT
  ).apply {
    gravity = Gravity.TOP or Gravity.START
    title = service.getString(R.string.phone_control_label)
    x = (screen.size.x - width) / 2
    y = margin
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) setCanPlayMoveAnimation(false)
  }

  init {
    view.findViewById<View>(R.id.phone_stop).setOnClickListener { onStop() }
    view.findViewById<View>(R.id.phone_allow).setOnClickListener { settle(true) }
    view.findViewById<View>(R.id.phone_deny).setOnClickListener { settle(false) }
    makeDraggable(view.findViewById(R.id.phone_header))
  }

  fun working(action: String, stepNumber: Int) {
    status.text = action
    step.text = service.getString(R.string.phone_step, stepNumber)
    progress.visibility = View.VISIBLE
    show()
  }

  fun waiting() {
    status.setText(R.string.phone_waiting)
    progress.visibility = View.INVISIBLE
  }

  /** [onAnswer] is not called when the prompt is dismissed or the card is hidden. */
  fun ask(text: String, onAnswer: (Boolean) -> Unit) {
    answer = onAnswer
    question.text = text
    status.setText(R.string.phone_needs_approval)
    progress.visibility = View.INVISIBLE
    prompt.visibility = View.VISIBLE
    show()
    view.post(::keepOnScreen)
  }

  fun dismissPrompt() {
    answer = null
    prompt.visibility = View.GONE
  }

  fun hide() {
    dismissPrompt()
    step.text = ""
    if (view.isAttachedToWindow) manager.removeViewImmediate(view)
  }

  fun keepOnScreen() {
    if (!view.isAttachedToWindow) return
    val size = screen.size
    layout.x = layout.x.coerceIn(0, (size.x - view.width).coerceAtLeast(0))
    layout.y = layout.y.coerceIn(0, (size.y - view.height).coerceAtLeast(0))
    manager.updateViewLayout(view, layout)
  }

  /**
   * Runs [then] once a gesture starting at the point reaches the app below.
   * Android gives a whole gesture to the window it starts in, so only the start matters.
   */
  fun clear(x: Int, y: Int, then: () -> Unit) {
    if (!covers(x, y)) return then()
    val height = screen.size.y
    layout.y = if (y > height / 2) margin else height - view.height - margin
    keepOnScreen()
    main.postDelayed(then, MOVE_MS)
  }

  fun covers(x: Int, y: Int): Boolean {
    if (!view.isAttachedToWindow) return false
    val at = IntArray(2)
    view.getLocationOnScreen(at)
    return Rect(at[0], at[1], at[0] + view.width, at[1] + view.height)
      .apply { inset(-margin, -margin) }
      .contains(x, y)
  }

  private fun show() {
    if (!view.isAttachedToWindow) manager.addView(view, layout)
  }

  private fun settle(allowed: Boolean) {
    val callback = answer ?: return
    dismissPrompt()
    callback(allowed)
  }

  @SuppressLint("ClickableViewAccessibility")
  private fun makeDraggable(handle: View) {
    var grabX = 0f
    var grabY = 0f
    handle.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          grabX = event.rawX - layout.x
          grabY = event.rawY - layout.y
        }
        MotionEvent.ACTION_MOVE -> {
          layout.x = (event.rawX - grabX).toInt()
          layout.y = (event.rawY - grabY).toInt()
          keepOnScreen()
        }
      }
      true
    }
  }
}
