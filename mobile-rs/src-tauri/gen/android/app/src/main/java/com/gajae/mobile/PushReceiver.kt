package com.gajae.mobile

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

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
    PhoneLink.pushChanged(context)
  }

  /** [subscription] with the pushes this version understands, for the page to register. */
  fun describe(subscription: JSONObject): JSONObject = JSONObject(subscription.toString())
    .put("features", JSONArray(listOf("run-progress", "phone-wake")))
}

/** Receives pushes while the app is closed. Payloads arrive already decrypted. */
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
    if (payload.optJSONObject("data")?.optString("code") == "phone.wake") {
      PhoneLink.wake(this)
    } else {
      SessionNotifications.show(this, payload)
    }
  }
}
