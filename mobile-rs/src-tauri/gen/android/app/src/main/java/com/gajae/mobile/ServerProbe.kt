package com.gajae.mobile

import java.io.IOException
import java.net.URI
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.Certificate
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONException
import org.json.JSONObject

private const val PROBE_TIMEOUT_S = 10L
private const val STATUS_PATH = "/api/auth/oidc/status"

/** Pure helpers shared with unit tests. */
internal fun describeProbeError(error: Throwable): String {
  val parts = mutableListOf<String>()
  var current: Throwable? = error
  while (current != null && parts.size < 3) {
    val label = current.javaClass.simpleName
    val message = current.message?.trim().orEmpty()
    val part = if (message.isNotEmpty()) "$label: $message" else label
    if (parts.none { it == part }) parts += part
    current = current.cause
  }
  return parts.joinToString(" — ")
}

internal fun isSameHostHttpsRedirect(sourceUrl: String, location: String?): Boolean {
  if (location.isNullOrBlank()) return false
  val source = runCatching { URI(sourceUrl) }.getOrNull() ?: return false
  val target = runCatching { source.resolve(location) }.getOrNull() ?: return false
  return target.scheme.equals("https", ignoreCase = true) &&
    target.host != null &&
    target.host.equals(source.host, ignoreCase = true)
}

/**
 * Probes a Gajae server using Android's native OkHttp network stack so system
 * DNS, Private DNS, VPN routing, HTTP proxies, and system CAs behave identically
 * to the WebView and phone control socket.
 */
object ServerProbe {
  private val baseClient = OkHttpClient.Builder()
    .connectTimeout(PROBE_TIMEOUT_S, TimeUnit.SECONDS)
    .readTimeout(PROBE_TIMEOUT_S, TimeUnit.SECONDS)
    .callTimeout(PROBE_TIMEOUT_S, TimeUnit.SECONDS)
    .followRedirects(false)
    .followSslRedirects(false)
    .build()

  fun probe(origin: String, accepted: String?, userAgent: String): JSONObject {
    val base = origin.toHttpUrlOrNull()
      ?: return refused("Enter a valid server address.")
    val endpoint = base.resolve(STATUS_PATH)
      ?: return refused("Enter a valid server address.")
    val isHttps = base.scheme == "https"
    val seenTrusted = AtomicReference<Boolean?>(null)
    val seenUntrusted = AtomicReference<String?>(null)

    val client = if (isHttps) {
      buildTlsClient(accepted, seenTrusted, seenUntrusted)
        ?: return refused("TLS initialization failed.")
    } else {
      baseClient
    }

    val request = Request.Builder()
      .url(endpoint)
      .header("User-Agent", userAgent)
      .header("Accept", "application/json")
      .build()

    return try {
      client.newCall(request).execute().use { response ->
        if (!isHttps && response.isRedirect &&
          isSameHostHttpsRedirect(endpoint.toString(), response.header("Location"))
        ) {
          return JSONObject().put("kind", "redirectsToHttps")
        }
        val code = response.code
        if (code in 500..599) {
          return refused("The server is not ready (HTTP $code).")
        }
        val rawBody = response.body?.string().orEmpty()
        val data = try {
          JSONObject(rawBody).optJSONObject("data")
        } catch (_: JSONException) {
          null
        }
        if (code !in 200..299 || data == null || data.optString("loginUrl").isEmpty()) {
          return refused("This address is not a Gajae server.")
        }
        if (data.optBoolean("mobileSignIn", false) != true) {
          return refused(
            "This server lacks mobile sign-in support. Use a Gajae build with mobile sign-in enabled."
          )
        }
        if (isHttps) {
          JSONObject().put("kind", "ready").put("trusted", seenTrusted.get() == true)
        } else {
          JSONObject().put("kind", "plainReady")
        }
      }
    } catch (error: IOException) {
      val untrusted = seenUntrusted.get()
      val detail = describeProbeError(error)
      when {
        untrusted != null -> JSONObject().put("kind", "untrusted").put("fingerprint", untrusted)
        seenTrusted.get() != null -> refused("Could not reach this server. Check the address and your network. ($detail)")
        else -> JSONObject().put("kind", "unreachable").put("detail", detail)
      }
    }
  }

  private fun buildTlsClient(
    accepted: String?,
    seenTrusted: AtomicReference<Boolean?>,
    seenUntrusted: AtomicReference<String?>
  ): OkHttpClient? {
    val platform = systemTrustManager() ?: return null
    val defaultHostname = HttpsURLConnection.getDefaultHostnameVerifier()
    val verifier = object : X509TrustManager {
      override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        val fingerprint = sha256(chain[0])
        try {
          platform.checkServerTrusted(chain, authType)
          seenTrusted.set(true)
        } catch (error: CertificateException) {
          if (accepted != null && fingerprint == accepted) {
            seenTrusted.set(false)
          } else {
            seenUntrusted.set(fingerprint)
            throw error
          }
        }
      }

      override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) =
        platform.checkClientTrusted(chain, authType)

      override fun getAcceptedIssuers(): Array<X509Certificate> = platform.acceptedIssuers
    }

    val context = runCatching {
      SSLContext.getInstance("TLS").apply { init(null, arrayOf(verifier), null) }
    }.getOrNull() ?: return null

    return baseClient.newBuilder()
      .sslSocketFactory(context.socketFactory, verifier)
      .hostnameVerifier { hostname, session ->
        if (defaultHostname.verify(hostname, session)) {
          true
        } else {
          val leaf = runCatching { session.peerCertificates.firstOrNull() }.getOrNull()
          val fingerprint = leaf?.let(::sha256)
          if (accepted != null && fingerprint == accepted) {
            seenTrusted.set(false)
            true
          } else {
            if (fingerprint != null) seenUntrusted.set(fingerprint)
            false
          }
        }
      }
      .build()
  }

  private fun systemTrustManager(): X509TrustManager? = runCatching {
    val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
    factory.init(null as KeyStore?)
    factory.trustManagers.filterIsInstance<X509TrustManager>().firstOrNull()
  }.getOrNull()

  private fun sha256(certificate: Certificate): String =
    MessageDigest.getInstance("SHA-256").digest(certificate.encoded)
      .joinToString("") { "%02x".format(it) }

  private fun refused(detail: String) = JSONObject().put("kind", "refused").put("detail", detail)
}
