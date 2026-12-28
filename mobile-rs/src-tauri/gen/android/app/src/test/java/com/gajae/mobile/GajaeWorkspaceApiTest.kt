package com.gajae.mobile

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class GajaeWorkspaceApiTest {
  @Test fun `quick chat belongs to the returned disposable project`() {
    val session = parseQuickChatSession(
      """{"data":{"sessionId":"s1","provider":"gjc","projectPath":"/tmp/s1","project":{"projectId":"p9","displayName":"Sandbox"}}}"""
    )
    assertEquals("s1", session.id)
    assertEquals("p9", session.projectId)
    assertEquals("Sandbox", session.projectName)
    assertEquals("gjc", session.provider)
    assertThrows(IOException::class.java) {
      parseQuickChatSession("""{"data":{"sessionId":"s1","project":{"projectId":""}}}""")
    }
  }

  @Test fun `project continuation uses nested pagination metadata`() {
    val page = parseProjectSessionsPage(
      """{"projectId":"p9","sessions":[{"id":"s2","summary":"Second"}],"sessionMeta":{"hasMore":true,"total":42}}"""
    )
    assertTrue(page.second)
    assertEquals("p9", page.first.single().projectId)
    assertFalse(parseProjectSessionsPage("""{"projectId":"p9","sessions":[],"sessionMeta":{"hasMore":false,"total":42}}""").second)
  }

  @Test fun `search groups matches by session and displays the first snippet`() {
    val hits = mutableListOf<GajaeSearchHit>()
    readSearchResults(sequenceOf(
      "event: progress", "data: {\"scannedProjects\":10}", "",
      "event: result",
      """data: {"projectResult":{"projectId":"p9","projectName":"repo","projectDisplayName":"Workspace","sessions":[{"sessionId":"s1","provider":"codex","sessionSummary":"One","matches":[{"snippet":"first"},{"snippet":"second"}]},{"sessionId":"s2","provider":"gjc","sessionSummary":"Two","matches":[{"snippet":"third"}]}]}}""",
      "", "event: done", "data: {}",
    )) { hits.add(it) }
    assertEquals(listOf("s1", "s2"), hits.map { it.sessionId })
    assertEquals(GajaeSearchHit("s1", "p9", "Workspace", "One", "codex", "first", 2), hits.first())
    assertEquals("third", hits.last().snippet)
  }

  @Test fun `search failures and premature EOF do not report success`() {
    val error = assertThrows(IOException::class.java) {
      readSearchResults(sequenceOf("event: error", """data: {"error":"Search failed"}""")) {}
    }
    assertEquals("Search failed", error.message)
    assertThrows(IOException::class.java) { readSearchResults(emptySequence()) {} }
  }

  @Test fun `clone reports messages and requires a completed project`() {
    val progress = mutableListOf<String>()
    val first = """data: {"type":"progress","message":"Receiving objects"}"""
    val project = readCloneProgress(sequenceOf(
      first, "", """data: {"type":"complete","project":{"projectId":"p9"},"message":"Done"}""",
    )) { progress.add(it) }
    assertEquals(listOf("Receiving objects"), progress)
    assertEquals("p9", project.getString("projectId"))
    assertThrows(IOException::class.java) { readCloneProgress(sequenceOf(first)) {} }
    val error = assertThrows(IOException::class.java) {
      readCloneProgress(sequenceOf(first, """data: {"type":"error","message":"Clone failed"}""")) {}
    }
    assertEquals("Clone failed", error.message)
  }

  @Test fun `full tool result preserves nested content including whitespace`() {
    assertEquals("  output\n", parseFullToolResult("""{"data":{"toolId":"t1","toolResult":{"content":"  output\n"}}}"""))
    assertEquals("", parseFullToolResult("""{"data":{"toolResult":{"content":""}}}"""))
  }

  @Test fun `archive displays server session title and project name even without project ID`() {
    val session = parseArchivedSessions(
      """{"data":{"sessions":[{"sessionId":"s1","sessionTitle":"Saved","projectId":null,"projectDisplayName":"Workspace","lastActivity":null,"updatedAt":"2026-01-02"}]}}"""
    ).single()
    assertEquals("Saved", session.title)
    assertEquals("Workspace", session.projectName)
    assertEquals("", session.projectId)
    assertEquals("2026-01-02", session.updatedAt)
    assertTrue(session.archived)
  }
}
