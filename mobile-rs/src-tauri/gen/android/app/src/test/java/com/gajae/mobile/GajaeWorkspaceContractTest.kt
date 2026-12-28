package com.gajae.mobile

import java.io.IOException
import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Fixtures follow the response shapes in server/index.js, server/routes, server/modules and native/gajae-core. */
class GajaeWorkspaceContractTest {
  @Test fun `errors keep the server message and details in every envelope`() {
    assertEquals(
      "mode must be one of ask, auto_edits, bypass",
      extractErrorMessage("""{"success":false,"error":{"code":"INVALID_PERMISSION_MODE","message":"mode must be one of ask, auto_edits, bypass"}}"""),
    )
    assertEquals("Commit failed: nothing to commit", extractErrorMessage("""{"error":"Commit failed","details":"nothing to commit"}"""))
    assertEquals("Folder already exists", extractErrorMessage("""{"error":"Folder already exists"}"""))
  }

  @Test fun `sign-in is enforced only when the provider is fully configured`() {
    fun status(configured: Boolean, noAuth: Boolean) = parseAuthStatus(
      """{"success":true,"data":{"enabled":true,"configured":$configured,"issuer":"","localAccess":false,"noAuth":$noAuth,"loginUrl":"/api/auth/oidc/start","mobileSignIn":true}}""",
      admitted = false,
    )
    assertTrue(status(configured = true, noAuth = false).oidcEnforced)
    assertFalse(status(configured = false, noAuth = false).oidcEnforced)
    assertFalse(status(configured = true, noAuth = true).oidcEnforced)
  }

  @Test fun `an expired sign-in code is a failure although it redirects`() {
    assertNull(oidcFinishError(303, "/"))
    assertEquals(
      "This sign-in attempt expired. Start again.",
      oidcFinishError(302, "/login?error=This%20sign-in%20attempt%20expired.%20Start%20again."),
    )
  }

  @Test fun `ACP sessions use their own routes`() {
    assertEquals("/api/providers/sessions/s1", sessionPath("s1"))
    assertEquals("DELETE" to "/api/providers/sessions/s1", archiveSessionRequest("s1"))
    assertEquals("POST" to "/api/acp/sessions/one/hide", archiveSessionRequest("acp:one"))
  }

  @Test fun `running sessions and created sessions read the data envelope`() {
    assertEquals(
      setOf("s1", "acp:one"),
      parseRunningSessions("""{"success":true,"data":{"sessions":[{"sessionId":"s1","provider":"gjc","startedAt":1,"lastSeq":4,"awaitingInput":false},{"sessionId":"acp:one","startedAt":2,"canInterrupt":true,"awaitingInput":true}]}}"""),
    )
    assertEquals("s2", extractSessionId("""{"success":true,"data":{"sessionId":"s2","providerSessionId":"p2"}}"""))
    assertThrows(JSONException::class.java) { extractSessionId("""{"success":true,"data":{}}""") }
  }

  private val catalog = """{"success":true,"data":{"provider":"gjc","models":{"DEFAULT":"default",
    "OPTIONS":[{"value":"default","label":"Current","roles":{"default":"openai/gpt-x:high"}}],
    "MODELS":[{"value":"openai/gpt-x","label":"GPT X","group":"openai","contextWindow":400000,"effort":{"default":"medium","values":[{"value":"low"},{"value":"medium"}]}}]},
    "cache":{"source":"fresh","updatedAt":"","expiresAt":""}}}"""

  @Test fun `the model catalog lists presets and models with their efforts`() {
    val models = parseModels(catalog)
    assertEquals(listOf("default", "openai/gpt-x"), models.map { it.value })
    assertEquals(listOf("low", "medium"), models[1].effortValues)
    assertEquals("medium", models[1].effortDefault)
    val cold = parseModels("""{"success":true,"data":{"models":{"DEFAULT":"default","OPTIONS":[{"value":"default","label":"Current"}]}}}""")
    assertEquals(listOf("default"), cold.map { it.value })
  }

  @Test fun `an unpinned session has no model`() {
    assertNull(parseActiveModel("""{"success":true,"data":{"provider":"gjc","sessionId":"s1","supported":true,"changed":false,"model":null}}"""))
    assertEquals("a/b", parseActiveModel("""{"success":true,"data":{"provider":"gjc","sessionId":"s1","supported":true,"changed":true,"model":"a/b"}}"""))
  }

  @Test fun `context use needs both the server estimate and a known window`() {
    val models = parseModels(catalog)
    assertEquals(400_000L, contextWindowFor(models, "default"))
    assertNull(contextWindowFor(models, "unknown/model"))
    assertEquals(25.0, contextPreview(parseContextTokens("""{"success":true,"data":{"tokens":100000}}"""), 400_000L).percent!!, 0.001)
    assertNull(contextPreview(100_000L, null).percent)
    assertNull(parseContextTokens("""{"success":true,"data":null}"""))
  }

  @Test fun `commands need a project and include skills`() {
    assertEquals("", commandQuery(null, "s1"))
    assertEquals("?projectId=p1&sessionId=s1", commandQuery("p1", "s1"))
    assertEquals(
      listOf(GajaeSlashCommand("/init", "Generate AGENTS.md", "bundled")),
      parseCommands("""{"success":true,"data":{"provider":"gjc","commands":[{"name":"/init","description":"Generate AGENTS.md","namespace":"bundled","type":"provider"}]}}"""),
    )
    assertEquals(
      "/skill:ralplan",
      parseSkillCommands("""{"success":true,"data":{"provider":"gjc","skills":[{"name":"ralplan","command":"/skill:ralplan","description":"Plan","scope":"bundled","sourcePath":"x"}]}}""").single().name,
    )
  }

  @Test fun `permission rules use the server field names and modes`() {
    val rule = parsePermissionRule(JSONObject("""{"projectId":"p1","projectPath":"/work/app","mode":"auto_edits","allowAlways":["bash"],"updatedAt":null}"""))
    assertEquals(GajaePermissionRule("p1", "app", "auto_edits", listOf("bash")), rule)
    assertEquals(listOf("ask", "auto_edits", "bypass"), PERMISSION_MODES)
    val failed = parseWsEvent("""{"kind":"permission_always_failed","requestId":"r1","sessionId":"s1","toolName":"bash","message":"Not saved."}""")
    assertEquals("Not saved.", (failed as GajaeWsEvent.PermissionAlwaysFailed).message)
  }

  @Test fun `a project rename is confirmed by its stored name`() {
    val raw = """{"success":true,"data":{"projects":[{"projectId":"p1","path":"/work/app","displayName":"After"},{"projectId":"p2","path":"/work/lib","displayName":"lib"}]}}"""
    assertTrue(projectHasName(raw, "p1", "After"))
    assertFalse(projectHasName(raw, "p1", "Other"))
    assertTrue(projectHasName(raw, "p2", ""))
  }

  @Test fun `git failures sent with status 200 are errors`() {
    val refused = """{"error":"Git operation failed","details":"Failed to get git status: boom"}"""
    for (parse in listOf<(String) -> Any>(::parseGitStatus, ::parseGitBranches, ::parseGitCommits, { parseGitDiff(it) })) {
      assertTrue(assertThrows(IOException::class.java) { parse(refused) }.message!!.contains("boom"))
    }
  }

  @Test fun `git status separates staged files and folders without a repository`() {
    val status = parseGitStatus("""{"branch":"main","worktreeEligible":true,"hasCommits":true,"hasRemotes":false,"modified":["a"],"added":["b"],"deleted":[],"untracked":["c"],"staged":["b"]}""")
    assertEquals(listOf("b"), status.files.filter { it.staged }.map { it.path })
    assertTrue(status.worktreeEligible)
    assertFalse(status.hasRemotes)
    val folder = parseGitStatus("""{"isRepository":false,"branch":null,"worktreeEligible":false,"hasCommits":false,"modified":[],"added":[],"deleted":[],"untracked":[],"staged":[]}""")
    assertFalse(folder.isRepository)
    assertFalse(folder.hasCommits)
  }

  @Test fun `jobs read the native authority snapshot`() {
    val raw = """{"items":[{"jobId":"j1","provider":"gjc","state":"ready","lease":null,"lastSequence":3,"worktreeId":"w","branch":"job/j1","baseCommit":"c","repositoryRoot":"/work/app","createdAt":"2026-12-28 20:00:00","prompt":null,"currentRun":{"runId":"r","appSessionId":"s1","providerSessionId":null},"dispatchCheckpoint":null}],"nextCursor":null}"""
    val job = parseJobs(raw, archived = true).single()
    assertEquals("ready", job.status)
    assertEquals("/work/app", job.projectPath)
    assertEquals("s1", job.sessionId)
    assertEquals("", job.message)
    assertTrue(job.archived)
    assertEquals("+new", parseJobDiff("""{"text":"+new","paths":["a"]}"""))
  }

  @Test fun `job events read the payload`() {
    val events = parseJobEvents("""{"events":[{"sequence":1,"eventId":"e1","payload":{"kind":"stream_end","content":"Done"}},{"sequence":2,"eventId":"e2","payload":{"schemaVersion":1,"kind":"job_terminal","runId":"r","outcome":"failed","jobState":"failed","reason":"exit 1"}}],"nextCursor":2}""")
    assertEquals(listOf(1L, 2L), events.map { it.seq })
    assertEquals(listOf("Done", "exit 1"), events.map { it.summary })
    assertEquals("job_terminal", events[1].type)
  }

  @Test fun `schedules read state and due time`() {
    val item = parseSchedules("""{"items":[{"id":"t1","owner":"1","sessionId":"s1","model":"","effort":"default","prompt":"check","mode":"time","intervalMs":null,"dueAt":0,"checkAt":0,"state":"failed","attempt":1,"lastOutcome":"failed","lastRunAt":1}],"next":null}""").single()
    assertEquals("failed", item.status)
    assertEquals("1970-01-01T00:00:00Z", item.runAt)
    assertEquals("failed", item.lastError)
  }

  @Test fun `schedule requests carry only a provider model and a due time when needed`() {
    val preset = schedulePayload("s1", " hi ", "profile:fast", "", "idle", 5L)
    assertEquals("", preset.getString("model"))
    assertEquals("default", preset.getString("effort"))
    assertEquals("hi", preset.getString("prompt"))
    assertTrue(preset.getBoolean("authorized"))
    assertFalse(preset.has("dueAt"))
    val timed = schedulePayload("s1", "hi", "a/b", "high", "time", 5L)
    assertEquals("a/b", timed.getString("model"))
    assertEquals(5L, timed.getLong("dueAt"))
  }

  @Test fun `side chat answers stream until done or error`() {
    val delta = """data: {"type":"delta","text":"Hal"}"""
    assertEquals("Hallo", readBtwAnswer(sequenceOf(delta, "", """data: {"type":"done","text":"Hallo"}""")))
    val error = assertThrows(IOException::class.java) { readBtwAnswer(sequenceOf(delta, """data: {"type":"error","message":"No model"}""")) }
    assertEquals("No model", error.message)
    assertThrows(IOException::class.java) { readBtwAnswer(sequenceOf(delta)) }
  }

  @Test fun `shell output is one stream and a killed command has no exit code`() {
    fun run(output: String, exit: String, timedOut: Boolean) =
      parseShellRun("""{"success":true,"data":{"command":"x","cwd":"/","exitCode":$exit,"signal":null,"output":"$output","truncated":false,"timedOut":$timedOut,"durationMs":1}}""")
    assertEquals("ok", run("ok\\n", "0", false))
    assertEquals("(exit 0)", run("", "0", false))
    assertEquals("no\n(exit 2)", run("no", "2", false))
    assertEquals("(timed out)", run("", "null", true))
  }

  @Test fun `quota rings skip providers without a measurable window`() {
    val quotas = parseProviderQuotas("""{"success":true,"data":{"fetchedAt":"","providers":[
      {"provider":"anthropic","providerName":"Claude","accounts":1,"windows":[{"id":"5h","label":"5h","remainingPercent":25}],"status":"ok","stale":false,"fetchedAt":""},
      {"provider":"zai","providerName":"Z.ai","accounts":1,"windows":[{"id":"m","label":"Month","used":30,"limit":120}],"status":"ok","stale":false,"fetchedAt":""},
      {"provider":"xai","providerName":"xAI","accounts":1,"windows":[],"status":"unsupported","stale":false,"fetchedAt":""}]}}""")
    assertEquals(listOf("Claude" to 75.0, "Z.ai" to 25.0), quotas.map { it.label to it.usedPercent })
  }
}
