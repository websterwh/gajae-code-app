package com.gajae.mobile

import java.net.URI

/** Pure update metadata and verification helpers, unit-tested without Android. */
object UpdateLogic {
  const val RELEASES_URL = "https://api.github.com/repos/websterwh/gajae-code-app/releases?per_page=30"
  const val TAG_PREFIX = "mobile-v"
  const val CHECKSUM_ASSET = "SHA256SUMS"
  const val SIGNING_CERTIFICATE_SHA256 =
    "e8eab1644aaf15f90dbba2a1998ca2eeb371bc28f00667bc4c3de865f709d280"

  private val ALLOWED_HOSTS = setOf(
    "api.github.com",
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
  )

  private val VERSION_PATTERN = Regex("""^(\d+)\.(\d+)\.(\d+)$""")
  private val SHA256_PATTERN = Regex("""^[0-9a-f]{64}$""")
  private val SESSION_ID_PATTERN = Regex("""\[(\d+)]""")

  data class AppVersion(val major: Int, val minor: Int, val patch: Int) : Comparable<AppVersion> {
    override fun compareTo(other: AppVersion): Int {
      if (major != other.major) return major.compareTo(other.major)
      if (minor != other.minor) return minor.compareTo(other.minor)
      return patch.compareTo(other.patch)
    }

    override fun toString(): String = "$major.$minor.$patch"
  }

  data class ReleaseAsset(val name: String, val url: String, val size: Long)

  data class ReleaseCandidate(
    val tag: String,
    val draft: Boolean,
    val name: String,
    val notes: String,
    val publishedAt: String,
    val assets: List<ReleaseAsset>,
  )

  data class UpdateRelease(
    val version: String,
    val tag: String,
    val name: String,
    val notes: String,
    val publishedAt: String,
    val apkName: String,
    val apkUrl: String,
    val apkSize: Long,
    val checksumUrl: String,
  )

  fun parseVersion(raw: String): AppVersion? {
    val cleaned = raw.trim().removePrefix(TAG_PREFIX).removePrefix("v")
    val match = VERSION_PATTERN.matchEntire(cleaned) ?: return null
    val (major, minor, patch) = match.destructured
    return AppVersion(
      major.toIntOrNull() ?: return null,
      minor.toIntOrNull() ?: return null,
      patch.toIntOrNull() ?: return null,
    )
  }

  fun expectedApkName(version: String): String = "gajae-mobile-$version-android-arm64.apk"

  fun isAllowedUpdateUrl(raw: String): Boolean {
    val uri = runCatching { URI(raw) }.getOrNull() ?: return false
    val host = uri.host?.lowercase() ?: return false
    return uri.scheme.equals("https", ignoreCase = true) && host in ALLOWED_HOSTS
  }

  /** Selects the highest non-draft `mobile-vX.Y.Z` release newer than [currentVersion]. */
  fun selectLatestUpdate(candidates: List<ReleaseCandidate>, currentVersion: String): UpdateRelease? {
    val current = parseVersion(currentVersion) ?: return null
    var bestVersion: AppVersion? = null
    var best: UpdateRelease? = null
    for (candidate in candidates) {
      if (candidate.draft || !candidate.tag.startsWith(TAG_PREFIX)) continue
      val version = parseVersion(candidate.tag) ?: continue
      if (version <= current) continue
      if (bestVersion != null && version <= bestVersion) continue
      val apkName = expectedApkName(version.toString())
      val apk = candidate.assets.firstOrNull {
        it.name == apkName && it.size > 0 && isAllowedUpdateUrl(it.url)
      } ?: continue
      val sums = candidate.assets.firstOrNull {
        it.name == CHECKSUM_ASSET && isAllowedUpdateUrl(it.url)
      } ?: continue
      bestVersion = version
      best = UpdateRelease(
        version = version.toString(),
        tag = candidate.tag,
        name = candidate.name.ifBlank { "Gajae $version" },
        notes = candidate.notes,
        publishedAt = candidate.publishedAt,
        apkName = apk.name,
        apkUrl = apk.url,
        apkSize = apk.size,
        checksumUrl = sums.url,
      )
    }
    return best
  }

  /** Parses GNU `sha256sum` output, tolerating `./` and `*` binary prefixes. */
  fun parseSha256Sums(content: String, assetName: String): String? {
    for (line in content.lineSequence()) {
      val trimmed = line.trim()
      if (trimmed.isEmpty()) continue
      val match = Regex("""^([0-9a-fA-F]{64})\s+[* ]?(.*)$""").matchEntire(trimmed) ?: continue
      val hash = match.groupValues[1].lowercase()
      val file = match.groupValues[2].trim().removePrefix("./")
      if (file == assetName && SHA256_PATTERN.matches(hash)) return hash
    }
    return null
  }

  /** Parses `Success: created install session [12345].` from `cmd package install-create`. */
  fun parseInstallSessionId(output: String): String? {
    if (!output.contains("Success", ignoreCase = true)) return null
    return SESSION_ID_PATTERN.find(output)?.groupValues?.get(1)
  }

  /**
   * Verifies that the downloaded APK matches both the installed app's signing
   * certificates and the pinned official release certificate.
   */
  fun signingCertificateError(installedCerts: Set<String>, archiveCerts: Set<String>): String? {
    if (installedCerts.isEmpty() || archiveCerts.isEmpty()) {
      return "Could not verify APK signing certificate."
    }
    val installed = installedCerts.mapTo(mutableSetOf()) { it.lowercase() }
    val archive = archiveCerts.mapTo(mutableSetOf()) { it.lowercase() }
    if (installed != archive) {
      return "Downloaded APK signing certificate does not match the installed app."
    }
    if (SIGNING_CERTIFICATE_SHA256 !in archive) {
      return "Downloaded APK is not signed with the official Gajae release certificate."
    }
    return null
  }
}
