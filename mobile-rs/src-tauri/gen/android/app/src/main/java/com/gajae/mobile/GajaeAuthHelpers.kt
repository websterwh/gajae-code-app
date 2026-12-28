package com.gajae.mobile

import android.net.Uri
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/**
 * Pure Kotlin helpers for server origin normalization, SHA-256 certificate
 * formatting, and mobile OIDC PKCE sign-in. Unit-tested on the JVM.
 */
data class OidcAttempt(
  val serverOrigin: String,
  val verifier: String,
  val startUrl: String,
)

internal fun normalizeServerOrigin(raw: String): String? {
  val trimmed = raw.trim()
  if (trimmed.isEmpty()) return null
  val candidate = if (trimmed.contains("://")) trimmed else "https://$trimmed"
  val uri = runCatching { URI(candidate) }.getOrNull() ?: return null
  val scheme = uri.scheme?.lowercase() ?: return null
  if (scheme != "http" && scheme != "https") return null
  val host = uri.host?.takeIf { it.isNotBlank() } ?: return null
  val defaultPort = if (scheme == "https") 443 else 80
  val portPart = if (uri.port != -1 && uri.port != defaultPort) ":${uri.port}" else ""
  return "$scheme://$host$portPart"
}

internal fun formatCertificateFingerprint(hex: String): String {
  val clean = hex.trim().lowercase().replace(":", "")
  if (clean.isEmpty()) return ""
  return clean.uppercase().chunked(16).joinToString("\n") { line ->
    line.chunked(2).joinToString(":")
  }
}

internal fun sha256Hex(input: String): String {
  val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
  return digest.joinToString("") { "%02x".format(it) }
}

internal fun generateOidcAttempt(serverOrigin: String, returnTo: String = "/"): OidcAttempt {
  val bytes = ByteArray(32)
  SecureRandom().nextBytes(bytes)
  val verifier = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
  val challenge = sha256Hex(verifier)
  val encodedReturn = java.net.URLEncoder.encode(returnTo, "UTF-8")
  val startUrl = "$serverOrigin/api/auth/oidc/start?returnTo=$encodedReturn&app_challenge=$challenge"
  return OidcAttempt(serverOrigin = serverOrigin, verifier = verifier, startUrl = startUrl)
}

internal fun parseOidcCallback(returnedUrl: String): Result<String> {
  val uri = runCatching { URI(returnedUrl) }.getOrNull()
    ?: return Result.failure(IllegalArgumentException("Sign-in returned an invalid address."))
  val params = uri.rawQuery.orEmpty()
    .split('&')
    .filter { it.contains('=') }
    .associate { pair ->
      val key = java.net.URLDecoder.decode(pair.substringBefore('='), "UTF-8")
      val value = java.net.URLDecoder.decode(pair.substringAfter('='), "UTF-8")
      key to value
    }
  params["error"]?.takeIf { it.isNotBlank() }?.let {
    return Result.failure(IllegalStateException(it))
  }
  val code = params["code"]?.takeIf { it.isNotBlank() }
    ?: return Result.failure(IllegalStateException("Sign-in did not finish. Try again."))
  return Result.success(code)
}

internal fun isSignedInCallback(uri: Uri, packageName: String): Boolean {
  return uri.scheme == packageName && uri.host == "signed-in"
}

internal fun assetFilenameFromPath(rawPath: String): String? {
  val clean = rawPath.trim()
  if (clean.isEmpty()) return null
  if (clean.contains("..") || clean.contains('\u0000')) return null
  if (clean.startsWith("/api/assets/images/")) {
    return clean.removePrefix("/api/assets/images/").substringBefore('?').takeIf {
      it.isNotBlank() && !it.contains('/') && !it.contains('\\')
    }
  }
  if (clean.startsWith("http://") || clean.startsWith("https://")) return null
  val name = clean.substringAfterLast('/').substringAfterLast('\\')
  return name.takeIf { it.isNotBlank() && !it.contains("..") }
}
