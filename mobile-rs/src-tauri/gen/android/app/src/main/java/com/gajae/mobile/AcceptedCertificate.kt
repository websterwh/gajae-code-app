package com.gajae.mobile

import android.content.Intent
import android.net.Uri
import android.net.http.SslError
import android.webkit.SslErrorHandler
import android.webkit.WebView
import android.widget.Toast
import java.io.IOException
import java.io.OutputStream
import java.net.URL
import java.security.MessageDigest
import java.security.cert.Certificate
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import okhttp3.OkHttpClient

/**
 * The one untrusted certificate the user accepted on the connect screen, for
 * the connected server only. Every other certificate gets Android's own checks.
 */
object AcceptedCertificate {
  private var origin: Uri? = null
  private var fingerprint: String? = null

  /** Called on the main thread, like [review]. */
  fun use(origin: String, fingerprint: String?) {
    this.origin = Uri.parse(origin)
    this.fingerprint = fingerprint
  }

  /** The fingerprint to require from the connected server outside the web view. */
  fun current(): String? = fingerprint

  /** Called by the generated RustWebViewClient; see `mobile-rs/.cargo/config.toml`. */
  fun review(view: WebView, handler: SslErrorHandler, error: SslError) {
    if (!isServer(Uri.parse(error.url))) return handler.cancel()
    val certificate = error.certificate.x509Certificate
    if (certificate != null && matches(certificate, fingerprint)) return handler.proceed()
    handler.cancel()
    // The connect screen shows the new certificate and asks again.
    val context = view.context
    Toast.makeText(context, R.string.certificate_rejected, Toast.LENGTH_LONG).show()
    context.startActivity(Intent(context, NativeChatActivity::class.java).setAction(ACTION_CHANGE_SERVER))
  }

  private fun isServer(url: Uri): Boolean {
    val server = origin ?: return false
    val port = { uri: Uri -> if (uri.port == -1) 443 else uri.port }
    return server.scheme == "https" && url.scheme in setOf("https", "wss") &&
      url.host.equals(server.host, ignoreCase = true) && port(url) == port(server)
  }

  /** DownloadManager cannot accept a certificate, so this replaces it. Blocks. */
  fun download(url: String, fingerprint: String, headers: Map<String, String>, target: OutputStream) {
    val connection = URL(url).openConnection() as HttpsURLConnection
    try {
      val context = SSLContext.getInstance("TLS")
      context.init(null, arrayOf(Pinned(fingerprint)), null)
      connection.sslSocketFactory = context.socketFactory
      // The certificate itself identifies the server, whatever name it carries.
      connection.setHostnameVerifier { _, session -> matches(session.peerCertificates[0], fingerprint) }
      connection.instanceFollowRedirects = false // The headers hold the session cookie.
      connection.connectTimeout = 15_000
      connection.readTimeout = 60_000
      headers.forEach(connection::setRequestProperty)
      if (connection.responseCode != 200) throw IOException("HTTP ${connection.responseCode}")
      connection.inputStream.use { it.copyTo(target) }
    } finally {
      connection.disconnect()
    }
  }

  /** The same exception for the phone control socket; without one the normal checks stay. */
  fun trust(client: OkHttpClient, accepted: String?): OkHttpClient {
    if (accepted == null) return client
    val pinned = Pinned(accepted)
    val context = SSLContext.getInstance("TLS")
    context.init(null, arrayOf(pinned), null)
    return client.newBuilder()
      .sslSocketFactory(context.socketFactory, pinned)
      .hostnameVerifier { _, session -> matches(session.peerCertificates[0], accepted) }
      .build()
  }

  private fun matches(certificate: Certificate, fingerprint: String?): Boolean =
    MessageDigest.getInstance("SHA-256").digest(certificate.encoded)
      .joinToString("") { "%02x".format(it) } == fingerprint

  private class Pinned(private val fingerprint: String) : X509TrustManager {
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
      if (!matches(chain[0], fingerprint)) throw CertificateException("The server's certificate changed.")
    }

    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) =
      throw CertificateException("Not a server.")

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
  }
}
