package com.gajae.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GajaeNativeLogicTest {
  @Test fun `normalizes server origins cleanly`() {
    assertEquals("https://gjc.example.com", normalizeServerOrigin("gjc.example.com"))
    assertEquals("https://gjc.example.com", normalizeServerOrigin("https://gjc.example.com:443/foo"))
    assertEquals("http://192.168.1.5:3001", normalizeServerOrigin("http://192.168.1.5:3001/"))
    assertNull(normalizeServerOrigin("   "))
    assertNull(normalizeServerOrigin("ftp://example.com"))
  }

  @Test fun `formats SHA-256 certificate fingerprints into 8-byte colon rows`() {
    val raw = "aabbccddeeff00112233445566778899"
    val formatted = formatCertificateFingerprint(raw)
    assertEquals(
      "AA:BB:CC:DD:EE:FF:00:11\n22:33:44:55:66:77:88:99",
      formatted,
    )
    assertEquals("", formatCertificateFingerprint(""))
  }

  @Test fun `builds OIDC PKCE attempt and parses callback`() {
    val attempt = generateOidcAttempt("https://gjc.example.com", "/session/1")
    assertTrue(attempt.startUrl.startsWith("https://gjc.example.com/api/auth/oidc/start?"))
    assertTrue(attempt.startUrl.contains("app_challenge=${sha256Hex(attempt.verifier)}"))
    assertFalse(attempt.startUrl.contains(attempt.verifier))

    val ok = parseOidcCallback("com.gajae.mobile://signed-in?code=secret-code")
    assertEquals("secret-code", ok.getOrNull())

    val err = parseOidcCallback("com.gajae.mobile://signed-in?error=Access%20denied")
    assertTrue(err.isFailure)
    assertEquals("Access denied", err.exceptionOrNull()?.message)
  }

  @Test fun `extracts image asset filenames safely`() {
    assertEquals("tool-abc.png", assetFilenameFromPath("/assets/tool-abc.png"))
    assertEquals("shot.png", assetFilenameFromPath("/api/assets/images/shot.png?v=1"))
    assertNull(assetFilenameFromPath("../secret.png"))
    assertNull(assetFilenameFromPath("https://evil.example/a.png"))
  }

  @Test fun `splits markdown code fences with language tags`() {
    val md = "Intro\n```kotlin\nval x = 1\n```\nOutro"
    val segs = splitCodeFencesWithLanguage(md)
    assertEquals(3, segs.size)
    assertFalse(segs[0].isCode)
    assertTrue(segs[1].isCode)
    assertEquals("kotlin", segs[1].language)
    assertEquals("val x = 1", segs[1].content)
    assertFalse(segs[2].isCode)
  }

  @Test fun `parses user messages with inline images and image-only turns`() {
    val raw = """
      {
        "data": {
          "messages": [
            {
              "id": "u1",
              "kind": "text",
              "role": "user",
              "content": "Look at this",
              "images": [{ "path": "tool-123.png", "name": "shot.png", "mimeType": "image/png" }]
            },
            {
              "id": "u2",
              "kind": "text",
              "role": "user",
              "content": "",
              "images": [{ "path": "tool-456.png", "mimeType": "image/png" }]
            }
          ]
        }
      }
    """.trimIndent()
    val parsed = parseMessages("sess-1", raw)
    assertEquals(2, parsed.size)
    assertEquals("Look at this", parsed[0].content)
    assertEquals(1, parsed[0].images.size)
    assertEquals("tool-123.png", parsed[0].images[0].path)
    assertEquals("", parsed[1].content)
    assertEquals("tool-456.png", parsed[1].images[0].path)
  }

  @Test fun `parses ui preferences and websocket events`() {
    val prefs = parseUiPreferences("""{"revision":3,"preferences":{"defaultUseWorktree":false,"showImagePreviews":true,"voiceEnabled":true,"voiceStreaming":false}}""")
    assertEquals(3, prefs.revision)
    assertFalse(prefs.defaultUseWorktree)
    assertTrue(prefs.showImagePreviews)
    assertTrue(prefs.voiceEnabled)
    assertFalse(prefs.voiceStreaming)

    val draining = parseWsEvent("""{"kind":"server_draining"}""")
    assertTrue(draining is GajaeWsEvent.ServerDraining)

    val perm = parseWsEvent("""{"kind":"permission_request","requestId":"r1","sessionId":"s1","toolName":"bash","input":{"command":"ls"}}""")
    assertNotNull(perm)
    assertTrue(perm is GajaeWsEvent.PermissionRequest)
    assertEquals("bash", (perm as GajaeWsEvent.PermissionRequest).request.toolName)
  }

  @Test fun `parses projects using server projectId shape`() {
    val raw = """
      [
        {
          "projectId": "proj-1",
          "path": "/workspace/app",
          "displayName": "app",
          "fullPath": "/workspace/app",
          "isStarred": false,
          "origin": "explicit",
          "sessions": [
            {
              "id": "sess-1",
              "provider": "gjc",
              "summary": "Fix mobile sessions",
              "isStarred": false,
              "messageCount": 0,
              "lastActivity": "2026-12-28T10:00:00.000Z"
            }
          ],
          "sessionMeta": { "hasMore": false, "total": 1 }
        }
      ]
    """.trimIndent()
    val projects = parseProjects(raw)
    assertEquals(1, projects.size)
    assertEquals("proj-1", projects[0].id)
    assertEquals("app", projects[0].name)
    assertEquals("/workspace/app", projects[0].path)
    assertEquals(1, projects[0].sessions.size)
    assertEquals("sess-1", projects[0].sessions[0].id)
    assertEquals("Fix mobile sessions", projects[0].sessions[0].title)
  }

  @Test fun `parses git status, git diff, and jobs using server shapes`() {
    val git = parseGitStatus("""{"branch":"main","modified":["a.kt"],"added":[],"deleted":[],"untracked":["b.kt"],"staged":["a.kt"]}""")
    assertEquals("main", git.branch)
    assertEquals(2, git.files.size)
    assertTrue(git.files.first { it.path == "a.kt" }.staged)
    assertFalse(git.files.first { it.path == "b.kt" }.staged)

    val nonRepo = parseGitStatus("""{"isRepository":false,"branch":null,"modified":[],"added":[],"deleted":[],"untracked":[],"staged":[]}""")
    assertEquals("No repository", nonRepo.branch)
    assertEquals("Not a git repository", nonRepo.error)

    val diff = parseGitDiff(
      """{"branch":"main","files":[{"path":"a.kt","patch":"@@ -1 +1 @@\n-old\n+new"}]}""",
      "a.kt",
    )
    assertEquals("@@ -1 +1 @@\n-old\n+new", diff)

    val jobs = parseJobs("""{"items":[{"jobId":"j1","state":"running","prompt":"Fix bug","repositoryRoot":"/repo"}],"nextCursor":null}""")
    assertEquals(1, jobs.size)
    assertEquals("j1", jobs[0].id)
    assertEquals("running", jobs[0].status)
  }
}
