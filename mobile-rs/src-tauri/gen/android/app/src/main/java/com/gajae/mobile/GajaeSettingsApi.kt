package com.gajae.mobile

import java.io.IOException
import java.net.URLEncoder
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

private const val DEFAULT_TIMEOUT_SECONDS = 45L

/** The server gives its voice backend 300 seconds. */
private const val VOICE_TIMEOUT_SECONDS = 310L

private val JSON_MEDIA = "application/json".toMediaType()

internal fun encodeSegment(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

// ---- Transport ----

/**
 * The settings routes answer errors as `{error: "text"}`, `{error: {message}}`
 * or, for host control, `{error: "CODE", detail: "text"}`.
 */
internal fun settingsErrorMessage(raw: String): String {
  if (raw.isBlank()) return "Request failed."
  val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return raw.take(180)
  return obj.text("detail")
    .ifBlank { obj.optJSONObject("error")?.text("message").orEmpty() }
    .ifBlank { obj.text("error") }
    .ifBlank { obj.text("message") }
    .ifBlank { raw.take(180) }
}

private fun GajaeApiClient.executeSettings(request: Request, timeoutSeconds: Long): ByteArray {
  val client = httpClient.newBuilder().readTimeout(timeoutSeconds, TimeUnit.SECONDS).build()
  return client.newCall(request).execute().use { resp ->
    ServerConnectionStore.storeCookies(server.origin, resp.headers("Set-Cookie"))
    val bytes = resp.body?.bytes() ?: ByteArray(0)
    if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${settingsErrorMessage(String(bytes))}")
    bytes
  }
}

private fun <T> GajaeApiClient.settingsCall(
  method: String,
  path: String,
  onResult: (Result<T>) -> Unit,
  payload: JSONObject? = null,
  timeoutSeconds: Long = DEFAULT_TIMEOUT_SECONDS,
  parse: (String) -> T,
) {
  thread(name = "gajae-settings") {
    val result = runCatching {
      val body = if (method == "GET" || (method == "DELETE" && payload == null)) null
      else (payload ?: JSONObject()).toString().toRequestBody(JSON_MEDIA)
      val request = requestBuilder("${server.origin}$path").method(method, body).build()
      parse(String(executeSettings(request, timeoutSeconds)))
    }
    mainHandler.post { onResult(result) }
  }
}

// ---- API Keys & Credentials ----

fun GajaeApiClient.fetchApiKeys(onResult: (Result<List<GajaeApiKeyItem>>) -> Unit) =
  settingsCall("GET", "/api/settings/api-keys", onResult) { parseApiKeys(it) }

fun GajaeApiClient.createApiKey(name: String, onResult: (Result<String>) -> Unit) =
  settingsCall("POST", "/api/settings/api-keys", onResult, JSONObject().put("keyName", name.trim())) { parseCreatedApiKey(it) }

fun GajaeApiClient.toggleApiKey(keyId: String, isActive: Boolean, onResult: (Result<Unit>) -> Unit) =
  settingsCall("PATCH", "/api/settings/api-keys/${encodeSegment(keyId)}/toggle", onResult, JSONObject().put("isActive", isActive)) { }

fun GajaeApiClient.deleteApiKey(keyId: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("DELETE", "/api/settings/api-keys/${encodeSegment(keyId)}", onResult) { }

fun GajaeApiClient.fetchCredentials(onResult: (Result<List<GajaeCredentialItem>>) -> Unit) =
  settingsCall("GET", "/api/settings/credentials", onResult) { parseCredentials(it) }

fun GajaeApiClient.toggleCredential(id: String, isActive: Boolean, onResult: (Result<Unit>) -> Unit) =
  settingsCall("PATCH", "/api/settings/credentials/${encodeSegment(id)}/toggle", onResult, JSONObject().put("isActive", isActive)) { }

fun GajaeApiClient.deleteCredential(id: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("DELETE", "/api/settings/credentials/${encodeSegment(id)}", onResult) { }

// ---- Git Config & GitHub ----

fun GajaeApiClient.fetchGitConfig(onResult: (Result<Pair<String, String>>) -> Unit) =
  settingsCall("GET", "/api/user/git-config", onResult) { parseGitConfig(it) }

fun GajaeApiClient.saveGitConfig(name: String, email: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/user/git-config", onResult, JSONObject().put("gitName", name.trim()).put("gitEmail", email.trim())) { }

/** Whether a GitHub token is saved; the token itself never comes back. */
fun GajaeApiClient.fetchGitHubTokenStatus(onResult: (Result<Boolean>) -> Unit) =
  settingsCall("GET", "/api/user/github-token", onResult) { JSONObject(it).getBoolean("connected") }

fun GajaeApiClient.saveGitHubToken(token: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/user/github-token", onResult, JSONObject().put("token", token.trim())) { }

fun GajaeApiClient.deleteGitHubToken(onResult: (Result<Unit>) -> Unit) =
  settingsCall("DELETE", "/api/user/github-token", onResult) { }

fun GajaeApiClient.fetchGitHubRepos(onResult: (Result<List<GajaeGitHubRepo>>) -> Unit) =
  settingsCall("GET", "/api/user/github-repositories", onResult, timeoutSeconds = PROCESS_TIMEOUT_SECONDS) { parseGitHubRepos(it) }

// ---- Notifications ----

fun GajaeApiClient.fetchNotificationPrefs(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("GET", "/api/settings/notification-preferences", onResult) { JSONObject(it).getJSONObject("preferences") }

/** Replaces the stored preferences: send the whole object that [fetchNotificationPrefs] returned. */
fun GajaeApiClient.saveNotificationPrefs(prefs: JSONObject, onResult: (Result<Unit>) -> Unit) =
  settingsCall("PUT", "/api/settings/notification-preferences", onResult, prefs) { }

/** [channel] is required by the server; stored rows use `webPush` and `desktop`. */
fun GajaeApiClient.fetchNotificationEndpoints(channel: String, onResult: (Result<List<GajaeNotificationEndpoint>>) -> Unit) =
  settingsCall("GET", "/api/notifications/endpoints?channel=${encodeSegment(channel)}", onResult) { parseNotificationEndpoints(it) }

fun GajaeApiClient.deleteNotificationEndpoint(channel: String, endpointId: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("DELETE", "/api/notifications/endpoints/${encodeSegment(channel)}/${encodeSegment(endpointId)}", onResult) { }

fun GajaeApiClient.fetchGjcNotifications(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("GET", "/api/notifications/gjc", onResult) { dataObject(it) }

fun GajaeApiClient.saveGjcNotifications(payload: JSONObject, onResult: (Result<Unit>) -> Unit) =
  settingsCall("PUT", "/api/notifications/gjc", onResult, payload) { }

fun GajaeApiClient.testTelegramNotification(onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/notifications/gjc/telegram/test", onResult) { }

// ---- MCP Servers (global scope, the server's default) ----

fun GajaeApiClient.fetchMcpServers(onResult: (Result<List<GajaeMcpServer>>) -> Unit) =
  settingsCall("GET", "/api/mcp/servers", onResult, timeoutSeconds = PROCESS_TIMEOUT_SECONDS) { parseMcpServers(it) }

fun GajaeApiClient.fetchMcpCatalog(onResult: (Result<List<GajaeMcpServer>>) -> Unit) =
  settingsCall("GET", "/api/mcp/catalog", onResult) { parseMcpCatalog(it) }

/** Build [payload] with [mcpServerPayload]; the server requires an explicit transport. */
fun GajaeApiClient.addMcpServer(payload: JSONObject, onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/mcp/servers", onResult, payload, PROCESS_TIMEOUT_SECONDS) { }

fun GajaeApiClient.patchMcpServer(name: String, payload: JSONObject, onResult: (Result<Unit>) -> Unit) =
  settingsCall("PATCH", "/api/mcp/servers/${encodeSegment(name)}", onResult, payload) { }

fun GajaeApiClient.deleteMcpServer(name: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("DELETE", "/api/mcp/servers/${encodeSegment(name)}", onResult) { }

/** The tool count. A failed handshake is an HTTP 200 with `ok: false`, reported here as a failure. */
fun GajaeApiClient.verifyMcpServer(name: String, onResult: (Result<Int>) -> Unit) =
  settingsCall("POST", "/api/mcp/servers/${encodeSegment(name)}/verify", onResult, timeoutSeconds = PROCESS_TIMEOUT_SECONDS) { parseMcpVerification(it) }

/** Pins the server's package to [version]; null unpins it. */
fun GajaeApiClient.pinMcpServer(name: String, version: String?, onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/mcp/servers/${encodeSegment(name)}/pin", onResult, JSONObject().put("version", version ?: JSONObject.NULL)) { }

// ---- Skills (global scope, the server's default) ----

fun GajaeApiClient.fetchSkills(onResult: (Result<List<GajaeSkillItem>>) -> Unit) =
  settingsCall("GET", "/api/skills", onResult) { parseSkills(it) }

fun GajaeApiClient.searchSkillRegistry(query: String, onResult: (Result<List<GajaeSkillItem>>) -> Unit) =
  settingsCall("GET", "/api/skills/registry/search?q=${encodeSegment(query.trim())}", onResult) { parseRegistrySkills(it) }

/** [id] is the registry's `owner/repository/skill`, not the display name. */
fun GajaeApiClient.installRegistrySkill(id: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/skills/registry/install", onResult, JSONObject().put("id", id)) { }

fun GajaeApiClient.toggleSkill(name: String, enabled: Boolean, onResult: (Result<Unit>) -> Unit) =
  settingsCall("PATCH", "/api/skills/${encodeSegment(name)}", onResult, JSONObject().put("enabled", enabled)) { }

fun GajaeApiClient.deleteSkill(name: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("DELETE", "/api/skills/${encodeSegment(name)}", onResult) { }

// ---- Packages ----

fun GajaeApiClient.fetchPackages(onResult: (Result<List<GajaePackageItem>>) -> Unit) =
  settingsCall("GET", "/api/packages", onResult) { parsePackages(it) }

/** The server answers an empty list for queries shorter than two characters. */
fun GajaeApiClient.fetchSuggestedPackages(query: String, onResult: (Result<List<GajaePackageItem>>) -> Unit) =
  settingsCall("GET", "/api/packages/suggest?q=${encodeSegment(query.trim())}", onResult) { parsePackages(it) }

/** Queues the install; its outcome is reported by the row in [fetchPackages]. */
fun GajaeApiClient.installPackage(manager: String, spec: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/packages", onResult, JSONObject().put("manager", manager).put("spec", spec.trim())) { }

fun GajaeApiClient.upgradePackage(manager: String, name: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall(
    "POST",
    "/api/packages/${encodeSegment(manager)}/${encodeSegment(name)}/upgrade",
    onResult,
    timeoutSeconds = PROCESS_TIMEOUT_SECONDS,
  ) { }

fun GajaeApiClient.deletePackage(manager: String, name: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall(
    "DELETE",
    "/api/packages/${encodeSegment(manager)}/${encodeSegment(name)}",
    onResult,
    timeoutSeconds = PROCESS_TIMEOUT_SECONDS,
  ) { }

// ---- Memory & MemPalace ----

fun GajaeApiClient.fetchMemory(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("GET", "/api/memory", onResult) { dataObject(it) }

/** [payload] carries `provider`, `mempalace` or `hindsight`; the server refuses anything else. */
fun GajaeApiClient.saveMemory(payload: JSONObject, onResult: (Result<Unit>) -> Unit) =
  settingsCall("PUT", "/api/memory", onResult, payload, PROCESS_TIMEOUT_SECONDS) { }

/** Runs `check`, `init` or `import` against an absolute server path. */
fun GajaeApiClient.memPalaceAction(action: String, path: String, onResult: (Result<String>) -> Unit) =
  settingsCall("POST", "/api/memory/mempalace/$action", onResult, memPalacePayload(action, path), PROCESS_TIMEOUT_SECONDS) {
    parseMemPalaceResult(it)
  }

// ---- Automation & Remote Computers ----

fun GajaeApiClient.fetchAutomationStatus(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("GET", "/api/automation/status", onResult) { JSONObject(it) }

fun GajaeApiClient.fetchBrowserBackend(onResult: (Result<String>) -> Unit) =
  settingsCall("GET", "/api/automation/browser-backend", onResult) { JSONObject(it).getString("backend") }

fun GajaeApiClient.setBrowserBackend(backend: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("PUT", "/api/automation/browser-backend", onResult, JSONObject().put("backend", backend)) { }

fun GajaeApiClient.fetchEgoReadiness(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("GET", "/api/automation/ego-readiness", onResult) { JSONObject(it) }

/** A failed connection is an HTTP 200 with `ok: false` and a `message`. */
fun GajaeApiClient.testEgoReadiness(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("POST", "/api/automation/ego-readiness/test", onResult) { JSONObject(it) }

/** Without [sessionId] the server reports only the switches; `spaces` is always empty. */
fun GajaeApiClient.fetchEgoActivity(sessionId: String? = null, onResult: (Result<JSONObject>) -> Unit) =
  settingsCall(
    "GET",
    "/api/automation/ego-activity" + sessionId?.let { "?sessionId=${encodeSegment(it)}" }.orEmpty(),
    onResult,
  ) { JSONObject(it) }

fun GajaeApiClient.fetchRemoteComputers(onResult: (Result<List<GajaeRemoteComputer>>) -> Unit) =
  settingsCall("GET", "/api/automation/remote-computers", onResult) { parseRemoteComputers(it) }

fun GajaeApiClient.createRemotePairing(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("POST", "/api/automation/remote-computers/pairings", onResult) { JSONObject(it) }

fun GajaeApiClient.selectRemoteComputer(deviceId: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("PUT", "/api/automation/remote-computers/selected", onResult, JSONObject().put("deviceId", deviceId)) { }

fun GajaeApiClient.deleteRemoteComputer(deviceId: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("DELETE", "/api/automation/remote-computers/${encodeSegment(deviceId)}", onResult) { }

fun GajaeApiClient.fetchAutomationGrants(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("GET", "/api/automation/grants", onResult) { JSONObject(it) }

// ---- Host Control ----

fun GajaeApiClient.fetchHostStatus(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("GET", "/api/host/status", onResult) { JSONObject(it) }

fun GajaeApiClient.saveHostSettings(payload: JSONObject, onResult: (Result<Unit>) -> Unit) =
  settingsCall("PUT", "/api/host/settings", onResult, payload) { }

/** Refused unless [hostDiscoveryEnabled] holds for the current status. */
fun GajaeApiClient.fetchHostDiscovery(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("GET", "/api/host/discovery", onResult) { JSONObject(it) }

/** Probes the SSH identity saved in host settings; the server takes no target. */
fun GajaeApiClient.testHostSsh(onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/host/ssh/test", onResult) { }

// ---- Voice ----

fun GajaeApiClient.fetchVoiceHealth(onResult: (Result<Boolean>) -> Unit) =
  settingsCall("GET", "/api/voice/health", onResult) { JSONObject(it).getBoolean("configured") }

fun GajaeApiClient.synthesizeSpeech(text: String, onResult: (Result<ByteArray>) -> Unit) {
  thread(name = "gajae-tts") {
    val result = runCatching {
      val payload = JSONObject().put("text", text.take(4000)).toString()
      val request = requestBuilder("${server.origin}/api/voice/tts").post(payload.toRequestBody(JSON_MEDIA)).build()
      executeSettings(request, VOICE_TIMEOUT_SECONDS)
    }
    mainHandler.post { onResult(result) }
  }
}

fun GajaeApiClient.transcribeAudio(audioBytes: ByteArray, fileName: String = "audio.wav", onResult: (Result<String>) -> Unit) {
  thread(name = "gajae-stt") {
    val result = runCatching {
      val body = MultipartBody.Builder()
        .setType(MultipartBody.FORM)
        .addFormDataPart("audio", fileName, audioBytes.toRequestBody("audio/wav".toMediaType()))
        .build()
      val request = requestBuilder("${server.origin}/api/voice/transcribe").post(body).build()
      JSONObject(String(executeSettings(request, VOICE_TIMEOUT_SECONDS))).getString("text")
    }
    mainHandler.post { onResult(result) }
  }
}

// ---- Stats ----

fun GajaeApiClient.fetchStatsOverview(refresh: Boolean = false, onResult: (Result<GajaeStatsOverview>) -> Unit) =
  settingsCall("GET", "/api/stats/overview" + if (refresh) "?refresh=1" else "", onResult) { parseStatsOverview(it) }

/** `{tokens, turns, cost}`, or null when the session has no recorded usage. */
fun GajaeApiClient.fetchSessionStats(sessionId: String, onResult: (Result<JSONObject?>) -> Unit) =
  settingsCall("GET", "/api/stats/sessions/${encodeSegment(sessionId)}", onResult) { raw ->
    val obj = JSONObject(raw)
    if (obj.isNull("data")) null else obj.getJSONObject("data")
  }

// ---- ACP ----

fun GajaeApiClient.fetchAcpSettings(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("GET", "/api/acp/settings", onResult) { JSONObject(it) }

/** Returns the stored `{enabled, supported}`. */
fun GajaeApiClient.saveAcpSettings(enabled: Boolean, onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("PUT", "/api/acp/settings", onResult, acpSettingsPayload(enabled)) { JSONObject(it) }

fun GajaeApiClient.fetchAcpAgents(onResult: (Result<List<GajaeAcpAgent>>) -> Unit) =
  settingsCall("GET", "/api/acp/agents", onResult) { parseAcpAgents(it) }

/** HTTP 403 while ACP is switched off. */
fun GajaeApiClient.fetchAcpRegistry(onResult: (Result<List<GajaeAcpAgent>>) -> Unit) =
  settingsCall("GET", "/api/acp/registry", onResult) { parseAcpRegistry(it) }

/** Call only after the user agreed to trust the agent: the request says so. */
fun GajaeApiClient.installAcpAgent(id: String, version: String, kind: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/acp/registry/install", onResult, acpInstallPayload(id, version, kind), PROCESS_TIMEOUT_SECONDS) { }

fun GajaeApiClient.fetchAcpSessions(onResult: (Result<List<GajaeAcpSession>>) -> Unit) =
  settingsCall("GET", "/api/acp/sessions", onResult) { parseAcpSessions(it) }

/** A blank [cwd] starts in the server's ACP workspace root. */
fun GajaeApiClient.createAcpSession(agentId: String, cwd: String, onResult: (Result<GajaeAcpSession>) -> Unit) =
  settingsCall("POST", "/api/acp/sessions", onResult, acpSessionPayload(agentId, cwd), PROCESS_TIMEOUT_SECONDS) {
    parseAcpSession(JSONObject(it))
  }

fun GajaeApiClient.fetchAcpSessionDetail(id: String, onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("GET", "/api/acp/sessions/${encodeSegment(id)}", onResult) { JSONObject(it) }

/** Accepted, not answered: the reply arrives as events in [fetchAcpSessionDetail]. */
fun GajaeApiClient.sendAcpPrompt(id: String, text: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/acp/sessions/${encodeSegment(id)}/prompt", onResult, JSONObject().put("text", text)) { }

fun GajaeApiClient.cancelAcpSession(id: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/acp/sessions/${encodeSegment(id)}/cancel", onResult) { }

fun GajaeApiClient.archiveAcpSession(id: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/acp/sessions/${encodeSegment(id)}/archive", onResult) { }

fun GajaeApiClient.deleteAcpSession(id: String, onResult: (Result<Unit>) -> Unit) =
  settingsCall("DELETE", "/api/acp/sessions/${encodeSegment(id)}", onResult) { }

/** [optionId] is one of the request's own options; null dismisses the request. */
fun GajaeApiClient.respondAcpPermission(sessionId: String, permissionId: String, optionId: String?, onResult: (Result<Unit>) -> Unit) =
  settingsCall("POST", "/api/acp/sessions/${encodeSegment(sessionId)}/permission", onResult, acpPermissionPayload(permissionId, optionId)) { }

// ---- Server Updates & Debug Bundle ----

/** The cached update check: `{checkedAt, candidates, gjc, warnings}`. */
fun GajaeApiClient.fetchServerUpdates(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("GET", "/api/updates", onResult, timeoutSeconds = PROCESS_TIMEOUT_SECONDS) { dataObject(it).getJSONObject("check") }

/** Forces a check; same shape as [fetchServerUpdates]. */
fun GajaeApiClient.checkServerUpdates(onResult: (Result<JSONObject>) -> Unit) =
  settingsCall("POST", "/api/updates/check", onResult, timeoutSeconds = PROCESS_TIMEOUT_SECONDS) { dataObject(it) }

/** The bundle is text, meant for the clipboard. */
fun GajaeApiClient.fetchDebugBundle(onResult: (Result<String>) -> Unit) =
  settingsCall("POST", "/api/system/debug-bundle", onResult) { JSONObject(it).getString("bundle") }

// ---- Request bodies ----

private val COMMAND_TOKEN = Regex("""(?:[^\s"']+|"[^"]*"|'[^']*'|["'])+""")
private val QUOTED = Regex(""""([^"]*)"|'([^']*)'""")

/** Splits a command line itself: the server spawns `command` with `args` and no shell. */
internal fun mcpServerPayload(name: String, commandOrUrl: String): JSONObject {
  val target = commandOrUrl.trim()
  val payload = JSONObject().put("name", name.trim())
  if (target.startsWith("http://") || target.startsWith("https://")) return payload.put("transport", "http").put("url", target)
  val tokens = COMMAND_TOKEN.findAll(target)
    .map { token -> QUOTED.replace(token.value) { it.groupValues[1] + it.groupValues[2] } }
    .toList()
  return payload.put("transport", "stdio").put("command", tokens.firstOrNull().orEmpty()).put("args", JSONArray(tokens.drop(1)))
}

internal fun mcpServerPayload(entry: GajaeMcpServer): JSONObject =
  JSONObject().put("name", entry.name).put("transport", entry.transport).apply {
    if (entry.transport == "stdio") put("command", entry.command).put("args", JSONArray(entry.args)) else put("url", entry.url)
  }

internal fun memPalacePayload(action: String, path: String): JSONObject = when (action) {
  "check" -> JSONObject().put("paths", JSONArray(listOf(path.trim())))
  "init" -> JSONObject().put("projectPath", path.trim())
  "import" -> JSONObject().put("path", path.trim())
  else -> throw IllegalArgumentException("Unknown MemPalace action: $action")
}

internal fun acpSettingsPayload(enabled: Boolean): JSONObject = JSONObject().put("enabled", enabled).put("confirmed", enabled)

internal fun acpInstallPayload(id: String, version: String, kind: String): JSONObject =
  JSONObject().put("id", id).put("version", version).put("kind", kind).put("confirmed", true)

internal fun acpSessionPayload(agentId: String, cwd: String): JSONObject =
  JSONObject().put("agentId", agentId).apply { if (cwd.isNotBlank()) put("cwd", cwd.trim()) }

internal fun acpPermissionPayload(permissionId: String, optionId: String?): JSONObject =
  JSONObject().put("id", permissionId).put("optionId", optionId ?: JSONObject.NULL)

// ---- Pure JSON Parsers ----
// A missing container throws, so a changed response shows an error instead of an empty screen.

/** `optString` turns JSON null into the text "null". */
private fun JSONObject.text(key: String): String = if (isNull(key)) "" else optString(key)

/** SQLite booleans arrive as 0 or 1. */
private fun JSONObject.flag(key: String): Boolean = when (val value = opt(key)) {
  is Boolean -> value
  is Number -> value.toInt() != 0
  else -> false
}

private fun JSONObject.strings(key: String): List<String> =
  optJSONArray(key)?.let { arr -> List(arr.length()) { arr.optString(it) } }.orEmpty()

private fun <T> JSONArray.objects(parse: (JSONObject) -> T): List<T> = List(length()) { parse(getJSONObject(it)) }

private fun dataObject(raw: String): JSONObject = JSONObject(raw).getJSONObject("data")

private fun dataArray(raw: String): JSONArray = JSONObject(raw).getJSONArray("data")

private fun JSONObject.instant(key: String): String? = optLong(key, 0L).takeIf { it > 0L }?.let { Instant.ofEpochMilli(it).toString() }

internal fun parseApiKeys(raw: String): List<GajaeApiKeyItem> = JSONObject(raw).getJSONArray("apiKeys").objects { k ->
  GajaeApiKeyItem(
    id = k.get("id").toString(),
    name = k.text("key_name"),
    prefix = k.text("api_key"),
    enabled = k.flag("is_active"),
    createdAt = k.text("created_at").ifBlank { null },
  )
}

internal fun parseCreatedApiKey(raw: String): String = JSONObject(raw).getJSONObject("apiKey").getString("apiKey")

internal fun parseCredentials(raw: String): List<GajaeCredentialItem> = JSONObject(raw).getJSONArray("credentials").objects { c ->
  GajaeCredentialItem(
    id = c.get("id").toString(),
    name = c.text("credential_name"),
    type = c.text("credential_type"),
    enabled = c.flag("is_active"),
  )
}

internal fun parseGitConfig(raw: String): Pair<String, String> = JSONObject(raw).let { it.text("gitName") to it.text("gitEmail") }

internal fun parseGitHubRepos(raw: String): List<GajaeGitHubRepo> = dataArray(raw).objects { r ->
  GajaeGitHubRepo(
    name = r.text("name"),
    fullName = r.getString("fullName"),
    cloneUrl = r.getString("cloneUrl"),
    isPrivate = r.flag("private"),
    description = r.text("description"),
  )
}

internal fun parseNotificationEndpoints(raw: String): List<GajaeNotificationEndpoint> =
  JSONObject(raw).getJSONArray("endpoints").objects { e ->
    // `id` is the database row; the delete route is keyed by `endpointId`.
    val endpointId = e.getString("endpointId")
    GajaeNotificationEndpoint(
      id = endpointId,
      channel = e.getString("channel"),
      label = e.text("label").ifBlank { endpointId },
      enabled = e.flag("enabled"),
      detail = e.text("lastSeenAt"),
    )
  }

internal fun parseMcpServers(raw: String): List<GajaeMcpServer> = dataArray(raw).objects { s ->
  GajaeMcpServer(
    name = s.getString("name"),
    command = s.text("command"),
    args = s.strings("args"),
    url = s.text("url"),
    transport = s.getString("transport"),
    enabled = s.flag("enabled"),
    scope = s.getString("scope"),
    pinned = s.text("pin").isNotBlank(),
    pinnableVersion = if (s.flag("pinnable")) {
      s.optJSONObject("install")?.text("version").orEmpty().ifBlank { s.text("availableVersion") }.ifBlank { null }
    } else null,
  )
}

internal fun parseMcpCatalog(raw: String): List<GajaeMcpServer> = dataObject(raw).getJSONArray("entries").objects { e ->
  GajaeMcpServer(
    name = e.getString("name"),
    command = e.text("command"),
    args = e.strings("args"),
    url = e.text("url"),
    transport = e.getString("transport"),
    requiredEnv = e.optJSONArray("env")?.objects { it }.orEmpty().filter { it.flag("required") }.map { it.text("name") },
  )
}

internal fun parseMcpVerification(raw: String): Int {
  val result = dataObject(raw)
  if (!result.flag("ok")) throw IOException(result.text("error").ifBlank { "The server handshake failed." })
  return result.optInt("toolCount", 0)
}

internal fun parseSkills(raw: String): List<GajaeSkillItem> = dataObject(raw).getJSONArray("skills").objects { s ->
  GajaeSkillItem(
    name = s.getString("name"),
    description = s.text("description"),
    source = s.getString("scope"),
    enabled = s.flag("enabled"),
    path = s.text("path").ifBlank { null },
  )
}

internal fun parseRegistrySkills(raw: String): List<GajaeSkillItem> = dataObject(raw).getJSONArray("skills").objects { s ->
  GajaeSkillItem(name = s.getString("name"), source = s.getString("source"), registryId = s.getString("id"))
}

/** Installed rows and suggestions; a suggestion has no status or version. */
internal fun parsePackages(raw: String): List<GajaePackageItem> = dataArray(raw).objects { p ->
  GajaePackageItem(
    manager = p.getString("manager"),
    name = p.getString("name"),
    version = p.text("version"),
    description = p.text("description"),
    spec = p.getString("spec"),
    status = when {
      p.flag("waiting") -> "waiting"
      p.flag("installing") -> "installing"
      else -> p.text("status")
    },
    error = p.text("error").ifBlank { null },
  )
}

internal fun parseMemPalaceResult(raw: String): String {
  val data = dataObject(raw)
  if (data.has("output")) return data.getString("output").ifBlank { "Done." }
  return data.getJSONArray("projects")
    .objects { "${it.getString("path")}: ${if (it.flag("initialized")) "initialized" else "not initialized"}" }
    .joinToString("\n")
    .ifBlank { "Enter an absolute server path." }
}

internal fun parseRemoteComputers(raw: String): List<GajaeRemoteComputer> {
  val obj = JSONObject(raw)
  val selected = obj.text("selectedDeviceId")
  return obj.getJSONArray("devices").objects { c ->
    val id = c.getString("id")
    GajaeRemoteComputer(
      deviceId = id,
      name = c.text("name").ifBlank { id },
      platform = c.text("os"),
      online = c.flag("connected"),
      selected = id == selected,
      shellEnabled = c.optJSONObject("readiness")?.strings("safeTools").orEmpty().contains("local_exec"),
      lastSeen = c.instant("lastSeenAt"),
      enabled = c.flag("enabled"),
    )
  }
}

internal fun hostDiscoveryEnabled(status: JSONObject): Boolean =
  status.flag("available") && status.flag("enabled") && status.optJSONObject("capabilities")?.flag("discovery") == true

internal fun parseStatsOverview(raw: String): GajaeStatsOverview {
  val data = dataObject(raw)
  val totals = data.getJSONObject("totals")
  return GajaeStatsOverview(
    totalSessions = totals.optInt("sessions", 0),
    totalMessages = totals.optInt("turns", 0),
    totalInputTokens = totals.optLong("input", 0L),
    totalOutputTokens = totals.optLong("output", 0L),
    totalCostUsd = totals.optDouble("cost", 0.0),
    rawJson = raw.take(4000),
    // The server fills only `total` for these rows; their `input` and `output` stay 0.
    byModel = data.getJSONArray("models").objects { m ->
      GajaeModelUsage(
        model = m.getString("model"),
        inputTokens = m.optLong("input", 0L),
        outputTokens = m.optLong("output", 0L),
        costUsd = m.optDouble("cost", 0.0),
        turns = m.optInt("turns", 0),
        totalTokens = m.optLong("total", 0L),
      )
    },
    byProject = data.getJSONArray("projects").objects { p ->
      GajaeProjectUsage(
        name = p.getString("name"),
        tokens = p.optLong("total", 0L),
        costUsd = p.optDouble("cost", 0.0),
        sessions = p.optInt("sessions", 0),
      )
    },
    totalTokens = totals.optLong("total", 0L),
  )
}

private fun parseAcpAgent(a: JSONObject, installed: Boolean): GajaeAcpAgent {
  val id = a.getString("id")
  return GajaeAcpAgent(
    id = id,
    name = a.text("name").ifBlank { id },
    description = a.text("description"),
    installed = installed,
    source = a.text("source"),
    version = a.text("version"),
    choices = a.optJSONArray("choices")?.objects { GajaeAcpChoice(it.getString("kind"), it.text("package")) }.orEmpty(),
  )
}

internal fun parseAcpAgents(raw: String): List<GajaeAcpAgent> =
  JSONObject(raw).getJSONArray("agents").objects { parseAcpAgent(it, installed = true) }

internal fun parseAcpRegistry(raw: String): List<GajaeAcpAgent> =
  JSONObject(raw).getJSONArray("agents").objects { parseAcpAgent(it, installed = false) }

internal fun parseAcpSession(s: JSONObject): GajaeAcpSession {
  val archived = s.flag("archived")
  return GajaeAcpSession(
    id = s.getString("id"),
    title = s.text("title").ifBlank { s.text("agentName") }.ifBlank { "ACP session" },
    agentId = s.getString("agentId"),
    cwd = s.getString("cwd"),
    status = when {
      archived -> "archived"
      s.flag("busy") -> "running"
      s.isNull("remoteId") -> "not started"
      else -> "idle"
    },
    archived = archived,
    updatedAt = s.instant("touched"),
  )
}

internal fun parseAcpSessions(raw: String): List<GajaeAcpSession> = JSONObject(raw).getJSONArray("sessions").objects(::parseAcpSession)

internal fun parseAcpPermissions(detail: JSONObject): List<GajaeAcpPermission> =
  detail.optJSONArray("permissions")?.objects { p ->
    val request = p.getJSONObject("request")
    GajaeAcpPermission(
      id = p.getString("id"),
      title = request.text("title").ifBlank { request.optJSONObject("toolCall")?.text("title").orEmpty() }.ifBlank { "Permission request" },
      options = request.optJSONArray("options")?.objects { o ->
        val optionId = o.getString("optionId")
        optionId to o.text("name").ifBlank { optionId }
      }.orEmpty(),
    )
  }.orEmpty()
