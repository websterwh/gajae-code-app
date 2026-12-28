package com.gajae.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GajaeNativeParityTest {
  @Test fun `initial and older history pages use strict provider boolean flags`() {
    for (offset in listOf(0, 80)) {
      val uri = java.net.URI(messagePagePath("s 1/+?", 80, offset))
      assertEquals("/api/providers/sessions/s%201%2F%2B%3F/messages", uri.rawPath)
      assertEquals("limit=80&offset=$offset&includeImages=true", uri.query)
    }
  }

  @Test fun `tab conflicts retain remote additions and replay local closes pins and moves`() {
    val a = GajaeSessionTab("a", "A", "p")
    val b = a.copy(id = "b")
    val c = a.copy(id = "c")
    val d = a.copy(id = "d")
    val base = GajaeSessionTabsState(1, listOf(a, b, c))
    val local = GajaeSessionTabsState(1, listOf(c, a.copy(pinned = true)), listOf("b"))
    val remote = GajaeSessionTabsState(2, listOf(a.copy(title = "Renamed"), d, b, c))
    val merged = mergeSessionTabs(base, local, remote)
    assertEquals(listOf(c, d, a.copy(title = "Renamed", pinned = true)), merged.tabs)
    assertEquals(listOf("b"), merged.closed)
    assertEquals(2, merged.revision)
    val cleared = GajaeSessionTabsState(3, emptyList(), listOf("a", "b", "c", "d"))
    assertEquals(cleared, mergeSessionTabs(remote, merged, cleared))
  }

  @Test fun `parses session tabs state and revision`() {
    val raw = """
      {
        "revision": 7,
        "state": {
          "tabs": [
            {"id": "s1", "title": "Fix bug", "project": "p1", "pinned": true},
            {"id": "s2", "title": "Port UI", "project": "p1", "pinned": false}
          ],
          "closed": ["s0"]
        }
      }
    """.trimIndent()
    val state = parseSessionTabs(raw)
    assertEquals(7, state.revision)
    assertEquals(2, state.tabs.size)
    assertTrue(state.tabs[0].pinned)
    assertFalse(state.tabs[1].pinned)
    assertEquals(listOf("s0"), state.closed)
  }

  @Test fun `parses provider quota windows`() {
    val raw = """
      {
        "success": true,
        "data": {
          "providers": [
            {
              "provider": "claude",
              "providerName": "Claude",
              "status": "ok",
              "windows": [{"label": "5h", "remainingPercent": 72.5, "resetAt": "2026-12-28T20:00:00Z"}]
            }
          ]
        }
      }
    """.trimIndent()
    val quotas = parseProviderQuotas(raw)
    assertEquals(1, quotas.size)
    assertEquals("claude", quotas[0].provider)
    assertEquals(27.5, quotas[0].usedPercent, 0.01)
    assertEquals("5h", quotas[0].summary)
  }

  @Test fun `parses project permission rules`() {
    val raw = """
      {
        "success": true,
        "data": {
          "projects": [
            {"projectId": "p1", "projectPath": "/workspace/app", "mode": "ask", "allowAlways": ["read", "search"], "updatedAt": null}
          ]
        }
      }
    """.trimIndent()
    val rules = parsePermissionRules(raw)
    assertEquals(1, rules.size)
    assertEquals("ask", rules[0].mode)
    assertEquals(listOf("read", "search"), rules[0].alwaysAllow)
  }

  @Test fun `parses search hit, archived sessions, and schedules`() {
    val hit = parseSearchHit("""{"sessionId":"s9","projectId":"p1","projectName":"app","summary":"Parity","snippet":"matched text","matchCount":3}""")
    assertNotNull(hit)
    assertEquals("s9", hit!!.sessionId)
    assertEquals(3, hit.matchCount)

    val sseHits = parseSearchHits("""{"projectResult":{"projectId":"p1","projectName":"app","matches":[{"sessionId":"s10","sessionSummary":"SSE Hit","snippet":"found it","matchCount":2}]},"totalMatches":2}""")
    assertEquals(1, sseHits.size)
    assertEquals("s10", sseHits[0].sessionId)
    assertEquals("SSE Hit", sseHits[0].title)
    assertEquals("found it", sseHits[0].snippet)

    val fs = parseFsListing("""{"path":"/workspace","suggestions":[{"path":"/workspace/app","name":"app","type":"directory"}]}""").entries
    assertEquals(1, fs.size)
    assertEquals("/workspace/app", fs[0].path)
    assertTrue(fs[0].isDirectory)

    val arch = parseArchivedSessions("""{"data":{"sessions":[{"id":"sa1","summary":"Old chat","projectId":"p1"}]}}""")
    assertEquals(1, arch.size)
    assertTrue(arch[0].archived)

    val sched = parseSchedules("""{"items":[{"id":"sch1","sessionId":"s1","prompt":"Run tests","state":"scheduled","dueAt":1798502400000}]}""")
    assertEquals(1, sched.size)
    assertEquals("Run tests", sched[0].prompt)
  }

  @Test fun `parses extended websocket events`() {
    assertTrue(parseWsEvent("""{"kind":"session_tabs_changed","revision":5}""") is GajaeWsEvent.SessionTabsChanged)
    assertTrue(parseWsEvent("""{"kind":"session_draft_changed","sessionId":"s1","revision":2,"updatedAt":1234}""") is GajaeWsEvent.SessionDraftChanged)
    assertTrue(parseWsEvent("""{"kind":"chat_steered","sessionId":"s1","steered":true,"content":"stop"}""") is GajaeWsEvent.ChatSteered)
    assertTrue(parseWsEvent("""{"kind":"chat_goal","sessionId":"s1","requestId":"r1","result":{"ok":true}}""") is GajaeWsEvent.ChatGoal)
    assertTrue(parseWsEvent("""{"kind":"permission_always_failed","requestId":"r1","sessionId":"s1","error":"denied"}""") is GajaeWsEvent.PermissionAlwaysFailed)
    val sub = parseWsEvent("""{"kind":"chat_subscribed","sessionId":"s1","isProcessing":true,"pendingPermissions":[{"requestId":"p1","toolName":"bash","input":{"command":"ls"}}]}""")
    assertTrue(sub is GajaeWsEvent.ChatSubscribed)
    assertEquals(1, (sub as GajaeWsEvent.ChatSubscribed).pendingPermissions.size)
  }

  @Test fun `parses server session draft and decodes paste wrapper`() {
    val draft = parseSessionDraft("""{"sessionId":"s1","input":"hello world","revision":4,"updatedAt":999}""")
    assertEquals("s1", draft.sessionId)
    assertEquals("hello world", draft.input)
    assertEquals(4, draft.revision)
    assertEquals(999L, draft.updatedAt)

    assertEquals("plain text", decodeServerDraftText("plain text"))
    val wrapped = "\u0000gjc-paste-v1:{\"input\":\"look at this\",\"blocks\":[{\"id\":\"b1\",\"text\":\"line 1\\nline 2\"}]}"
    assertEquals("look at this\n\nline 1\nline 2", decodeServerDraftText(wrapped))
  }

  @Test fun `summarizes tool calls cleanly`() {
    assertEquals("git status", toolCardSummary("bash", """{"command":"git status"}"""))
    assertEquals("src/App.tsx", toolCardSummary("read", """{"path":"src/App.tsx"}"""))
    assertEquals("foo", toolCardSummary("search", """{"pattern":"foo"}"""))
    assertEquals("1.5M", formatTokens(1_500_000L))
    assertEquals("$0.42", formatUsd(0.42))
  }
}
