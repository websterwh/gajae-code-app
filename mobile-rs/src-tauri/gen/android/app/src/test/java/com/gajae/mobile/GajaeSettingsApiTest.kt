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

/** Fixtures follow the server handlers named above each test. */
class GajaeSettingsApiTest {
  private fun jsonEqual(a: Any?, b: Any?): Boolean = when {
    a is JSONObject && b is JSONObject ->
      a.length() == b.length() && a.keys().asSequence().all { k -> b.has(k) && jsonEqual(a.opt(k), b.opt(k)) }
    a is org.json.JSONArray && b is org.json.JSONArray ->
      a.length() == b.length() && (0 until a.length()).all { i -> jsonEqual(a.opt(i), b.opt(i)) }
    a is Number && b is Number -> a.toString() == b.toString() || a.toDouble() == b.toDouble()
    else -> a == b
  }

  private fun assertJson(expected: String, actual: JSONObject) =
    assertTrue("expected $expected but was $actual", jsonEqual(JSONObject(expected), actual))

  // server/routes/settings.js
  @Test fun `api keys and credentials use database column names and integer flags`() {
    val keys = parseApiKeys(
      """{"apiKeys":[{"id":7,"key_name":"phone","api_key":"ck_1234567...","created_at":"2026-12-01 10:00:00","last_used":null,"is_active":0},{"id":8,"key_name":"mac","api_key":"ck_7654321...","created_at":"2026-12-02 10:00:00","last_used":null,"is_active":1}]}"""
    )
    assertEquals(GajaeApiKeyItem("7", "phone", "ck_1234567...", false, "2026-12-01 10:00:00"), keys[0])
    assertTrue(keys[1].enabled)
    assertEquals("ck_full", parseCreatedApiKey("""{"success":true,"apiKey":{"id":9,"keyName":"phone","apiKey":"ck_full"}}"""))

    val credential = parseCredentials(
      """{"credentials":[{"id":3,"credential_name":"gh","credential_type":"github_token","description":null,"created_at":"2026-12-01","is_active":1}]}"""
    ).single()
    assertEquals(GajaeCredentialItem("3", "gh", "github_token", true), credential)
  }

  // server/routes/user.js
  @Test fun `git identity nulls are blank and repositories are a data array`() {
    assertEquals("" to "", parseGitConfig("""{"success":true,"gitName":null,"gitEmail":null}"""))
    val repo = parseGitHubRepos(
      """{"success":true,"data":[{"fullName":"o/app","name":"app","private":true,"description":"","cloneUrl":"https://github.com/o/app.git"}]}"""
    ).single()
    assertEquals(GajaeGitHubRepo("app", "o/app", "https://github.com/o/app.git", true), repo)
  }

  // server/modules/notifications/notifications.routes.ts
  @Test fun `notification endpoints are addressed by endpointId rather than row id`() {
    val endpoint = parseNotificationEndpoints(
      """{"success":true,"endpoints":[{"id":1,"channel":"webPush","endpointId":"https://push.example/a b","label":null,"metadata":{},"enabled":true,"lastSeenAt":"2026-12-01","createdAt":"2026-12-01","updatedAt":"2026-12-01"}]}"""
    ).single()
    assertEquals("https://push.example/a b", endpoint.id)
    assertEquals(endpoint.id, endpoint.label)
    assertEquals("https%3A%2F%2Fpush.example%2Fa%20b", encodeSegment(endpoint.id))
  }

  // server/modules/mcp/mcp.config.ts, mcp.service.ts, catalog.ts
  @Test fun `mcp servers and catalog keep what install and pin need`() {
    val servers = parseMcpServers(
      """{"success":true,"data":[
        {"name":"a","transport":"stdio","scope":"global","enabled":false,"command":"npx","args":["-y","pkg"],"env":{},"envIsSet":{},"headers":{},"headersIsSet":{},"pin":null,"pinnable":true,"packageName":"pkg","install":null,"availableVersion":"1.2.0"},
        {"name":"b","transport":"stdio","scope":"global","enabled":true,"command":"npx","args":["pkg2"],"env":{},"envIsSet":{},"headers":{},"headersIsSet":{},"pin":"2.0.0","pinnable":true,"packageName":"pkg2","install":{"spec":"pkg2","version":"2.0.0","status":"installed"}},
        {"name":"c","transport":"sse","scope":"global","enabled":true,"url":"https://mcp.example/sse","env":{},"envIsSet":{},"headers":{},"headersIsSet":{},"pin":null,"pinnable":false,"packageName":null,"install":null}]}"""
    )
    assertFalse(servers[0].enabled)
    assertFalse(servers[0].pinned)
    assertEquals("1.2.0", servers[0].pinnableVersion)
    assertTrue(servers[1].pinned)
    assertEquals("2.0.0", servers[1].pinnableVersion)
    assertNull(servers[2].pinnableVersion)

    val entry = parseMcpCatalog(
      """{"success":true,"data":{"entries":[{"name":"ctx","description":"d","transport":"stdio","command":"npx","args":["-y","ctx@1"],"env":[{"name":"KEY","required":true,"secret":true},{"name":"OPT","required":false,"secret":false}],"source":"bundled"}],"nextCursor":null,"counts":{"bundled":1,"overlay":0,"registry":0}}}"""
    ).single()
    assertEquals(listOf("KEY"), entry.requiredEnv)
    assertJson("""{"name":"ctx","transport":"stdio","command":"npx","args":["-y","ctx@1"]}""", mcpServerPayload(entry))
    assertJson("""{"name":"c","transport":"sse","url":"https://mcp.example/sse"}""", mcpServerPayload(servers[2]))
  }

  @Test fun `a typed mcp command is split into command and args`() {
    assertJson(
      """{"name":"x","transport":"stdio","command":"npx","args":["-y","pkg","--dir=/a b","c d",""]}""",
      mcpServerPayload(" x ", """npx -y pkg --dir="/a b" 'c d' """ + "\"\""),
    )
    assertJson("""{"name":"x","transport":"http","url":"https://mcp.example"}""", mcpServerPayload("x", "https://mcp.example"))
  }

  @Test fun `an mcp check that answers ok false is a failure`() {
    assertEquals(2, parseMcpVerification("""{"success":true,"data":{"ok":true,"toolCount":2,"tools":["a","b"]}}"""))
    val failure = assertThrows(IOException::class.java) {
      parseMcpVerification("""{"success":true,"data":{"ok":false,"error":"Timed out waiting for initialize."}}""")
    }
    assertEquals("Timed out waiting for initialize.", failure.message)
  }

  // server/modules/skills/skills.service.ts, skills-registry.service.ts
  @Test fun `skills carry scope and registry results carry the install id`() {
    val skill = parseSkills(
      """{"success":true,"data":{"skills":[{"name":"s","description":"d","scope":"global","command":"/skill:s","enabled":false,"path":"/k/s/SKILL.md","updatedAt":null}],"bundledSkills":[{"name":"ralplan","description":"p"}],"scope":"global","projectPath":null}}"""
    ).single()
    assertEquals(GajaeSkillItem("s", "d", "global", false, "/k/s/SKILL.md"), skill)
    val found = parseRegistrySkills(
      """{"success":true,"data":{"skills":[{"id":"o/r/s","source":"o/r","slug":"s","name":"Nice skill","installs":4}]}}"""
    ).single()
    assertEquals("o/r/s", found.registryId)
  }

  // server/modules/packages/packages.service.ts, suggest.service.ts
  @Test fun `packages are a data array with install state and suggestions carry a spec`() {
    val rows = parsePackages(
      """{"success":true,"data":[{"manager":"npm","name":"a","spec":"a","pin":null,"source":"ui","desired":true,"status":"missing","version":null,"installing":true},{"manager":"uv","name":"b","spec":"b","pin":null,"source":"env","desired":true,"status":"failed","version":"1.0","error":"boom"}]}"""
    )
    assertEquals("installing", rows[0].status)
    assertEquals("", rows[0].version)
    assertEquals("failed", rows[1].status)
    assertEquals("boom", rows[1].error)
    val suggestion = parsePackages("""{"success":true,"data":[{"manager":"aqua","name":"jadx","spec":"skylot/jadx","description":"Dex"}]}""").single()
    assertEquals("skylot/jadx", suggestion.spec)
  }

  // server/modules/memory/memory.service.ts
  @Test fun `each mempalace action sends its own path field`() {
    assertJson("""{"paths":["/w/a"]}""", memPalacePayload("check", " /w/a "))
    assertJson("""{"projectPath":"/w/a"}""", memPalacePayload("init", "/w/a"))
    assertJson("""{"path":"/w/a"}""", memPalacePayload("import", "/w/a"))
    assertEquals(
      "/w/a: initialized",
      parseMemPalaceResult("""{"success":true,"data":{"projects":[{"path":"/w/a","initialized":true}],"initialized":["/w/a"]}}"""),
    )
    assertEquals("mined 3", parseMemPalaceResult("""{"success":true,"data":{"output":"mined 3"}}"""))
  }

  // server/modules/automation/automation.routes.ts, remote-computer-devices.ts
  @Test fun `remote computers take selection from the envelope`() {
    val computers = parseRemoteComputers(
      """{"devices":[{"id":"d1","name":"Mac","os":"darwin","enabled":true,"revoked":false,"publicIdentity":"x","pairedAt":1,"lastSeenAt":1000,"readiness":{"schemaSupported":true,"daemon":"running","safeTools":["desktop_click","local_exec"],"deviceName":"Mac","os":"darwin"},"connected":true},{"id":"d2","name":"New","os":"linux","enabled":false,"revoked":false,"publicIdentity":"y","pairedAt":2,"connected":false}],"selectedDeviceId":"d1"}"""
    )
    assertEquals(GajaeRemoteComputer("d1", "Mac", "darwin", true, true, true, "1970-01-01T00:00:01Z", true), computers[0])
    assertFalse(computers[1].selected || computers[1].enabled || computers[1].shellEnabled)
    assertNull(computers[1].lastSeen)
    assertFalse(parseRemoteComputers("""{"devices":[{"id":"d2","name":"New","os":"linux","enabled":false,"connected":false}]}""").single().selected)
  }

  // server/modules/host-control/host-control.routes.ts
  @Test fun `host discovery needs availability, the master switch and the capability`() {
    fun status(available: Boolean, enabled: Boolean, discovery: Boolean) =
      JSONObject("""{"available":$available,"enabled":$enabled,"capabilities":{"discovery":$discovery},"targets":[]}""")
    assertTrue(hostDiscoveryEnabled(status(true, true, true)))
    assertFalse(hostDiscoveryEnabled(status(false, true, true)))
    assertFalse(hostDiscoveryEnabled(status(true, false, true)))
    assertFalse(hostDiscoveryEnabled(status(true, true, false)))
  }

  // server/modules/stats/stats.service.ts
  @Test fun `usage rows report total because their input and output stay zero`() {
    val stats = parseStatsOverview(
      """{"success":true,"data":{"generatedAt":"x","root":"/r","scanned":{"files":1,"bytes":1,"truncated":false},"totals":{"sessions":2,"turns":9,"input":10,"output":20,"cacheRead":300,"cacheWrite":4,"total":334,"cost":0.42},"models":[{"model":"m","provider":"p","sessions":2,"turns":9,"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":334,"cost":0.42}],"projects":[{"name":"app","path":"/w/app","sessions":2,"turns":9,"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":334,"cost":0.42,"lastActiveAt":null}],"daily":[],"firstActivityAt":null,"lastActivityAt":null}}"""
    )
    assertEquals(9, stats.totalMessages)
    assertEquals(10L, stats.totalInputTokens)
    assertEquals(334L, stats.totalTokens)
    assertEquals(0.42, stats.totalCostUsd, 0.0001)
    assertEquals(334L, stats.byModel.single().totalTokens)
    assertEquals(334L, stats.byProject.single().tokens)
  }

  // server/modules/acp/acp.routes.js, acp-registry.js
  @Test fun `acp sessions derive status from the snapshot`() {
    fun status(fields: String) =
      parseAcpSessions("""{"sessions":[{"id":"s","agentId":"a","agentName":"Agent","cwd":"/w","touched":1000,"permissions":[],$fields}]}""").single()
    assertEquals("running", status(""""busy":true,"archived":false,"remoteId":"r"""").status)
    assertEquals("idle", status(""""busy":false,"archived":false,"remoteId":"r"""").status)
    assertEquals("not started", status(""""busy":false,"archived":false,"remoteId":null""").status)
    val archived = status(""""busy":false,"archived":true,"remoteId":"r"""")
    assertTrue(archived.archived)
    assertEquals("Agent", archived.title)
    assertEquals("1970-01-01T00:00:01Z", archived.updatedAt)
  }

  @Test fun `acp installs name a registry version and distribution`() {
    val agent = parseAcpRegistry(
      """{"agents":[{"id":"codex","name":"Codex","version":"1.0.0","description":"d","choices":[{"kind":"npx","package":"codex@1.0.0","args":[]}],"binary":false}]}"""
    ).single()
    assertFalse(agent.installed)
    assertJson(
      """{"id":"codex","version":"1.0.0","kind":"npx","confirmed":true}""",
      acpInstallPayload(agent.id, agent.version, agent.choices.single().kind),
    )
    assertTrue(parseAcpAgents("""{"agents":[{"id":"codex","name":"Codex","version":"1.0.0","source":"registry"}],"root":"/w","registryEnabled":true,"enabled":true,"supported":true}""").single().installed)
  }

  @Test fun `acp bodies carry confirmation, permission option and optional cwd`() {
    assertJson("""{"enabled":true,"confirmed":true}""", acpSettingsPayload(true))
    assertJson("""{"enabled":false,"confirmed":false}""", acpSettingsPayload(false))
    assertJson("""{"agentId":"a"}""", acpSessionPayload("a", " "))
    assertJson("""{"agentId":"a","cwd":"/w"}""", acpSessionPayload("a", "/w"))
    val permission = parseAcpPermissions(JSONObject(
      """{"permissions":[{"id":"p1","request":{"toolCall":{"title":"Run ls"},"options":[{"optionId":"once","name":"Allow once","kind":"allow_once"}]}}]}"""
    )).single()
    assertEquals(GajaeAcpPermission("p1", "Run ls", listOf("once" to "Allow once")), permission)
    assertJson("""{"id":"p1","optionId":"once"}""", acpPermissionPayload("p1", "once"))
    assertTrue(acpPermissionPayload("p1", null).isNull("optionId"))
    assertTrue(acpPermissionPayload("p1", null).has("optionId"))
  }

  @Test fun `every error envelope yields its human text`() {
    assertEquals("Key name is required", settingsErrorMessage("""{"error":"Key name is required"}"""))
    assertEquals("transport must be stdio, http or sse.", settingsErrorMessage("""{"success":false,"error":{"message":"transport must be stdio, http or sse."}}"""))
    assertEquals("Host control is not enabled for this deployment.", settingsErrorMessage("""{"error":"HOST_CONTROL_DISABLED","detail":"Host control is not enabled for this deployment."}"""))
    assertEquals("<html>", settingsErrorMessage("<html>"))
  }

  @Test fun `an unexpected envelope fails instead of looking empty`() {
    assertThrows(JSONException::class.java) { parsePackages("""{"packages":[]}""") }
    assertThrows(JSONException::class.java) { parseMcpServers("""{"success":true,"data":{}}""") }
    assertThrows(JSONException::class.java) { parseStatsOverview("""{"success":true}""") }
  }
}
