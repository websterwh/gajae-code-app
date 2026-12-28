package com.gajae.mobile

import android.animation.ObjectAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.util.AttributeSet
import android.view.View
import android.view.animation.LinearInterpolator

private const val TURN_MS = 1_100L
private const val ARC = 100f

/** The border of the phone control bubble. Part of it circles while the agent works. */
class RingView(context: Context, attributes: AttributeSet?) : View(context, attributes) {
  private val stroke = 3 * resources.displayMetrics.density
  private val track = line(R.color.phone_control)
  private val accent = line(R.color.phone_accent)
  // Turning the view reuses its drawing, so a frame costs almost nothing.
  private val turn = ObjectAnimator.ofFloat(this, ROTATION, 0f, 360f).apply {
    duration = TURN_MS
    repeatCount = ObjectAnimator.INFINITE
    interpolator = LinearInterpolator()
  }

  var spinning = false
    set(value) {
      if (field == value) return
      field = value
      update()
    }

  /** A full ring in the accent colour, for a question the user has to answer. */
  var attention = false
    set(value) {
      if (field == value) return
      field = value
      invalidate()
    }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    update()
  }

  override fun onDetachedFromWindow() {
    turn.cancel()
    super.onDetachedFromWindow()
  }

  private fun update() {
    if (spinning && isAttachedToWindow && isShown) {
      if (!turn.isStarted) turn.start()
    } else {
      turn.cancel()
      rotation = 0f
    }
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    val inset = stroke / 2
    val right = width - inset
    val bottom = height - inset
    canvas.drawOval(inset, inset, right, bottom, if (attention) accent else track)
    if (spinning && !attention) canvas.drawArc(inset, inset, right, bottom, -90f, ARC, false, accent)
  }

  private fun line(color: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = stroke
    strokeCap = Paint.Cap.ROUND
    this.color = context.getColor(color)
  }
}
