package com.gajae.mobile

import android.accessibilityservice.AccessibilityService
import android.annotation.SuppressLint
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.method.ScrollingMovementMethod
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.widget.TextView
import kotlin.math.hypot

private const val MOVE_MS = 350L
/** The agent usually thinks for less than this between two steps. */
private const val SPIN_AFTER_STEP_MS = 20_000L

/**
 * The bubble shown over other apps while the agent works. A tap turns it into a
 * card with the status and Stop, and back. Both can be dragged.
 */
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
  private val bubble: View = view.findViewById(R.id.phone_bubble)
  private val card: View = view.findViewById(R.id.phone_card)
  private val rings: List<RingView> = listOf(view.findViewById(R.id.phone_bubble_ring), view.findViewById(R.id.phone_card_ring))
  private val rest = Runnable { spin(false) }
  private val prompt: View = view.findViewById(R.id.phone_prompt)
  private val question: TextView = view.findViewById(R.id.phone_question)
  private var answer: ((Boolean) -> Unit)? = null
  /** Opened for a question, so it closes again with the answer. */
  private var openedForPrompt = false
  /** Where the bubble was before it became a card, unless the card was dragged away. */
  private var bubbleAt: Pair<Int, Int>? = null

  private val layout = WindowManager.LayoutParams(
    WindowManager.LayoutParams.WRAP_CONTENT,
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
    x = screen.size.x // keepOnScreen() moves it to the right edge.
    y = screen.size.y / 4
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) setCanPlayMoveAnimation(false)
  }

  init {
    // A long command must be readable in full before it is allowed.
    question.movementMethod = ScrollingMovementMethod()
    view.findViewById<View>(R.id.phone_stop).setOnClickListener { onStop() }
    view.findViewById<View>(R.id.phone_allow).setOnClickListener { settle(true) }
    view.findViewById<View>(R.id.phone_deny).setOnClickListener { settle(false) }
    makeDraggable(bubble) { expand() }
    makeDraggable(view.findViewById(R.id.phone_header)) { if (answer == null) collapse() }
    // Expanding and collapsing change the size, which decides where the window fits.
    view.addOnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
      if (right - left != oldRight - oldLeft || bottom - top != oldBottom - oldTop) view.post(::keepOnScreen)
    }
  }

  fun working(action: String, stepNumber: Int) {
    status.text = action
    step.text = service.getString(R.string.phone_step, stepNumber)
    main.removeCallbacks(rest)
    spin(true)
    show()
  }

  fun waiting() {
    status.setText(R.string.phone_waiting)
    main.removeCallbacks(rest)
    main.postDelayed(rest, SPIN_AFTER_STEP_MS)
  }

  /** [onAnswer] is not called when the prompt is dismissed or the card is hidden. */
  fun ask(text: String, onAnswer: (Boolean) -> Unit) {
    answer = onAnswer
    question.text = text
    question.scrollTo(0, 0)
    status.setText(R.string.phone_needs_approval)
    rings.forEach { it.attention = true }
    prompt.visibility = View.VISIBLE
    if (card.visibility != View.VISIBLE) {
      openedForPrompt = true
      expand()
    }
    show()
  }

  fun dismissPrompt() {
    answer = null
    prompt.visibility = View.GONE
    rings.forEach { it.attention = false }
    if (openedForPrompt) collapse()
  }

  fun hide() {
    dismissPrompt()
    step.text = ""
    main.removeCallbacks(rest)
    spin(false)
    collapse()
    if (view.isAttachedToWindow) manager.removeViewImmediate(view)
  }

  private fun spin(on: Boolean) = rings.forEach { it.spinning = on }

  private fun expand() {
    if (card.visibility == View.VISIBLE) return
    bubbleAt = layout.x to layout.y
    bubble.visibility = View.GONE
    card.visibility = View.VISIBLE
  }

  private fun collapse() {
    openedForPrompt = false
    if (card.visibility != View.VISIBLE) return
    bubbleAt?.let { (x, y) ->
      layout.x = x
      layout.y = y
    }
    bubbleAt = null
    card.visibility = View.GONE
    bubble.visibility = View.VISIBLE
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
  private fun makeDraggable(handle: View, onTap: () -> Unit) {
    val slop = ViewConfiguration.get(service).scaledTouchSlop
    var grabX = 0f
    var grabY = 0f
    var downX = 0f
    var downY = 0f
    var dragging = false
    handle.setOnClickListener { onTap() }
    handle.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = event.rawX
          downY = event.rawY
          grabX = downX - layout.x
          grabY = downY - layout.y
          dragging = false
        }
        MotionEvent.ACTION_MOVE -> {
          if (!dragging && hypot(event.rawX - downX, event.rawY - downY) > slop) {
            dragging = true
            bubbleAt = null
          }
          if (dragging) {
            layout.x = (event.rawX - grabX).toInt()
            layout.y = (event.rawY - grabY).toInt()
            keepOnScreen()
          }
        }
        MotionEvent.ACTION_UP -> if (!dragging) handle.performClick()
      }
      true
    }
  }
}
