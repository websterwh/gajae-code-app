package com.gajae.mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

const val EXTRA_SESSION_ID = "gajae.sessionId"
private const val CHANNEL = "gajae.runs"
private val SESSION_ID = Regex("^[A-Za-z0-9._:-]{1,128}$")

fun validSessionId(value: String?): String? = value?.takeIf { SESSION_ID.matches(it) }

/** The current Web Push subscription, in the shape the server already accepts. */
object PushStore {
  private const val KEY = "subscription"
  private fun preferences(context: Context) =
    context.getSharedPreferences("gajae.push", Context.MODE_PRIVATE)

  /** Called on the main thread when a registration attempt settles. */
  var onSettled: ((subscription: JSONObject?, error: String?) -> Unit)? = null

  fun read(context: Context): JSONObject? =
    preferences(context).getString(KEY, null)?.let(::JSONObject)

  fun write(context: Context, value: JSONObject?) {
    preferences(context).edit().apply {
      if (value == null) remove(KEY) else putString(KEY, value.toString())
    }.apply()
  }
}

/** Delivers pushes while the app is closed. Payloads arrive already decrypted. */
class PushReceiver : PushService() {
  override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
    val keys = endpoint.pubKeySet
    if (keys == null) {
      PushStore.onSettled?.invoke(null, "The push service returned no encryption keys.")
      return
    }
    val subscription = JSONObject()
      .put("endpoint", endpoint.url)
      .put("keys", JSONObject().put("p256dh", keys.pubKey).put("auth", keys.auth))
    PushStore.write(this, subscription)
    PushStore.onSettled?.invoke(subscription, null)
  }

  override fun onRegistrationFailed(reason: FailedReason, instance: String) {
    PushStore.onSettled?.invoke(null, "Push registration failed: $reason")
  }

  override fun onUnregistered(instance: String) {
    PushStore.write(this, null)
  }

  override fun onMessage(message: PushMessage, instance: String) {
    if (!message.decrypted) return
    val payload = try {
      JSONObject(String(message.content, Charsets.UTF_8))
    } catch (_: org.json.JSONException) {
      return
    }
    val data = payload.optJSONObject("data") ?: JSONObject()
    val session = if (data.isNull("sessionId")) null else validSessionId(data.optString("sessionId"))
    val tag = data.optString("tag").ifEmpty { "${session ?: "global"}:${data.optString("code")}" }
    val manager = getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL, getString(R.string.push_channel), NotificationManager.IMPORTANCE_HIGH)
    )
    val open = Intent(this, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(EXTRA_SESSION_ID, session)
    val tap = PendingIntent.getActivity(
      this, tag.hashCode(), open,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val body = payload.optString("body")
    manager.notify(
      tag, 0,
      NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_notification)
        .setContentTitle(payload.optString("title").ifEmpty { getString(R.string.app_name) })
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setContentIntent(tap)
        .setAutoCancel(true)
        .build()
    )
  }
}
