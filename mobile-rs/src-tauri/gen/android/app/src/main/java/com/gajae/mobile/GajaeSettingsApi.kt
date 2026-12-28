package com.gajae.mobile

import java.io.IOException
import java.net.URLEncoder
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

private fun encS(value: String): String = URLEncoder.encode(value, "UTF-8")

// ---- API Keys & Credentials ----

fun GajaeApiClient.fetchApiKeys(onResult: (Result<List<GajaeApiKeyItem>>) -> Unit) {
  getTextAsync("gajae-api-keys", "/api/settings/api-keys") { res ->
    onResult(res.mapCatching { parseApiKeys(it) })
  }
}

fun GajaeApiClient.createApiKey(name: String, onResult: (Result<String>) -> Unit) {
  sendJsonAsync("gajae-create-apikey", "POST", "/api/settings/api-keys", JSONObject().put("name", name.trim())) { res ->
    onResult(res.mapCatching { raw ->
      val d = JSONObject(raw).let { it.optJSONObject("data") ?: it }
      d.optString("key").ifBlank { d.optString("token") }.ifBlank { raw }
    })
  }
}

fun GajaeApiClient.toggleApiKey(keyId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-toggle-apikey", "PATCH", "/api/settings/api-keys/${encS(keyId)}/toggle") { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.deleteApiKey(keyId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-del-apikey", "DELETE", "/api/settings/api-keys/${encS(keyId)}") { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.fetchCredentials(onResult: (Result<List<GajaeCredentialItem>>) -> Unit) {
  getTextAsync("gajae-creds", "/api/settings/credentials") { res ->
    onResult(res.mapCatching { parseCredentials(it) })
  }
}

fun GajaeApiClient.toggleCredential(id: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-toggle-cred", "PATCH", "/api/settings/credentials/${encS(id)}/toggle") { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.deleteCredential(id: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-del-cred", "DELETE", "/api/settings/credentials/${encS(id)}") { res ->
    onResult(res.map { })
  }
}

// ---- Git Config & GitHub ----

fun GajaeApiClient.fetchGitConfig(onResult: (Result<Pair<String, String>>) -> Unit) {
  getTextAsync("gajae-git-cfg", "/api/user/git-config") { res ->
    onResult(res.mapCatching { raw ->
      val obj = JSONObject(raw)
      obj.optString("gitName").ifBlank { obj.optString("name") } to
        obj.optString("gitEmail").ifBlank { obj.optString("email") }
    })
  }
}

fun GajaeApiClient.saveGitConfig(name: String, email: String, onResult: (Result<Unit>) -> Unit) {
  val payload = JSONObject().put("gitName", name.trim()).put("gitEmail", email.trim())
  sendJsonAsync("gajae-git-cfg-save", "POST", "/api/user/git-config", payload) { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.fetchGitHubTokenStatus(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-gh-tok", "/api/user/github-token") { res ->
    onResult(res.mapCatching { JSONObject(it) })
  }
}

fun GajaeApiClient.saveGitHubToken(token: String, name: String = "Android", onResult: (Result<Unit>) -> Unit) {
  val payload = JSONObject().put("token", token.trim()).put("name", name.trim())
  sendJsonAsync("gajae-gh-tok-save", "POST", "/api/user/github-token", payload) { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.deleteGitHubToken(onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-gh-tok-del", "DELETE", "/api/user/github-token") { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.fetchGitHubRepos(onResult: (Result<List<GajaeGitHubRepo>>) -> Unit) {
  getTextAsync("gajae-gh-repos", "/api/user/github-repositories") { res ->
    onResult(res.mapCatching { parseGitHubRepos(it) })
  }
}

// ---- Notifications ----

fun GajaeApiClient.fetchNotificationPrefs(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-notif-prefs", "/api/settings/notification-preferences") { res ->
    onResult(res.mapCatching { JSONObject(it) })
  }
}

fun GajaeApiClient.saveNotificationPrefs(prefs: JSONObject, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-notif-prefs-save", "PUT", "/api/settings/notification-preferences", prefs) { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.fetchNotificationEndpoints(onResult: (Result<List<GajaeNotificationEndpoint>>) -> Unit) {
  getTextAsync("gajae-notif-eps", "/api/notifications/endpoints") { res ->
    onResult(res.mapCatching { parseNotificationEndpoints(it) })
  }
}

fun GajaeApiClient.deleteNotificationEndpoint(channel: String, endpointId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync(
    "gajae-notif-ep-del",
    "DELETE",
    "/api/notifications/endpoints/${encS(channel)}/${encS(endpointId)}",
  ) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.fetchGjcNotifications(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-gjc-notifs", "/api/notifications/gjc") { res ->
    onResult(res.mapCatching { JSONObject(it) })
  }
}

fun GajaeApiClient.saveGjcNotifications(payload: JSONObject, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-gjc-notifs-save", "PUT", "/api/notifications/gjc", payload) { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.testTelegramNotification(onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-tg-test", "POST", "/api/notifications/gjc/telegram/test") { res ->
    onResult(res.map { })
  }
}

// ---- MCP Servers ----

fun GajaeApiClient.fetchMcpServers(onResult: (Result<List<GajaeMcpServer>>) -> Unit) {
  getTextAsync("gajae-mcp-list", "/api/mcp/servers") { res ->
    onResult(res.mapCatching { parseMcpServers(it) })
  }
}

fun GajaeApiClient.fetchMcpCatalog(onResult: (Result<List<GajaeMcpServer>>) -> Unit) {
  getTextAsync("gajae-mcp-cat", "/api/mcp/catalog") { res ->
    onResult(res.mapCatching { parseMcpServers(it) })
  }
}

fun GajaeApiClient.addMcpServer(payload: JSONObject, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-mcp-add", "POST", "/api/mcp/servers", payload) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.patchMcpServer(name: String, payload: JSONObject, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-mcp-patch", "PATCH", "/api/mcp/servers/${encS(name)}", payload) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.deleteMcpServer(name: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-mcp-del", "DELETE", "/api/mcp/servers/${encS(name)}") { res -> onResult(res.map { }) }
}

fun GajaeApiClient.verifyMcpServer(name: String, onResult: (Result<String>) -> Unit) {
  sendJsonAsync("gajae-mcp-verify", "POST", "/api/mcp/servers/${encS(name)}/verify", JSONObject(), onResult)
}

fun GajaeApiClient.pinMcpServer(name: String, pinned: Boolean, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-mcp-pin", "POST", "/api/mcp/servers/${encS(name)}/pin", JSONObject().put("pinned", pinned)) { res ->
    onResult(res.map { })
  }
}

// ---- Skills ----

fun GajaeApiClient.fetchSkills(onResult: (Result<List<GajaeSkillItem>>) -> Unit) {
  getTextAsync("gajae-skills", "/api/skills") { res ->
    onResult(res.mapCatching { parseSkills(it) })
  }
}

fun GajaeApiClient.searchSkillRegistry(query: String, onResult: (Result<List<GajaeSkillItem>>) -> Unit) {
  getTextAsync("gajae-skills-reg", "/api/skills/registry/search?q=${encS(query)}") { res ->
    onResult(res.mapCatching { parseSkills(it) })
  }
}

fun GajaeApiClient.installRegistrySkill(name: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-skills-install", "POST", "/api/skills/registry/install", JSONObject().put("name", name)) { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.toggleSkill(name: String, enabled: Boolean, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-skills-toggle", "PATCH", "/api/skills/${encS(name)}", JSONObject().put("enabled", enabled)) { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.deleteSkill(name: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-skills-del", "DELETE", "/api/skills/${encS(name)}") { res -> onResult(res.map { }) }
}

// ---- Packages ----

fun GajaeApiClient.fetchPackages(onResult: (Result<List<GajaePackageItem>>) -> Unit) {
  getTextAsync("gajae-pkgs", "/api/packages") { res ->
    onResult(res.mapCatching { parsePackages(it) })
  }
}

fun GajaeApiClient.fetchSuggestedPackages(onResult: (Result<List<GajaePackageItem>>) -> Unit) {
  getTextAsync("gajae-pkgs-suggest", "/api/packages/suggest") { res ->
    onResult(res.mapCatching { parsePackages(it) })
  }
}

fun GajaeApiClient.installPackage(manager: String, name: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync(
    "gajae-pkgs-install",
    "POST",
    "/api/packages",
    JSONObject().put("manager", manager).put("name", name.trim()),
  ) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.upgradePackage(manager: String, name: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-pkgs-upg", "POST", "/api/packages/${encS(manager)}/${encS(name)}/upgrade") { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.deletePackage(manager: String, name: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-pkgs-del", "DELETE", "/api/packages/${encS(manager)}/${encS(name)}") { res ->
    onResult(res.map { })
  }
}

// ---- Memory & MemPalace ----

fun GajaeApiClient.fetchMemory(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-memory", "/api/memory") { res ->
    onResult(res.mapCatching { JSONObject(it) })
  }
}

fun GajaeApiClient.saveMemory(payload: JSONObject, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-memory-save", "PUT", "/api/memory", payload) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.memPalaceAction(action: String, onResult: (Result<String>) -> Unit) {
  sendJsonAsync("gajae-mempalace-$action", "POST", "/api/memory/mempalace/$action", JSONObject(), onResult)
}

// ---- Automation & Remote Computers ----

fun GajaeApiClient.fetchAutomationStatus(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-auto-status", "/api/automation/status") { res -> onResult(res.mapCatching { JSONObject(it) }) }
}

fun GajaeApiClient.fetchBrowserBackend(onResult: (Result<String>) -> Unit) {
  getTextAsync("gajae-browser-be", "/api/automation/browser-backend") { res ->
    onResult(res.mapCatching { raw ->
      val d = JSONObject(raw).let { it.optJSONObject("data") ?: it }
      d.optString("backend", "builtin")
    })
  }
}

fun GajaeApiClient.setBrowserBackend(backend: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync(
    "gajae-browser-be-set",
    "PUT",
    "/api/automation/browser-backend",
    JSONObject().put("backend", backend),
  ) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.fetchEgoReadiness(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-ego-ready", "/api/automation/ego-readiness") { res -> onResult(res.mapCatching { JSONObject(it) }) }
}

fun GajaeApiClient.testEgoReadiness(onResult: (Result<JSONObject>) -> Unit) {
  sendJsonAsync("gajae-ego-test", "POST", "/api/automation/ego-readiness/test") { res ->
    onResult(res.mapCatching { JSONObject(it) })
  }
}

fun GajaeApiClient.fetchEgoActivity(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-ego-act", "/api/automation/ego-activity") { res -> onResult(res.mapCatching { JSONObject(it) }) }
}

fun GajaeApiClient.fetchRemoteComputers(onResult: (Result<List<GajaeRemoteComputer>>) -> Unit) {
  getTextAsync("gajae-remote-comp", "/api/automation/remote-computers") { res ->
    onResult(res.mapCatching { parseRemoteComputers(it) })
  }
}

fun GajaeApiClient.createRemotePairing(onResult: (Result<JSONObject>) -> Unit) {
  sendJsonAsync("gajae-remote-pair", "POST", "/api/automation/remote-computers/pairings") { res ->
    onResult(res.mapCatching { JSONObject(it) })
  }
}

fun GajaeApiClient.selectRemoteComputer(deviceId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync(
    "gajae-remote-sel",
    "PUT",
    "/api/automation/remote-computers/selected",
    JSONObject().put("deviceId", deviceId),
  ) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.deleteRemoteComputer(deviceId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-remote-del", "DELETE", "/api/automation/remote-computers/${encS(deviceId)}") { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.fetchAutomationGrants(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-auto-grants", "/api/automation/grants") { res -> onResult(res.mapCatching { JSONObject(it) }) }
}

// ---- Host Control ----

fun GajaeApiClient.fetchHostStatus(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-host-status", "/api/host/status") { res -> onResult(res.mapCatching { JSONObject(it) }) }
}

fun GajaeApiClient.saveHostSettings(payload: JSONObject, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-host-save", "PUT", "/api/host/settings", payload) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.fetchHostDiscovery(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-host-disc", "/api/host/discovery") { res -> onResult(res.mapCatching { JSONObject(it) }) }
}

fun GajaeApiClient.testHostSsh(target: String, onResult: (Result<String>) -> Unit) {
  sendJsonAsync("gajae-host-ssh", "POST", "/api/host/ssh/test", JSONObject().put("target", target), onResult)
}

// ---- Voice ----

fun GajaeApiClient.fetchVoiceHealth(onResult: (Result<Boolean>) -> Unit) {
  getTextAsync("gajae-voice-health", "/api/voice/health") { res ->
    onResult(res.mapCatching { JSONObject(it).optBoolean("configured", false) })
  }
}

fun GajaeApiClient.synthesizeSpeech(text: String, onResult: (Result<ByteArray>) -> Unit) {
  thread(name = "gajae-tts") {
    val result = runCatching {
      val payload = JSONObject().put("text", text.take(4000)).toString()
      val req = requestBuilder("${server.origin}/api/voice/tts")
        .post(payload.toRequestBody("application/json".toMediaType()))
        .build()
      httpClient.newCall(req).execute().use { resp ->
        if (!resp.isSuccessful) throw IOException("TTS HTTP ${resp.code}")
        resp.body?.bytes() ?: ByteArray(0)
      }
    }
    mainHandler.post { onResult(result) }
  }
}

fun GajaeApiClient.transcribeAudio(audioBytes: ByteArray, fileName: String = "audio.wav", onResult: (Result<String>) -> Unit) {
  thread(name = "gajae-stt") {
    val result = runCatching {
      val body = MultipartBody.Builder()
        .setType(MultipartBody.FORM)
        .addFormDataPart("audio", fileName, audioBytes.toRequestBody("audio/wav".toMediaTypeOrNull()))
        .build()
      val req = requestBuilder("${server.origin}/api/voice/transcribe").post(body).build()
      httpClient.newCall(req).execute().use { resp ->
        val text = resp.body?.string().orEmpty()
        if (!resp.isSuccessful) throw IOException("STT HTTP ${resp.code}: ${extractErrorMessage(text)}")
        JSONObject(text).optString("text")
      }
    }
    mainHandler.post { onResult(result) }
  }
}

// ---- Stats ----

fun GajaeApiClient.fetchStatsOverview(refresh: Boolean = false, onResult: (Result<GajaeStatsOverview>) -> Unit) {
  val qs = if (refresh) "?refresh=1" else ""
  getTextAsync("gajae-stats", "/api/stats/overview$qs") { res ->
    onResult(res.mapCatching { parseStatsOverview(it) })
  }
}

fun GajaeApiClient.fetchSessionStats(sessionId: String, onResult: (Result<JSONObject?>) -> Unit) {
  getTextAsync("gajae-session-stats", "/api/stats/sessions/${encS(sessionId)}") { res ->
    onResult(res.mapCatching { raw ->
      val obj = JSONObject(raw)
      if (obj.isNull("data")) null else obj.optJSONObject("data")
    })
  }
}

// ---- ACP ----

fun GajaeApiClient.fetchAcpSettings(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-acp-settings", "/api/acp/settings") { res -> onResult(res.mapCatching { JSONObject(it) }) }
}

fun GajaeApiClient.saveAcpSettings(payload: JSONObject, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-acp-save", "PUT", "/api/acp/settings", payload) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.fetchAcpAgents(onResult: (Result<List<GajaeAcpAgent>>) -> Unit) {
  getTextAsync("gajae-acp-agents", "/api/acp/agents") { res ->
    onResult(res.mapCatching { parseAcpAgents(it) })
  }
}

fun GajaeApiClient.fetchAcpRegistry(onResult: (Result<List<GajaeAcpAgent>>) -> Unit) {
  getTextAsync("gajae-acp-reg", "/api/acp/registry") { res ->
    onResult(res.mapCatching { parseAcpAgents(it) })
  }
}

fun GajaeApiClient.installAcpAgent(id: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-acp-install", "POST", "/api/acp/registry/install", JSONObject().put("id", id)) { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.fetchAcpSessions(onResult: (Result<List<GajaeAcpSession>>) -> Unit) {
  getTextAsync("gajae-acp-sessions", "/api/acp/sessions") { res ->
    onResult(res.mapCatching { parseAcpSessions(it) })
  }
}

fun GajaeApiClient.createAcpSession(agentId: String, cwd: String, onResult: (Result<GajaeAcpSession>) -> Unit) {
  sendJsonAsync(
    "gajae-acp-create",
    "POST",
    "/api/acp/sessions",
    JSONObject().put("agentId", agentId).put("cwd", cwd),
  ) { res ->
    onResult(res.mapCatching { raw -> parseAcpSessions("{\"sessions\":[$raw]}").first() })
  }
}

fun GajaeApiClient.fetchAcpSessionDetail(id: String, onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-acp-detail", "/api/acp/sessions/${encS(id)}") { res -> onResult(res.mapCatching { JSONObject(it) }) }
}

fun GajaeApiClient.sendAcpPrompt(id: String, text: String, onResult: (Result<String>) -> Unit) {
  sendJsonAsync("gajae-acp-prompt", "POST", "/api/acp/sessions/${encS(id)}/prompt", JSONObject().put("text", text), onResult)
}

fun GajaeApiClient.cancelAcpSession(id: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-acp-cancel", "POST", "/api/acp/sessions/${encS(id)}/cancel") { res -> onResult(res.map { }) }
}

fun GajaeApiClient.archiveAcpSession(id: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-acp-archive", "POST", "/api/acp/sessions/${encS(id)}/archive") { res -> onResult(res.map { }) }
}

fun GajaeApiClient.deleteAcpSession(id: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-acp-del", "DELETE", "/api/acp/sessions/${encS(id)}") { res -> onResult(res.map { }) }
}

fun GajaeApiClient.respondAcpPermission(id: String, requestId: String, allow: Boolean, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync(
    "gajae-acp-perm",
    "POST",
    "/api/acp/sessions/${encS(id)}/permission",
    JSONObject().put("requestId", requestId).put("allow", allow),
  ) { res -> onResult(res.map { }) }
}

// ---- Server Updates & Debug Bundle ----

fun GajaeApiClient.fetchServerUpdates(onResult: (Result<JSONObject>) -> Unit) {
  getTextAsync("gajae-srv-upd", "/api/updates") { res -> onResult(res.mapCatching { JSONObject(it) }) }
}

fun GajaeApiClient.checkServerUpdates(onResult: (Result<JSONObject>) -> Unit) {
  sendJsonAsync("gajae-srv-upd-chk", "POST", "/api/updates/check") { res -> onResult(res.mapCatching { JSONObject(it) }) }
}

fun GajaeApiClient.downloadDebugBundle(onResult: (Result<Pair<String, ByteArray>>) -> Unit) {
  downloadBytesAsync("gajae-debug-bundle", "/api/system/debug-bundle", method = "POST", onResult = onResult)
}

// ---- Pure JSON Parsers ----

internal fun parseApiKeys(raw: String): List<GajaeApiKeyItem> {
  val arr = extractArray(raw, "keys", "apiKeys", "items")
  return buildList {
    for (i in 0 until arr.length()) {
      val k = arr.optJSONObject(i) ?: continue
      val id = k.optString("id").ifBlank { continue }
      add(
        GajaeApiKeyItem(
          id = id,
          name = k.optString("name", "API key"),
          prefix = k.optString("prefix").ifBlank { k.optString("masked") },
          enabled = k.optBoolean("enabled", k.optBoolean("is_active", true)),
          createdAt = k.optString("created_at").ifBlank { k.optString("createdAt") }.ifBlank { null },
        )
      )
    }
  }
}

internal fun parseCredentials(raw: String): List<GajaeCredentialItem> {
  val arr = extractArray(raw, "credentials", "items")
  return buildList {
    for (i in 0 until arr.length()) {
      val c = arr.optJSONObject(i) ?: continue
      val id = c.optString("id").ifBlank { continue }
      add(
        GajaeCredentialItem(
          id = id,
          name = c.optString("name", "Credential"),
          type = c.optString("type"),
          enabled = c.optBoolean("enabled", c.optBoolean("is_active", true)),
          provider = c.optString("provider"),
        )
      )
    }
  }
}

internal fun parseGitHubRepos(raw: String): List<GajaeGitHubRepo> {
  val arr = extractArray(raw, "repositories", "repos", "items")
  return buildList {
    for (i in 0 until arr.length()) {
      val r = arr.optJSONObject(i) ?: continue
      val fullName = r.optString("full_name").ifBlank { r.optString("fullName") }.ifBlank { r.optString("name") }
      if (fullName.isBlank()) continue
      add(
        GajaeGitHubRepo(
          name = r.optString("name").ifBlank { fullName.substringAfterLast('/') },
          fullName = fullName,
          cloneUrl = r.optString("clone_url").ifBlank { r.optString("cloneUrl") }.ifBlank { "https://github.com/$fullName.git" },
          isPrivate = r.optBoolean("private", r.optBoolean("isPrivate", false)),
          description = r.optString("description"),
        )
      )
    }
  }
}

internal fun parseNotificationEndpoints(raw: String): List<GajaeNotificationEndpoint> {
  val arr = extractArray(raw, "endpoints", "items")
  return buildList {
    for (i in 0 until arr.length()) {
      val e = arr.optJSONObject(i) ?: continue
      val id = e.optString("id").ifBlank { e.optString("endpointId") }.ifBlank { continue }
      add(
        GajaeNotificationEndpoint(
          id = id,
          channel = e.optString("channel", "webPush"),
          label = e.optString("label").ifBlank { e.optString("name") }.ifBlank { id },
          enabled = e.optBoolean("enabled", true),
          detail = e.optString("detail").ifBlank { e.optString("endpoint") },
        )
      )
    }
  }
}

internal fun parseMcpServers(raw: String): List<GajaeMcpServer> {
  val arr = extractArray(raw, "servers", "catalog", "items")
  return buildList {
    for (i in 0 until arr.length()) {
      val s = arr.optJSONObject(i) ?: continue
      val name = s.optString("name").ifBlank { s.optString("id") }.ifBlank { continue }
      add(
        GajaeMcpServer(
          name = name,
          command = s.optString("command"),
          url = s.optString("url"),
          transport = s.optString("transport").ifBlank { if (s.optString("url").isNotBlank()) "http" else "stdio" },
          enabled = s.optBoolean("enabled", true),
          scope = s.optString("scope", "user"),
          status = s.optString("status", "unknown"),
          pinned = s.optBoolean("pinned", false),
          toolCount = s.optInt("toolCount", 0),
          error = s.optString("error").ifBlank { null },
        )
      )
    }
  }
}

internal fun parseSkills(raw: String): List<GajaeSkillItem> {
  val arr = extractArray(raw, "skills", "results", "items")
  return buildList {
    for (i in 0 until arr.length()) {
      val s = arr.optJSONObject(i) ?: continue
      val name = s.optString("name").ifBlank { s.optString("id") }.ifBlank { continue }
      add(
        GajaeSkillItem(
          name = name,
          description = s.optString("description"),
          source = s.optString("source", "user"),
          enabled = s.optBoolean("enabled", true),
          path = s.optString("path").ifBlank { null },
        )
      )
    }
  }
}

internal fun parsePackages(raw: String): List<GajaePackageItem> {
  val arr = extractArray(raw, "packages", "suggestions", "items")
  return buildList {
    for (i in 0 until arr.length()) {
      val p = arr.optJSONObject(i) ?: continue
      val name = p.optString("name").ifBlank { continue }
      add(
        GajaePackageItem(
          manager = p.optString("manager", "npm"),
          name = name,
          version = p.optString("version"),
          latestVersion = p.optString("latestVersion").ifBlank { p.optString("latest") }.ifBlank { null },
          enabled = p.optBoolean("enabled", true),
          description = p.optString("description"),
        )
      )
    }
  }
}

internal fun parseRemoteComputers(raw: String): List<GajaeRemoteComputer> {
  val arr = extractArray(raw, "devices", "computers", "items")
  return buildList {
    for (i in 0 until arr.length()) {
      val c = arr.optJSONObject(i) ?: continue
      val id = c.optString("deviceId").ifBlank { c.optString("id") }.ifBlank { continue }
      add(
        GajaeRemoteComputer(
          deviceId = id,
          name = c.optString("name").ifBlank { c.optString("label") }.ifBlank { id },
          platform = c.optString("platform").ifBlank { c.optString("os") },
          online = c.optBoolean("online", c.optBoolean("connected", false)),
          selected = c.optBoolean("selected", false),
          shellEnabled = c.optBoolean("shellEnabled", c.optBoolean("shell", false)),
          lastSeen = c.optString("lastSeen").ifBlank { null },
        )
      )
    }
  }
}

internal fun parseStatsOverview(raw: String): GajaeStatsOverview {
  val obj = JSONObject(raw)
  val d = obj.optJSONObject("data") ?: obj
  val totals = d.optJSONObject("totals") ?: d
  val modelsArr = d.optJSONArray("byModel") ?: d.optJSONArray("models") ?: JSONArray()
  val byModel = buildList {
    for (i in 0 until modelsArr.length()) {
      val m = modelsArr.optJSONObject(i) ?: continue
      add(
        GajaeModelUsage(
          model = m.optString("model").ifBlank { m.optString("id") },
          inputTokens = m.optLong("inputTokens", 0L),
          outputTokens = m.optLong("outputTokens", 0L),
          costUsd = m.optDouble("costUsd", m.optDouble("cost", 0.0)),
          turns = m.optInt("turns", m.optInt("messages", 0)),
        )
      )
    }
  }
  val projectsArr = d.optJSONArray("byProject") ?: d.optJSONArray("projects") ?: JSONArray()
  val byProject = buildList {
    for (i in 0 until projectsArr.length()) {
      val p = projectsArr.optJSONObject(i) ?: continue
      add(
        GajaeProjectUsage(
          name = p.optString("name").ifBlank { p.optString("project") },
          tokens = p.optLong("totalTokens", p.optLong("tokens", 0L)),
          costUsd = p.optDouble("costUsd", p.optDouble("cost", 0.0)),
          sessions = p.optInt("sessions", 0),
        )
      )
    }
  }
  return GajaeStatsOverview(
    totalSessions = totals.optInt("sessions", totals.optInt("totalSessions", 0)),
    totalMessages = totals.optInt("messages", totals.optInt("totalMessages", 0)),
    totalInputTokens = totals.optLong("inputTokens", totals.optLong("totalInputTokens", 0L)),
    totalOutputTokens = totals.optLong("outputTokens", totals.optLong("totalOutputTokens", 0L)),
    totalCostUsd = totals.optDouble("costUsd", totals.optDouble("cost", 0.0)),
    rawJson = raw.take(4000),
    byModel = byModel,
    byProject = byProject,
  )
}

internal fun parseAcpAgents(raw: String): List<GajaeAcpAgent> {
  val arr = extractArray(raw, "agents", "registry", "items")
  return buildList {
    for (i in 0 until arr.length()) {
      val a = arr.optJSONObject(i) ?: continue
      val id = a.optString("id").ifBlank { a.optString("name") }.ifBlank { continue }
      add(
        GajaeAcpAgent(
          id = id,
          name = a.optString("name").ifBlank { id },
          description = a.optString("description"),
          installed = a.optBoolean("installed", true),
          source = a.optString("source"),
        )
      )
    }
  }
}

internal fun parseAcpSessions(raw: String): List<GajaeAcpSession> {
  val arr = extractArray(raw, "sessions", "items")
  return buildList {
    for (i in 0 until arr.length()) {
      val s = arr.optJSONObject(i) ?: continue
      val id = s.optString("id").ifBlank { s.optString("sessionId") }.ifBlank { continue }
      add(
        GajaeAcpSession(
          id = id,
          title = s.optString("title").ifBlank { s.optString("summary") }.ifBlank { "ACP session" },
          agentId = s.optString("agentId").ifBlank { s.optString("agent") },
          cwd = s.optString("cwd"),
          status = s.optString("status", "idle"),
          archived = s.optBoolean("archived", false),
          updatedAt = s.optString("updatedAt").ifBlank { null },
        )
      )
    }
  }
}

private fun extractArray(raw: String, vararg keys: String): JSONArray {
  val trimmed = raw.trim()
  if (trimmed.startsWith("[")) return JSONArray(trimmed)
  val obj = runCatching { JSONObject(trimmed) }.getOrNull() ?: return JSONArray()
  val d = obj.optJSONObject("data")
  for (k in keys) {
    d?.optJSONArray(k)?.let { return it }
    obj.optJSONArray(k)?.let { return it }
  }
  return JSONArray()
}
