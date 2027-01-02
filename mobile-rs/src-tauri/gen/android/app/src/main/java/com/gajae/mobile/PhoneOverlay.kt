package com.gajae.mobile

import android.accessibilityservice.AccessibilityService
import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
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
import androidx.core.view.doOnPreDraw
import kotlin.math.hypot

private const val MOVE_MS = 350L
private const val TOGGLE_MS = 200L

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
  private val target: TextView = view.findViewById(R.id.phone_detail)
  private val bubble: View = view.findViewById(R.id.phone_bubble)
  private val card: View = view.findViewById(R.id.phone_card)
  private val rings: List<RingView> = listOf(view.findViewById(R.id.phone_bubble_ring), view.findViewById(R.id.phone_card_ring))
  private val prompt: View = view.findViewById(R.id.phone_prompt)
  private val question: TextView = view.findViewById(R.id.phone_question)
  private var answer: ((Boolean) -> Unit)? = null
  private var expanded = false
  /** Where the bubble was before it became a card, unless the card was dragged away. */
  private var bubbleAt: Pair<Int, Int>? = null
  private val transition = ValueAnimator.ofFloat(0f, 1f).apply {
    duration = TOGGLE_MS
    addUpdateListener { render(it.animatedValue as Float) }
    addListener(object : AnimatorListenerAdapter() {
      override fun onAnimationEnd(animation: Animator) = finishTransition()
    })
  }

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
    makeDraggable(bubble)
    makeDraggable(view.findViewById(R.id.phone_header))
    // Expanding and collapsing change the size, which decides where the window fits.
    view.addOnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
      if (right - left != oldRight - oldLeft || bottom - top != oldBottom - oldTop) view.post(::keepOnScreen)
    }
  }

  fun working(action: String, stepNumber: Int, detail: String = "") {
    status.text = action
    step.text = service.getString(R.string.phone_step, stepNumber)
    target.text = detail
    target.visibility = if (detail.isBlank()) View.GONE else View.VISIBLE
    spin(true)
    show()
  }

  fun settled() = spin(false)

  /** [onAnswer] is not called when the prompt is dismissed or the card is hidden. */
  fun ask(text: String, onAnswer: (Boolean) -> Unit) {
    target.visibility = View.GONE
    step.text = ""
    answer = onAnswer
    question.text = text
    question.scrollTo(0, 0)
    status.setText(R.string.phone_needs_approval)
    rings.forEach { it.attention = true }
    prompt.visibility = View.VISIBLE
    expanded = true
    if (bubbleAt == null) bubbleAt = layout.x to layout.y
    transition.cancel()
    finishTransition()
    show()
  }

  fun hide() {
    // A drive can fail after addView but before Android delivers the first frame.
    if (view.parent != null) manager.removeViewImmediate(view)
    answer = null
    prompt.visibility = View.GONE
    question.text = ""
    rings.forEach { it.attention = false }
    step.text = ""
    target.text = ""
    target.visibility = View.GONE
    spin(false)
    expanded = false
    transition.cancel()
    finishTransition()
  }

  private fun spin(on: Boolean) = rings.forEach { it.spinning = on }

  private fun toggle() {
    if (answer != null) return
    expanded = !expanded
    if (transition.isStarted) {
      transition.reverse()
      return
    }
    if (bubbleAt == null) bubbleAt = layout.x to layout.y
    bubble.visibility = View.VISIBLE
    card.visibility = View.VISIBLE
    // Fit the window once, not on every frame. Both surfaces then animate
    // around the original bubble, even at the right or bottom screen edge.
    if (expanded) {
      val size = screen.size
      view.measure(
        View.MeasureSpec.makeMeasureSpec(size.x, View.MeasureSpec.AT_MOST),
        View.MeasureSpec.makeMeasureSpec(size.y, View.MeasureSpec.AT_MOST)
      )
      fit(view.measuredWidth, view.measuredHeight)
      transition.start()
    } else {
      transition.reverse()
    }
  }

  private fun render(progress: Float) {
    val (x, y) = bubbleAt ?: return
    val dx = if (view.layoutDirection == View.LAYOUT_DIRECTION_RTL) layout.x - x else x - layout.x
    bubble.translationX = dx.toFloat()
    bubble.translationY = (y - layout.y).toFloat()
    bubble.alpha = 1f - progress
    card.pivotX = bubble.left + bubble.translationX + bubble.measuredWidth / 2f
    card.pivotY = bubble.translationY + bubble.measuredHeight / 2f
    card.scaleX = 0.25f + 0.75f * progress
    card.scaleY = card.scaleX
    card.alpha = progress
  }

  private fun finishTransition() {
    bubble.visibility = if (expanded) View.INVISIBLE else View.VISIBLE
    bubble.translationX = 0f
    bubble.translationY = 0f
    bubble.alpha = 1f
    card.visibility = if (expanded) View.VISIBLE else View.GONE
    card.scaleX = 1f
    card.scaleY = 1f
    card.alpha = 1f
    if (expanded) return
    bubbleAt?.let { (x, y) ->
      layout.x = x
      layout.y = y
    }
    bubbleAt = null
    if (view.parent != null) fit(bubble.width, bubble.height)
  }

  fun keepOnScreen() {
    if (!view.isAttachedToWindow) return
    fit(view.width, view.height)
  }

  private fun fit(width: Int, height: Int) {
    val size = screen.size
    layout.x = layout.x.coerceIn(0, (size.x - width).coerceAtLeast(0))
    layout.y = layout.y.coerceIn(0, (size.y - height).coerceAtLeast(0))
    manager.updateViewLayout(view, layout)
  }

  /**
   * Runs [then] once a gesture starting at the point reaches the app below.
   * Android gives a whole gesture to the window it starts in, so only the start matters.
   */
  fun clear(x: Int, y: Int, then: () -> Unit) {
    if (!view.isLaidOut || view.isLayoutRequested) {
      view.doOnPreDraw { moveAside(x, y, then) }
      return
    }
    moveAside(x, y, then)
  }

  private fun moveAside(x: Int, y: Int, then: () -> Unit) {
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
    if (view.parent == null) manager.addView(view, layout)
  }

  private fun settle(allowed: Boolean) {
    val callback = answer ?: return
    answer = null
    callback(allowed)
  }

  @SuppressLint("ClickableViewAccessibility")
  private fun makeDraggable(handle: View) {
    val slop = ViewConfiguration.get(service).scaledTouchSlop
    var grabX = 0f
    var grabY = 0f
    var downX = 0f
    var downY = 0f
    var dragging = false
    handle.setOnClickListener { toggle() }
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
            if (transition.isStarted) {
              transition.end()
              grabX = downX - layout.x
              grabY = downY - layout.y
            }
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
