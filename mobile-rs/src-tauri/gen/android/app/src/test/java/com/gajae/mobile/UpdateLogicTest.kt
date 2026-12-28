package com.gajae.mobile

import com.gajae.mobile.UpdateLogic.AppVersion
import com.gajae.mobile.UpdateLogic.ReleaseAsset
import com.gajae.mobile.UpdateLogic.ReleaseCandidate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateLogicTest {
  private fun asset(name: String, url: String, size: Long = 10_000L) =
    ReleaseAsset(name, url, size)

  private fun candidate(
    tag: String,
    draft: Boolean = false,
    assets: List<ReleaseAsset>? = null,
  ): ReleaseCandidate {
    val version = tag.removePrefix("mobile-v")
    val defaultAssets = listOf(
      asset(
        "gajae-mobile-$version-android-arm64.apk",
        "https://github.com/websterwh/gajae-code-app/releases/download/$tag/gajae-mobile-$version-android-arm64.apk",
      ),
      asset(
        "SHA256SUMS",
        "https://github.com/websterwh/gajae-code-app/releases/download/$tag/SHA256SUMS",
        size = 105L,
      ),
    )
    return ReleaseCandidate(
      tag = tag,
      draft = draft,
      name = "Gajae for Android $version (preview)",
      notes = "Release notes",
      publishedAt = "2026-12-28T06:00:00Z",
      assets = assets ?: defaultAssets,
    )
  }

  @Test fun `parses and compares semantic versions`() {
    assertEquals(AppVersion(0, 4, 0), UpdateLogic.parseVersion("0.4.0"))
    assertEquals(AppVersion(0, 4, 1), UpdateLogic.parseVersion("mobile-v0.4.1"))
    assertEquals(AppVersion(1, 2, 3), UpdateLogic.parseVersion("v1.2.3"))
    assertTrue(UpdateLogic.parseVersion("0.10.0")!! > UpdateLogic.parseVersion("0.9.9")!!)
    assertNull(UpdateLogic.parseVersion("0.4.0-beta.1"))
    assertNull(UpdateLogic.parseVersion("invalid"))
  }

  @Test fun `selects highest non-draft mobile release newer than current`() {
    val candidates = listOf(
      candidate("v2.0.0-beta.20"),
      candidate("agent-desktop-companion-v0.1.3"),
      candidate("mobile-v0.4.0"),
      candidate("mobile-v0.5.0"),
      candidate("mobile-v0.6.0", draft = true),
      candidate("mobile-v0.4.2"),
      candidate(
        "mobile-v0.7.0",
        assets = listOf(
          asset(
            "gajae-mobile-0.7.0-android-arm64.apk",
            "https://evil.example/gajae-mobile-0.7.0-android-arm64.apk",
          ),
          asset(
            "SHA256SUMS",
            "https://github.com/websterwh/gajae-code-app/releases/download/mobile-v0.7.0/SHA256SUMS",
          ),
        ),
      ),
    )
    val selected = UpdateLogic.selectLatestUpdate(candidates, "0.4.0")
    assertEquals("0.5.0", selected?.version)
    assertEquals("mobile-v0.5.0", selected?.tag)
    assertEquals("gajae-mobile-0.5.0-android-arm64.apk", selected?.apkName)
    assertNull(UpdateLogic.selectLatestUpdate(candidates, "0.5.0"))
  }

  @Test fun `requires SHA256SUMS asset`() {
    val onlyApk = candidate(
      "mobile-v0.5.0",
      assets = listOf(
        asset(
          "gajae-mobile-0.5.0-android-arm64.apk",
          "https://github.com/websterwh/gajae-code-app/releases/download/mobile-v0.5.0/gajae-mobile-0.5.0-android-arm64.apk",
        ),
      ),
    )
    assertNull(UpdateLogic.selectLatestUpdate(listOf(onlyApk), "0.4.0"))
  }

  @Test fun `parses SHA256SUMS with dot-slash and binary prefixes`() {
    val hash = "0a31e6b10b593ebe3be55371b5a9888bb8b0baf94cfc092096855ba7171d2914"
    val file = "gajae-mobile-0.4.0-android-arm64.apk"
    assertEquals(hash, UpdateLogic.parseSha256Sums("$hash  ./$file\n", file))
    assertEquals(hash, UpdateLogic.parseSha256Sums("${hash.uppercase()} *$file\n", file))
    assertEquals(hash, UpdateLogic.parseSha256Sums("$hash  $file", file))
    assertNull(UpdateLogic.parseSha256Sums("$hash  other.apk\n", file))
    assertNull(UpdateLogic.parseSha256Sums("notahash  $file\n", file))
  }

  @Test fun `allows only HTTPS GitHub release URLs`() {
    assertTrue(UpdateLogic.isAllowedUpdateUrl("https://api.github.com/repos/websterwh/gajae-code-app/releases"))
    assertTrue(UpdateLogic.isAllowedUpdateUrl("https://github.com/websterwh/gajae-code-app/releases/download/mobile-v0.4.0/app.apk"))
    assertTrue(UpdateLogic.isAllowedUpdateUrl("https://objects.githubusercontent.com/github-production-release-asset/123"))
    assertTrue(UpdateLogic.isAllowedUpdateUrl("https://release-assets.githubusercontent.com/abc"))
    assertFalse(UpdateLogic.isAllowedUpdateUrl("http://github.com/file.apk"))
    assertFalse(UpdateLogic.isAllowedUpdateUrl("https://github.com.evil.example/file.apk"))
    assertFalse(UpdateLogic.isAllowedUpdateUrl("https://example.com/file.apk"))
  }

  @Test fun `parses package manager install session id`() {
    assertEquals("123456789", UpdateLogic.parseInstallSessionId("Success: created install session [123456789]."))
    assertNull(UpdateLogic.parseInstallSessionId("Failure [INSTALL_FAILED_INTERNAL_ERROR]"))
    assertNull(UpdateLogic.parseInstallSessionId("Success: done"))
  }

  @Test fun `verifies signing certificate matches installed app and pinned release key`() {
    val official = UpdateLogic.SIGNING_CERTIFICATE_SHA256
    val other = "0000000000000000000000000000000000000000000000000000000000000000"
    assertNull(UpdateLogic.signingCertificateError(setOf(official), setOf(official.uppercase())))
    assertEquals(
      "Could not verify APK signing certificate.",
      UpdateLogic.signingCertificateError(emptySet(), setOf(official)),
    )
    assertEquals(
      "Could not verify APK signing certificate.",
      UpdateLogic.signingCertificateError(setOf(official), emptySet()),
    )
    assertEquals(
      "Downloaded APK signing certificate does not match the installed app.",
      UpdateLogic.signingCertificateError(setOf(official), setOf(other)),
    )
    assertEquals(
      "Downloaded APK is not signed with the official Gajae release certificate.",
      UpdateLogic.signingCertificateError(setOf(other), setOf(other)),
    )
  }
}
