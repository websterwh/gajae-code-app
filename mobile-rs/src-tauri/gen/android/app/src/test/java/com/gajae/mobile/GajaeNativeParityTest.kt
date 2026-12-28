package com.gajae.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GajaeNativeParityTest {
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
              "label": "Claude",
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
            {"projectId": "p1", "displayName": "app", "mode": "ask", "alwaysAllow": ["read", "search"]}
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

    val fs = parseFsEntries("""{"path":"/workspace","suggestions":[{"path":"/workspace/app","name":"app","type":"directory"}]}""")
    assertEquals(1, fs.size)
    assertEquals("/workspace/app", fs[0].path)
    assertTrue(fs[0].isDirectory)

    val arch = parseArchivedSessions("""{"data":{"sessions":[{"id":"sa1","summary":"Old chat","projectId":"p1"}]}}""")
    assertEquals(1, arch.size)
    assertTrue(arch[0].archived)

    val sched = parseSchedules("""{"items":[{"id":"sch1","sessionId":"s1","message":"Run tests","status":"scheduled","runAt":"2026-12-29T00:00:00Z"}]}""")
    assertEquals(1, sched.size)
    assertEquals("Run tests", sched[0].prompt)
  }

  @Test fun `parses mcp, skills, packages, github repos, remote computers, stats, and acp`() {
    val mcp = parseMcpServers("""{"servers":[{"name":"context7","url":"https://mcp.example","enabled":true,"pinned":true,"status":"connected"}]}""")
    assertEquals(1, mcp.size)
    assertEquals("http", mcp[0].transport)
    assertTrue(mcp[0].pinned)

    val skills = parseSkills("""{"skills":[{"name":"ralplan","description":"Plan work","enabled":true}]}""")
    assertEquals(1, skills.size)
    assertEquals("ralplan", skills[0].name)

    val pkgs = parsePackages("""{"packages":[{"manager":"npm","name":"foo","version":"1.2.3","latestVersion":"2.0.0"}]}""")
    assertEquals(1, pkgs.size)
    assertEquals("2.0.0", pkgs[0].latestVersion)

    val repos = parseGitHubRepos("""{"repositories":[{"name":"app","full_name":"websterwh/app","clone_url":"https://github.com/websterwh/app.git","private":true}]}""")
    assertEquals(1, repos.size)
    assertTrue(repos[0].isPrivate)

    val comps = parseRemoteComputers("""{"devices":[{"deviceId":"d1","name":"Mac","platform":"darwin","online":true,"selected":true}]}""")
    assertEquals(1, comps.size)
    assertTrue(comps[0].online && comps[0].selected)

    val stats = parseStatsOverview("""{"success":true,"data":{"totals":{"sessions":10,"messages":200,"inputTokens":5000,"outputTokens":1500,"costUsd":0.42},"byModel":[{"model":"gemini","inputTokens":5000,"outputTokens":1500,"costUsd":0.42}],"byProject":[{"name":"app","totalTokens":6500,"costUsd":0.42,"sessions":10}]}}""")
    assertEquals(10, stats.totalSessions)
    assertEquals(0.42, stats.totalCostUsd, 0.001)
    assertEquals(1, stats.byModel.size)
    assertEquals(1, stats.byProject.size)

    val agents = parseAcpAgents("""{"agents":[{"id":"a1","name":"Codex ACP","installed":true}]}""")
    assertEquals(1, agents.size)
    val acpSessions = parseAcpSessions("""{"sessions":[{"id":"as1","title":"Refactor","agentId":"a1","cwd":"/repo","status":"running"}]}""")
    assertEquals(1, acpSessions.size)
    assertEquals("running", acpSessions[0].status)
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
