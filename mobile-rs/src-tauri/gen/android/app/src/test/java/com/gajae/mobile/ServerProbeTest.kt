package com.gajae.mobile

import java.net.UnknownHostException
import javax.net.ssl.SSLHandshakeException
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerProbeTest {
  @Test fun `describes exception chain cleanly`() {
    val root = UnknownHostException("Unable to resolve host \"gjc.gleggers.com\"")
    val wrapped = SSLHandshakeException("Handshake failed").apply { initCause(root) }
    val description = describeProbeError(wrapped)
    assertTrue(description.contains("SSLHandshakeException: Handshake failed"))
    assertTrue(description.contains("UnknownHostException: Unable to resolve host"))
  }

  @Test fun `detects same-host HTTPS redirects from HTTP`() {
    assertTrue(
      isSameHostHttpsRedirect(
        "http://gjc.gleggers.com/api/auth/oidc/status",
        "https://gjc.gleggers.com/api/auth/oidc/status",
      )
    )
    assertFalse(
      isSameHostHttpsRedirect(
        "http://gjc.gleggers.com/api/auth/oidc/status",
        "https://other.example/api/auth/oidc/status",
      )
    )
    assertFalse(
      isSameHostHttpsRedirect(
        "http://gjc.gleggers.com/api/auth/oidc/status",
        "http://gjc.gleggers.com/login",
      )
    )
    assertFalse(
      isSameHostHttpsRedirect("http://gjc.gleggers.com/api/auth/oidc/status", null)
    )
  }
}
