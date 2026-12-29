package com.gajae.mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import org.json.JSONObject

const val EXTRA_SESSION_ID = "gajae.sessionId"
private const val EXTRA_STARTED_AT = "gajae.startedAt"
private const val EXTRA_POSTED_AT = "gajae.postedAt"
private const val ALERT_CHANNEL = "gajae.runs"
private const val PROGRESS_CHANNEL = "gajae.progress"
private const val SESSION_GROUP = "gajae.sessions"
private const val SUMMARY_TAG = "summary:sessions"
private const val SUMMARY_ID = 0
private const val EVENTS = "events"
/** Two ids, because an alert that updates a silent notification may stay silent. */
private const val ALERT = 0
private const val PROGRESS = 1
/** The server repeats the status every 4 minutes, so a longer silence means that the end was lost. */
private const val PROGRESS_TIMEOUT_MS = 10 * 60_000L
private const val MAX_TITLE = 120
private const val MAX_STATUS = 200
private const val MAX_BODY = 2_000
private val SESSION_ID = Regex("^[A-Za-z0-9._:-]{1,128}$")

fun validSessionId(value: String?): String? = value?.takeIf { SESSION_ID.matches(it) }

/** Shows pushes, with at most one notification per session. Everything runs on the main thread. */
object SessionNotifications {
  @Volatile
  var isForeground: Boolean = false

  fun show(context: Context, payload: JSONObject) {
    val suppressDisplay = isForeground
    val data = payload.optJSONObject("data") ?: JSONObject()
    val code = data.optString("code")
    val session = if (data.isNull("sessionId")) null else validSessionId(data.optString("sessionId"))
    val startedAt = data.optLong("startedAt").takeIf { it > 0 }
    val title = payload.optString("title").take(MAX_TITLE).ifEmpty { context.getString(R.string.app_name) }
    val body = payload.optString("body")
    if (session == null) {
      if (!suppressDisplay && code != "run.progress" && code != "run.dismiss") {
        alert(context, data.optString("tag").ifEmpty { "global:$code" }, null, title, body)
      }
      return
    }
    val at = data.optLong("at").takeIf { it > 0 }
    val manager = context.getSystemService(NotificationManager::class.java)
    val tag = "session:$session"
    var posted: Pair<String, Int>? = null
    val cancelled = mutableSetOf<Pair<String, Int>>()
    fun cancel(id: Int) {
      manager.cancel(tag, id)
      cancelled += tag to id
    }
    when (update(context) { it.handle(session, code, at, startedAt) }) {
      SessionEvents.Effect.NONE -> Unit
      SessionEvents.Effect.PROGRESS -> {
        if (!suppressDisplay) {
          progress(context, tag, session, title, body, startedAt)
          posted = tag to PROGRESS
        }
        cancel(ALERT)
      }
      SessionEvents.Effect.ALERT -> {
        if (!suppressDisplay) {
          alert(context, tag, session, title, body)
          posted = tag to ALERT
        }
        cancel(PROGRESS)
      }
      SessionEvents.Effect.REMOVE -> {
        cancel(PROGRESS)
        cancel(ALERT)
      }
    }
    updateSummary(context, manager, posted, cancelled)
  }

  fun swiped(context: Context, session: String, startedAt: Long?) =
    update(context) { it.swiped(session, startedAt) }

  /** Written at once: Android may end the process as soon as the push is handled. */
  private fun <T> update(context: Context, change: (SessionEvents) -> T): T {
    val preferences = context.getSharedPreferences("gajae.notifications", Context.MODE_PRIVATE)
    val events = SessionEvents(preferences.getString(EVENTS, null))
    val result = change(events)
    preferences.edit().putString(EVENTS, events.encode()).commit()
    return result
  }

  private fun alert(context: Context, tag: String, session: String?, title: String, body: String) {
    val manager = context.getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(
      NotificationChannel(ALERT_CHANNEL, context.getString(R.string.push_channel), NotificationManager.IMPORTANCE_HIGH)
    )
    val text = body.take(MAX_BODY)
    manager.notify(
      tag, ALERT,
      builder(context, ALERT_CHANNEL, tag, session, title, text)
        .setStyle(NotificationCompat.BigTextStyle().bigText(text))
        .setAutoCancel(true)
        .build()
    )
  }

  private fun progress(context: Context, tag: String, session: String, title: String, body: String, startedAt: Long?) {
    val manager = context.getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(
      NotificationChannel(PROGRESS_CHANNEL, context.getString(R.string.push_progress_channel), NotificationManager.IMPORTANCE_LOW)
        .apply { setShowBadge(false) }
    )
    val swipe = Intent(context, StatusSwipeReceiver::class.java)
      .setIdentifier(session)
      .putExtra(EXTRA_SESSION_ID, session)
      .putExtra(EXTRA_STARTED_AT, startedAt ?: 0L)
      .putExtra(EXTRA_POSTED_AT, SystemClock.elapsedRealtime())
    val builder = builder(context, PROGRESS_CHANNEL, tag, session, title, body.take(MAX_STATUS))
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setTimeoutAfter(PROGRESS_TIMEOUT_MS)
      .setShowWhen(startedAt != null)
      .setDeleteIntent(
        PendingIntent.getBroadcast(context, 0, swipe, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      )
    if (startedAt != null) {
      // The server's clock may be ahead of the phone's.
      builder.setWhen(startedAt.coerceAtMost(System.currentTimeMillis())).setUsesChronometer(true)
    }
    manager.notify(tag, PROGRESS, builder.build())
  }

  private fun builder(context: Context, channel: String, tag: String, session: String?, title: String, text: String): NotificationCompat.Builder {
    val open = Intent(context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(EXTRA_SESSION_ID, session)
    val tap = PendingIntent.getActivity(
      context, tag.hashCode(), open,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val note = NotificationCompat.Builder(context, channel)
      .setSmallIcon(R.drawable.ic_notification)
      .setContentTitle(title)
      .setContentText(text)
      .setContentIntent(tap)
    if (session != null) {
      note.setGroup(SESSION_GROUP)
        .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
    }
    return note
  }

  private fun updateSummary(
    context: Context,
    manager: NotificationManager,
    posted: Pair<String, Int>?,
    cancelled: Set<Pair<String, Int>>,
  ) {
    val active = manager.activeNotifications
      .filter { it.tag != SUMMARY_TAG && it.notification.group == SESSION_GROUP }
      .map { it.tag to it.id }
    val count = sessionCount(active, posted, cancelled)
    if (count == 0) {
      manager.cancel(SUMMARY_TAG, SUMMARY_ID)
      return
    }
    manager.createNotificationChannel(
      NotificationChannel(PROGRESS_CHANNEL, context.getString(R.string.push_progress_channel), NotificationManager.IMPORTANCE_LOW)
        .apply { setShowBadge(false) }
    )
    val open = Intent(context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val tap = PendingIntent.getActivity(
      context, SUMMARY_TAG.hashCode(), open,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val summary = NotificationCompat.Builder(context, PROGRESS_CHANNEL)
      .setSmallIcon(R.drawable.ic_notification)
      .setContentTitle(context.getString(R.string.app_name))
      .setContentText(if (count == 1) "1 session" else "$count sessions")
      .setGroup(SESSION_GROUP)
      .setGroupSummary(true)
      .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setContentIntent(tap)
      .build()
    manager.notify(SUMMARY_TAG, SUMMARY_ID, summary)
  }

  /** Android reports its own timeout like a swipe, but only the user's decision counts. */
  fun timedOut(postedAt: Long): Boolean = SystemClock.elapsedRealtime() - postedAt >= PROGRESS_TIMEOUT_MS
}

/** The user swiped the status of a run away, so that run does not show it again. */
class StatusSwipeReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val session = validSessionId(intent.getStringExtra(EXTRA_SESSION_ID)) ?: return
    if (SessionNotifications.timedOut(intent.getLongExtra(EXTRA_POSTED_AT, 0))) return
    SessionNotifications.swiped(context, session, intent.getLongExtra(EXTRA_STARTED_AT, 0).takeIf { it > 0 })
  }
}
