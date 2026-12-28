package com.gajae.mobile

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import java.io.IOException
import java.io.InputStream
import java.net.SocketTimeoutException
import java.net.URLEncoder
import java.time.Instant
import kotlin.concurrent.thread
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

private fun enc(value: String): String = URLEncoder.encode(value, "UTF-8")

// ---- Projects & Workspaces ----

fun GajaeApiClient.fetchArchivedProjects(onResult: (Result<List<GajaeProject>>) -> Unit) {
  getTextAsync("gajae-archived-projects", "/api/projects/archived?skipSynchronization=1") { res ->
    onResult(res.mapCatching { parseProjects(it) })
  }
}

fun GajaeApiClient.fetchProjectSessionsPage(
  projectId: String,
  limit: Int = 20,
  offset: Int = 0,
  onResult: (Result<Pair<List<GajaeSessionSummary>, Boolean>>) -> Unit,
) {
  getTextAsync("gajae-proj-sessions", "/api/projects/${enc(projectId)}/sessions?limit=$limit&offset=$offset") { res ->
    onResult(res.mapCatching { parseProjectSessionsPage(it) })
  }
}

internal fun parseProjectSessionsPage(raw: String): Pair<List<GajaeSessionSummary>, Boolean> {
  val project = parseProjects("[$raw]").single()
  return project.sessions to project.hasMoreSessions
}

fun GajaeApiClient.createProject(path: String, onResult: (Result<JSONObject>) -> Unit) {
  sendJsonAsync("gajae-create-proj", "POST", "/api/projects/create-project", JSONObject().put("path", path.trim())) { res ->
    onResult(res.mapCatching { JSONObject(it) })
  }
}

fun GajaeApiClient.startScratchWorkspace(onResult: (Result<JSONObject>) -> Unit) {
  sendJsonAsync("gajae-scratch", "POST", "/api/projects/scratch", JSONObject()) { res ->
    onResult(res.mapCatching { JSONObject(it) })
  }
}

fun GajaeApiClient.cloneProject(
  githubUrl: String,
  path: String,
  onProgress: (String) -> Unit,
  onResult: (Result<JSONObject>) -> Unit,
) {
  val payload = JSONObject().put("githubUrl", githubUrl.trim()).put("path", path.trim())
  sendJsonAsync("gajae-clone", "POST", "/api/projects/clone", payload) { res ->
    thread(name = "gajae-clone-sse") {
      runCatching {
        val cloneId = JSONObject(res.getOrThrow()).getJSONObject("data").getString("cloneId")
        if (cloneId.isBlank()) throw IOException("Missing clone ID")
        val req = requestBuilder("${server.origin}/api/projects/clone-progress?cloneId=${enc(cloneId)}").get().build()
        httpClient.newCall(req).execute().use { resp ->
          if (!resp.isSuccessful) throw IOException("Clone progress HTTP ${resp.code}")
          val stream = resp.body?.charStream() ?: throw IOException("Empty progress stream")
          stream.useLines { lines ->
            readCloneProgress(lines) { message -> mainHandler.post { onProgress(message) } }
          }
        }
      }.also { done -> mainHandler.post { onResult(done) } }
    }
  }
}

internal fun readCloneProgress(lines: Sequence<String>, onProgress: (String) -> Unit): JSONObject {
  for (line in lines) {
    if (!line.startsWith("data:")) continue
    val event = JSONObject(line.substringAfter(':').trim())
    when (event.getString("type")) {
      "progress" -> onProgress(event.getString("message"))
      "complete" -> return event.getJSONObject("project")
      "error" -> throw IOException(event.optString("message", "Clone failed"))
    }
  }
  throw IOException("Clone stream ended before completion")
}

/**
 * The rename route saves the name but sends no response when it succeeds, so a
 * timeout is settled by reading the name back.
 */
fun GajaeApiClient.renameProject(projectId: String, displayName: String, onResult: (Result<Unit>) -> Unit) =
  background("gajae-rename-proj", onResult) {
    val name = displayName.trim()
    val body = JSONObject().put("displayName", name).toString().toRequestBody("application/json".toMediaType())
    val request = requestBuilder("${server.origin}/api/projects/${enc(projectId)}/rename").put(body).build()
    try {
      executeText(request, readTimeoutSeconds = 3L)
      Unit
    } catch (timeout: SocketTimeoutException) {
      if (!projectHasName(getText("/api/projects?summary=1"), projectId, name)) {
        throw IOException("The server did not confirm the new name.", timeout)
      }
    }
  }

/** A blank name resets the project to its folder name. */
internal fun projectHasName(raw: String, projectId: String, name: String): Boolean {
  val projects = JSONObject(raw).getJSONObject("data").getJSONArray("projects")
  val project = (0 until projects.length()).map(projects::getJSONObject).firstOrNull { it.getString("projectId") == projectId }
    ?: return false
  return project.getString("displayName") == name.ifBlank { project.getString("path").substringAfterLast('/') }
}

fun GajaeApiClient.toggleProjectStar(projectId: String, onResult: (Result<Boolean>) -> Unit) {
  sendJsonAsync("gajae-star-proj", "POST", "/api/projects/${enc(projectId)}/toggle-star") { res ->
    onResult(res.mapCatching { JSONObject(it).optBoolean("isStarred", false) })
  }
}

fun GajaeApiClient.archiveProject(projectId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-archive-proj", "POST", "/api/projects/${enc(projectId)}/archive") { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.restoreProject(projectId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-restore-proj", "POST", "/api/projects/${enc(projectId)}/restore") { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.deleteProject(projectId: String, deleteFiles: Boolean = false, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-del-proj", "DELETE", "/api/projects/${enc(projectId)}?deleteFiles=$deleteFiles") { res ->
    onResult(res.map { })
  }
}

/** The folder the server listed, resolved, with its subfolders. */
data class GajaeFsListing(val path: String, val entries: List<GajaeFsEntry>)

fun GajaeApiClient.browseFilesystem(path: String? = null, onResult: (Result<GajaeFsListing>) -> Unit) {
  val qs = if (!path.isNullOrBlank()) "?path=${enc(path)}" else ""
  getTextAsync("gajae-browse-fs", "/api/browse-filesystem$qs") { res ->
    onResult(res.mapCatching(::parseFsListing))
  }
}

/** Suggestions are relative to the server's home directory. */
fun GajaeApiClient.fetchDirSuggestions(query: String, onResult: (Result<List<String>>) -> Unit) {
  getTextAsync("gajae-dir-suggest", "/api/providers/fs/dir-suggestions?prefix=${enc(query)}") { res ->
    onResult(res.mapCatching { raw ->
      val arr = JSONObject(raw).getJSONObject("data").getJSONArray("suggestions")
      List(arr.length()) { arr.getString(it) }
    })
  }
}

fun GajaeApiClient.createFolder(path: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-mkdir", "POST", "/api/create-folder", JSONObject().put("path", path.trim())) { res ->
    onResult(res.map { })
  }
}

/** The permission modes the server accepts, in the order the web picker shows them. */
internal val PERMISSION_MODES = listOf("ask", "auto_edits", "bypass")

fun GajaeApiClient.fetchAllProjectPermissions(onResult: (Result<List<GajaePermissionRule>>) -> Unit) {
  getTextAsync("gajae-all-perms", "/api/projects/permissions") { res ->
    onResult(res.mapCatching { parsePermissionRules(it) })
  }
}

fun GajaeApiClient.fetchProjectPermissions(projectId: String, onResult: (Result<GajaePermissionRule>) -> Unit) {
  getTextAsync("gajae-proj-perms", "/api/projects/${enc(projectId)}/permissions") { res ->
    onResult(res.mapCatching { parsePermissionRule(JSONObject(it).getJSONObject("data")) })
  }
}

fun GajaeApiClient.updateProjectPermissionMode(projectId: String, mode: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync(
    "gajae-set-perm",
    "PUT",
    "/api/projects/${enc(projectId)}/permissions",
    JSONObject().put("mode", mode),
  ) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.revokeProjectAlwaysAllow(projectId: String, toolName: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync(
    "gajae-revoke-perm",
    "DELETE",
    "/api/projects/${enc(projectId)}/permissions/allow/${enc(toolName)}",
  ) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.resetProjectPermissions(projectId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-reset-perm", "DELETE", "/api/projects/${enc(projectId)}/permissions") { res ->
    onResult(res.map { })
  }
}

// ---- Sessions (Full Parity) ----

internal fun messagePagePath(sessionId: String, limit: Int, offset: Int): String =
  "/api/providers/sessions/${enc(sessionId).replace("+", "%20")}/messages?limit=$limit&offset=$offset&includeImages=true"

fun GajaeApiClient.fetchMessagePage(
  sessionId: String,
  limit: Int = 80,
  offset: Int = 0,
  onResult: (Result<GajaeMessagePage>) -> Unit,
) {
  getTextAsync(
    "gajae-msg-page",
    messagePagePath(sessionId, limit, offset),
  ) { res ->
    onResult(res.mapCatching { parseMessagePage(sessionId, it) })
  }
}

fun GajaeApiClient.createQuickChatSession(onResult: (Result<GajaeSessionSummary>) -> Unit) {
  val body = JSONObject().put("provider", "gjc")
  sendJsonAsync("gajae-quick-chat", "POST", "/api/providers/quick-chat-sessions", body) { res ->
    onResult(res.mapCatching { parseQuickChatSession(it) })
  }
}

internal fun parseQuickChatSession(raw: String): GajaeSessionSummary {
  val data = JSONObject(raw).getJSONObject("data")
  val project = data.getJSONObject("project")
  val projectId = (project.opt("projectId") as? String).orEmpty()
  val sessionId = (data.opt("sessionId") as? String).orEmpty()
  if (projectId.isBlank() || sessionId.isBlank()) throw IOException("Missing Quick Chat session or project ID")
  return GajaeSessionSummary(
    id = sessionId,
    title = "Quick chat",
    projectId = projectId,
    projectName = project.optString("displayName").ifBlank { projectId },
    provider = data.getString("provider"),
    updatedAt = null,
  )
}

fun GajaeApiClient.createWorktreeSession(projectPath: String, provider: String = "gjc", onResult: (Result<String>) -> Unit) {
  sendJsonAsync(
    "gajae-wt-session",
    "POST",
    "/api/providers/worktree-sessions",
    JSONObject().put("projectPath", projectPath).put("provider", provider),
  ) { res -> onResult(res.mapCatching { extractSessionId(it) }) }
}

fun GajaeApiClient.forkSession(sessionId: String, onResult: (Result<String>) -> Unit) {
  sendJsonAsync("gajae-fork", "POST", "/api/providers/sessions/${enc(sessionId)}/fork") { res ->
    onResult(res.mapCatching { extractSessionId(it) })
  }
}

fun GajaeApiClient.branchSessionFromEntry(sessionId: String, entryId: String, onResult: (Result<String>) -> Unit) {
  sendJsonAsync(
    "gajae-branch",
    "POST",
    "/api/providers/sessions/${enc(sessionId)}/branch",
    JSONObject().put("entryId", entryId),
  ) { res -> onResult(res.mapCatching { extractSessionId(it) }) }
}

/** The answer arrives as an event stream; cancelling the call stops the run on the server. */
fun GajaeApiClient.askBtw(
  sessionId: String,
  question: String,
  exchanges: List<GajaeBtwExchange>,
  onResult: (Result<String>) -> Unit,
): Call {
  val arr = JSONArray()
  exchanges.forEach { ex ->
    arr.put(JSONObject().put("question", ex.question).put("answer", ex.answer))
  }
  val body = JSONObject().put("question", question).put("exchanges", arr).toString().toRequestBody("application/json".toMediaType())
  val call = clientFor(PROCESS_TIMEOUT_SECONDS).newCall(
    requestBuilder("${server.origin}/api/providers/sessions/${enc(sessionId)}/btw").post(body).build()
  )
  background("gajae-btw", onResult) {
    call.execute().use { resp ->
      if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${extractErrorMessage(resp.body?.string().orEmpty())}")
      val stream = resp.body?.charStream() ?: throw IOException("Empty side-chat stream")
      stream.useLines(::readBtwAnswer)
    }
  }
  return call
}

internal fun readBtwAnswer(lines: Sequence<String>): String {
  for (line in lines) {
    if (!line.startsWith("data:")) continue
    val event = JSONObject(line.substringAfter(':').trim())
    when (event.getString("type")) {
      "done" -> return event.getString("text")
      "error" -> throw IOException(event.getString("message"))
    }
  }
  throw IOException("Side chat ended before an answer")
}

fun GajaeApiClient.moveSession(sessionId: String, destinationPath: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync(
    "gajae-move-session",
    "POST",
    "/api/providers/sessions/${enc(sessionId)}/move",
    JSONObject().put("path", destinationPath.trim()),
  ) { res -> onResult(res.map { }) }
}

fun GajaeApiClient.restoreSession(sessionId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-restore-session", "POST", "${sessionPath(sessionId)}/restore") { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.archiveIdleSessions(olderThanDays: Int, onResult: (Result<Int>) -> Unit) {
  if (olderThanDays < 1) {
    onResult(Result.failure(IllegalArgumentException("Enter a positive number of days")))
    return
  }
  val body = JSONObject().put("olderThanDays", olderThanDays)
  sendJsonAsync("gajae-archive-idle", "POST", "/api/providers/sessions/archive-idle", body) { res ->
    onResult(res.mapCatching { raw ->
      val d = JSONObject(raw).let { it.optJSONObject("data") ?: it }
      d.optInt("archived", d.optInt("count", 0))
    })
  }
}

fun GajaeApiClient.toggleSessionStar(sessionId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-star-session", "POST", "${sessionPath(sessionId)}/toggle-star") { res -> onResult(res.map { }) }
}

fun GajaeApiClient.regenerateSessionTitle(sessionId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync(
    "gajae-regen-title", "POST", "${sessionPath(sessionId)}/regenerate-title", readTimeoutSeconds = PROCESS_TIMEOUT_SECONDS,
  ) { res -> onResult(res.map { }) }
}

/** The transcript as Markdown, not JSON. */
fun GajaeApiClient.exportSession(sessionId: String, onResult: (Result<String>) -> Unit) {
  getTextAsync("gajae-export", "${sessionPath(sessionId)}/export", onResult)
}

fun GajaeApiClient.fetchToolResultFull(
  sessionId: String,
  toolId: String,
  onResult: (Result<String>) -> Unit,
) {
  getTextAsync(
    "gajae-tool-result",
    "/api/providers/sessions/${enc(sessionId)}/tool-result?toolId=${enc(toolId)}",
  ) { res ->
    onResult(res.mapCatching { parseFullToolResult(it) })
  }
}

internal fun parseFullToolResult(raw: String): String =
  JSONObject(raw).getJSONObject("data").getJSONObject("toolResult").getString("content")

/** The server estimates tokens only; the limit comes from the model the session runs on. */
fun GajaeApiClient.fetchContextPreview(
  sessionId: String,
  provider: String = "gjc",
  onResult: (Result<GajaeContextPreview>) -> Unit,
) = background("gajae-ctx-preview", onResult) {
  val tokens = parseContextTokens(getText("/api/providers/$provider/sessions/${enc(sessionId)}/context-preview"))
  val window = tokens?.let {
    val selection = parseActiveModel(getText(activeModelPath(sessionId, provider))) ?: "default"
    val models = modelOptions.ifEmpty { parseModels(getText("/api/providers/$provider/models")).also { modelOptions = it } }
    contextWindowFor(models, selection)
  }
  contextPreview(tokens, window)
}

fun GajaeApiClient.fetchArchivedSessions(onResult: (Result<List<GajaeSessionSummary>>) -> Unit) {
  getTextAsync("gajae-archived-sessions", "/api/providers/sessions/archived") { res ->
    onResult(res.mapCatching { parseArchivedSessions(it) })
  }
}

fun GajaeApiClient.searchSessionsFullText(
  query: String,
  onHit: (GajaeSearchHit) -> Unit,
  onDone: (Result<Unit>) -> Unit,
) {
  thread(name = "gajae-search-sse") {
    val result = runCatching {
      val req = requestBuilder("${server.origin}/api/providers/search/sessions?q=${enc(query.trim())}")
        .get()
        .build()
      httpClient.newCall(req).execute().use { resp ->
        if (!resp.isSuccessful) throw IOException("Search HTTP ${resp.code}")
        val stream = resp.body?.charStream() ?: throw IOException("Empty search stream")
        stream.useLines { lines ->
          readSearchResults(lines) { hit -> mainHandler.post { onHit(hit) } }
        }
      }
    }
    mainHandler.post { onDone(result) }
  }
}

internal fun readSearchResults(lines: Sequence<String>, onHit: (GajaeSearchHit) -> Unit) {
  var event = ""
  for (line in lines) {
    when {
      line.isBlank() -> event = ""
      line.startsWith("event:") -> event = line.substringAfter(':').trim()
      line.startsWith("data:") -> {
        val data = line.substringAfter(':').trim()
        when (event) {
          "done" -> return
          "error" -> throw IOException(JSONObject(data).optString("error", "Search failed"))
          "result" -> parseSearchHits(data).forEach(onHit)
        }
      }
    }
  }
  throw IOException("Search stream ended before completion")
}

fun GajaeApiClient.reloadModels(provider: String = "gjc", onResult: (Result<List<GajaeModelOption>>) -> Unit) {
  sendJsonAsync(
    "gajae-reload-models", "POST", "/api/providers/$provider/models/reload", readTimeoutSeconds = PROCESS_TIMEOUT_SECONDS,
  ) { res -> onResult(res.mapCatching(::parseModels).onSuccess { modelOptions = it }) }
}

fun GajaeApiClient.fetchProviderQuota(refresh: Boolean = false, onResult: (Result<List<GajaeProviderQuota>>) -> Unit) {
  val qs = if (refresh) "?refresh=true" else ""
  getTextAsync("gajae-quota", "/api/providers/quota$qs") { res ->
    onResult(res.mapCatching { parseProviderQuotas(it) })
  }
}

// ---- Session Tabs Sync ----

fun GajaeApiClient.fetchSessionTabs(onResult: (Result<GajaeSessionTabsState>) -> Unit) {
  getTextAsync("gajae-tabs-get", "/api/user/session-tabs") { res ->
    onResult(res.mapCatching { parseSessionTabs(it) })
  }
}

fun GajaeApiClient.saveSessionTabs(state: GajaeSessionTabsState, onResult: (Result<GajaeSessionTabsState>) -> Unit) {
  val tabsArr = JSONArray()
  state.tabs.forEach { t ->
    tabsArr.put(JSONObject().put("id", t.id).put("title", t.title).put("project", t.project).put("pinned", t.pinned))
  }
  val closedArr = JSONArray()
  state.closed.forEach { closedArr.put(it) }
  val payload = JSONObject()
    .put("revision", state.revision)
    .put("state", JSONObject().put("tabs", tabsArr).put("closed", closedArr))
  thread(name = "gajae-tabs-put") {
    val result = runCatching {
      val req = requestBuilder("${server.origin}/api/user/session-tabs")
        .put(payload.toString().toRequestBody("application/json".toMediaType()))
        .build()
      httpClient.newCall(req).execute().use { resp ->
        val body = resp.body?.string().orEmpty()
        if (resp.code == 409) {
          throw SessionTabsConflict(parseSessionTabs(body))
        }
        if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${extractErrorMessage(body)}")
        val rev = JSONObject(body).optInt("revision", state.revision + 1)
        state.copy(revision = rev)
      }
    }
    mainHandler.post { onResult(result) }
  }
}

// ---- Jobs (Full Parity) ----

fun GajaeApiClient.fetchJobDetail(jobId: String, onResult: (Result<GajaeJob>) -> Unit) {
  getTextAsync("gajae-job-detail", "/api/gjc/jobs/${enc(jobId)}") { res ->
    onResult(res.mapCatching { parseJob(JSONObject(it)) })
  }
}

/** Replays the whole log, which the server pages, and keeps its newest [keep] events. */
fun GajaeApiClient.fetchJobEvents(jobId: String, keep: Int = 300, onResult: (Result<List<GajaeJobEvent>>) -> Unit) =
  background("gajae-job-events", onResult) {
    var events = emptyList<GajaeJobEvent>()
    var cursor: Long? = 0L
    while (cursor != null) {
      val raw = getText("/api/gjc/jobs/${enc(jobId)}/events?cursor=$cursor")
      events = (events + parseJobEvents(raw)).takeLast(keep)
      cursor = JSONObject(raw).let { if (it.isNull("nextCursor")) null else it.getLong("nextCursor") }
    }
    events
  }

/** [sessionId] is the job's own session, and the job must be `ready`. */
fun GajaeApiClient.sendJobTurn(jobId: String, sessionId: String, message: String, onResult: (Result<Unit>) -> Unit) {
  val payload = JSONObject().put("appSessionId", sessionId).put("message", message.trim())
  sendJsonAsync("gajae-job-turn", "POST", "/api/gjc/jobs/${enc(jobId)}/turns", payload, PROCESS_TIMEOUT_SECONDS) { res ->
    onResult(res.map { })
  }
}

/** [sessionId] is the job's own session, and the job must be `interrupted`. */
fun GajaeApiClient.resumeJob(jobId: String, sessionId: String, message: String = "", onResult: (Result<Unit>) -> Unit) {
  val payload = JSONObject().put("appSessionId", sessionId).put("message", message.trim())
  sendJsonAsync("gajae-job-resume", "POST", "/api/gjc/jobs/${enc(jobId)}/resume", payload, PROCESS_TIMEOUT_SECONDS) { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.fetchJobGitDiff(jobId: String, onResult: (Result<String>) -> Unit) {
  getTextAsync("gajae-job-diff", "/api/gjc/jobs/${enc(jobId)}/git/diff") { res ->
    onResult(res.mapCatching(::parseJobDiff))
  }
}

internal fun parseJobDiff(raw: String): String = JSONObject(raw).getString("text").ifBlank { "No changes." }

fun GajaeApiClient.publishJobBranch(jobId: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync(
    "gajae-job-publish", "POST", "/api/gjc/jobs/${enc(jobId)}/git/publish", readTimeoutSeconds = PROCESS_TIMEOUT_SECONDS,
  ) { res -> onResult(res.map { }) }
}

/** Returns the pull request's address. */
fun GajaeApiClient.openJobPullRequest(jobId: String, onResult: (Result<String>) -> Unit) {
  sendJsonAsync(
    "gajae-job-pr", "POST", "/api/gjc/jobs/${enc(jobId)}/git/pr", readTimeoutSeconds = PROCESS_TIMEOUT_SECONDS,
  ) { res -> onResult(res.mapCatching { JSONObject(it).getString("url") }) }
}

// ---- Chat Schedules ----

fun GajaeApiClient.fetchSchedules(onResult: (Result<List<GajaeScheduleItem>>) -> Unit) =
  background("gajae-schedules", onResult) {
    val items = mutableListOf<GajaeScheduleItem>()
    var after: String? = ""
    while (after != null) {
      val raw = getText("/api/chat-schedules?after=${enc(after)}")
      items += parseSchedules(raw)
      after = JSONObject(raw).stringField("next")
    }
    items
  }

/** Returns the new schedule's id, which is all the server sends back. */
fun GajaeApiClient.createSchedule(
  sessionId: String,
  prompt: String,
  model: String = "",
  effort: String = "default",
  mode: String = "time",
  dueAtMillis: Long = System.currentTimeMillis() + 3_600_000L,
  onResult: (Result<String>) -> Unit,
) {
  sendJsonAsync(
    "gajae-schedule-create", "POST", "/api/chat-schedules", schedulePayload(sessionId, prompt, model, effort, mode, dueAtMillis),
  ) { res -> onResult(res.mapCatching { JSONObject(it).getString("id") }) }
}

internal fun schedulePayload(
  sessionId: String, prompt: String, model: String, effort: String, mode: String, dueAtMillis: Long,
): JSONObject = JSONObject()
  .put("sessionId", sessionId)
  .put("prompt", prompt.trim())
  // Presets are refused here; an empty model means the session's own.
  .put("model", if ('/' in model) model else "")
  .put("effort", effort.ifBlank { "default" })
  .put("mode", mode)
  .put("authorized", true)
  .apply { if (mode == "time") put("dueAt", dueAtMillis) }

/** [action] is `pause`, `resume`, `cancel`, or `delete`. */
fun GajaeApiClient.scheduleAction(id: String, action: String, onResult: (Result<Unit>) -> Unit) {
  if (action == "delete") {
    sendJsonAsync("gajae-schedule-delete", "DELETE", "/api/chat-schedules/${enc(id)}") { res ->
      onResult(res.map { })
    }
    return
  }
  sendJsonAsync("gajae-schedule-$action", "POST", "/api/chat-schedules/${enc(id)}/$action") { res ->
    onResult(res.map { })
  }
}

// ---- Generic File Upload & Shell Run ----

private const val UPLOAD_CHUNK_BYTES = 5 * 1024 * 1024

fun GajaeApiClient.uploadFiles(
  context: Context,
  uris: List<Uri>,
  onResult: (Result<List<GajaeImageRef>>) -> Unit,
) = background("gajae-upload-files", onResult) {
  val resolver = context.contentResolver
  uris.mapIndexed { idx, uri ->
    val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
      ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
      ?: "attachment-$idx"
    val open = { resolver.openInputStream(uri) ?: throw IOException("Unable to read $name") }
    uploadChunked(name, resolver.getType(uri) ?: "application/octet-stream", open)
  }
}

private fun GajaeApiClient.uploadChunked(name: String, mimeType: String, open: () -> InputStream): GajaeImageRef {
  val json = "application/json".toMediaType()
  fun post(path: String, body: RequestBody): JSONObject =
    JSONObject(executeText(requestBuilder("${server.origin}$path").post(body).build(), PROCESS_TIMEOUT_SECONDS))

  // The size is declared up front, and a provider's own size column can be missing or wrong.
  val buffer = ByteArray(UPLOAD_CHUNK_BYTES)
  val size = open().use { input -> generateSequence { input.read(buffer).takeIf { it >= 0 } }.sumOf { it.toLong() } }
  val init = JSONObject().put("name", name).put("mimeType", mimeType).put("size", size)
  val upload = "/api/assets/uploads/${enc(post("/api/assets/uploads/init", init.toString().toRequestBody(json)).getString("uploadId"))}"
  try {
    open().use { input ->
      var offset = 0L
      while (offset < size) {
        var filled = 0
        while (filled < buffer.size) {
          val read = input.read(buffer, filled, buffer.size - filled)
          if (read < 0) break
          filled += read
        }
        if (filled == 0) throw IOException("$name changed while it was being uploaded")
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
          .addFormDataPart("chunk", "chunk.bin", buffer.toRequestBody("application/octet-stream".toMediaType(), 0, filled))
          .build()
        post("$upload/chunk?offset=$offset", form)
        offset += filled
      }
    }
    val image = post("$upload/complete", "{}".toRequestBody(json)).getJSONObject("image")
    return parseImageRefs(JSONArray().put(image)).single()
  } catch (failure: Throwable) {
    runCatching { executeText(requestBuilder("${server.origin}$upload").delete().build()) }
    throw failure
  }
}

fun GajaeApiClient.runOneShotShell(cwd: String, command: String, onResult: (Result<String>) -> Unit) {
  val payload = JSONObject().put("cwd", cwd).put("command", command)
  sendJsonAsync("gajae-shell-run", "POST", "/api/shell/run", payload) { res ->
    onResult(res.mapCatching(::parseShellRun))
  }
}

/** Output carries stdout and stderr together; a killed command has no exit code. */
internal fun parseShellRun(raw: String): String {
  val data = JSONObject(raw).getJSONObject("data")
  val exit = if (data.isNull("exitCode")) null else data.getInt("exitCode")
  val notes = listOfNotNull(
    "(output truncated)".takeIf { data.optBoolean("truncated") },
    when {
      data.optBoolean("timedOut") -> "(timed out)"
      exit == null -> "(terminated)"
      exit != 0 -> "(exit $exit)"
      else -> null
    },
  )
  return (listOf(data.getString("output").trimEnd()) + notes).filter { it.isNotEmpty() }.joinToString("\n").ifEmpty { "(exit 0)" }
}

// ---- Pure JSON Parsers ----

internal fun parseMessagePage(sessionId: String, raw: String): GajaeMessagePage {
  val obj = JSONObject(raw)
  val data = obj.optJSONObject("data") ?: obj
  val messages = parseMessages(sessionId, raw)
  val hasMore = data.optBoolean("hasMore", obj.optBoolean("hasMore", false))
  val total = data.optInt("total", obj.optInt("total", messages.size))
  val offset = data.optInt("offset", obj.optInt("offset", 0))
  // The server counts wire rows, including those the renderer filters out.
  val count = data.getJSONArray("messages").length()
  return GajaeMessagePage(messages, hasMore && count > 0, total, offset, offset + count)
}

internal fun parseSessionTabs(raw: String): GajaeSessionTabsState {
  val obj = JSONObject(raw)
  val revision = obj.optInt("revision", 0)
  val state = obj.optJSONObject("state") ?: obj
  val tabsArr = state.optJSONArray("tabs") ?: JSONArray()
  val tabs = buildList {
    for (i in 0 until tabsArr.length()) {
      val t = tabsArr.optJSONObject(i) ?: continue
      val id = t.optString("id").ifBlank { continue }
      add(
        GajaeSessionTab(
          id = id,
          title = t.optString("title", "Session"),
          project = t.optString("project", ""),
          pinned = t.optBoolean("pinned", false),
        )
      )
    }
  }
  val closedArr = state.optJSONArray("closed") ?: JSONArray()
  val closed = buildList {
    for (i in 0 until closedArr.length()) closedArr.optString(i).takeIf { it.isNotBlank() }?.let(::add)
  }
  return GajaeSessionTabsState(revision = revision, tabs = tabs, closed = closed)
}

internal fun parseFsListing(raw: String): GajaeFsListing {
  val obj = JSONObject(raw)
  val arr = obj.getJSONArray("suggestions")
  return GajaeFsListing(obj.getString("path"), List(arr.length()) {
    val item = arr.getJSONObject(it)
    GajaeFsEntry(name = item.getString("name"), path = item.getString("path"), isDirectory = item.getString("type") == "directory")
  })
}

internal fun parseSearchHits(raw: String): List<GajaeSearchHit> {
  val project = JSONObject(raw).optJSONObject("projectResult") ?: return listOfNotNull(parseSearchHit(raw))
  val projectId = (project.opt("projectId") as? String).orEmpty()
  val name = project.optString("projectDisplayName").ifBlank { project.optString("projectName") }
  val sessions = project.optJSONArray("sessions") ?: project.getJSONArray("matches")
  return buildList {
    for (i in 0 until sessions.length()) {
      val session = sessions.getJSONObject(i)
      val matches = session.optJSONArray("matches")
      if (matches != null && matches.length() == 0) continue
      add(
        GajaeSearchHit(
          sessionId = session.getString("sessionId"),
          projectId = projectId,
          projectName = name,
          title = session.optString("sessionSummary").ifBlank { "Untitled session" },
          provider = session.optString("provider", "gjc"),
          snippet = matches?.getJSONObject(0)?.getString("snippet") ?: session.optString("snippet"),
          matchCount = matches?.length() ?: session.optInt("matchCount", 1),
        )
      )
    }
  }
}

internal fun parseSearchHit(raw: String): GajaeSearchHit? {
  return runCatching {
    val obj = JSONObject(raw)
    val sid = obj.optString("sessionId").ifBlank { obj.optString("id") }.ifBlank { return null }
    GajaeSearchHit(
      sessionId = sid,
      projectId = obj.optString("projectId"),
      projectName = obj.optString("projectName").ifBlank { obj.optString("project") },
      title = obj.optString("summary").ifBlank { obj.optString("title") }.ifBlank { "Untitled session" },
      provider = obj.optString("provider", "gjc"),
      snippet = obj.optString("snippet").ifBlank { obj.optString("match") },
      matchCount = obj.optInt("matchCount", 1),
    )
  }.getOrNull()
}

internal fun parseArchivedSessions(raw: String): List<GajaeSessionSummary> {
  val obj = JSONObject(raw)
  val d = obj.optJSONObject("data") ?: obj
  val arr = d.optJSONArray("sessions") ?: obj.optJSONArray("sessions") ?: JSONArray()
  return buildList {
    for (i in 0 until arr.length()) {
      val s = arr.optJSONObject(i) ?: continue
      val sid = s.optString("id").ifBlank { s.optString("sessionId") }.ifBlank { continue }
      val projectId = (s.opt("projectId") as? String).orEmpty()
      add(
        GajaeSessionSummary(
          id = sid,
          title = s.optString("sessionTitle").ifBlank { s.optString("summary") }.ifBlank { "Untitled session" },
          projectId = projectId,
          projectName = s.optString("projectDisplayName").ifBlank { s.optString("projectName") }.ifBlank { projectId },
          provider = s.optString("provider", "gjc"),
          updatedAt = (s.opt("lastActivity") as? String) ?: (s.opt("updatedAt") as? String),
          archived = true,
          isStarred = s.optBoolean("isStarred", false),
          messageCount = s.optInt("messageCount", 0),
        )
      )
    }
  }
}

/** Providers without a measurable window are left out: a ring at 0% would claim unused quota. */
internal fun parseProviderQuotas(raw: String): List<GajaeProviderQuota> {
  val arr = JSONObject(raw).getJSONObject("data").getJSONArray("providers")
  return (0 until arr.length()).map(arr::getJSONObject).mapNotNull { p ->
    val windows = p.getJSONArray("windows")
    val (window, used) = (0 until windows.length()).map(windows::getJSONObject)
      .firstNotNullOfOrNull { w -> quotaUsedPercent(w)?.let { w to it } } ?: return@mapNotNull null
    GajaeProviderQuota(
      provider = p.getString("provider"),
      label = p.getString("providerName"),
      usedPercent = used,
      resetAt = window.stringField("resetAt"),
      summary = window.optString("label"),
      status = p.getString("status"),
    )
  }
}

private fun quotaUsedPercent(window: JSONObject): Double? {
  val remaining = window.optDouble("remainingPercent")
  val limit = window.optDouble("limit")
  val percent = if (!remaining.isNaN()) 100.0 - remaining
  else if (limit > 0.0) window.optDouble("used") / limit * 100.0
  else return null
  return percent.takeIf { !it.isNaN() }?.coerceIn(0.0, 100.0)
}

internal fun parsePermissionRules(raw: String): List<GajaePermissionRule> {
  val arr = JSONObject(raw).getJSONObject("data").getJSONArray("projects")
  return List(arr.length()) { parsePermissionRule(arr.getJSONObject(it)) }
}

/** The policy names its project by path only. */
internal fun parsePermissionRule(rule: JSONObject): GajaePermissionRule {
  val allowed = rule.getJSONArray("allowAlways")
  return GajaePermissionRule(
    projectId = rule.getString("projectId"),
    projectName = rule.getString("projectPath").let { it.trimEnd('/').substringAfterLast('/').ifBlank { it } },
    mode = rule.getString("mode"),
    alwaysAllow = List(allowed.length()) { allowed.getString(it) },
  )
}

/** Null when the server has no estimate, for example before the first turn. */
internal fun parseContextTokens(raw: String): Long? {
  val obj = JSONObject(raw)
  return if (obj.isNull("data")) null else obj.getJSONObject("data").getLong("tokens")
}

private val effortSuffix = Regex(":(off|minimal|low|medium|high|xhigh|max)$")

/** A preset resolves to the model behind its default role, which may carry an effort suffix. */
internal fun contextWindowFor(models: List<GajaeModelOption>, selection: String): Long? {
  val selector = models.firstOrNull { it.value == selection }?.defaultSelector ?: selection
  return (models.firstOrNull { it.value == selector }
    ?: models.firstOrNull { it.value == selector.replace(effortSuffix, "") })?.contextWindow
}

internal fun contextPreview(tokens: Long?, window: Long?): GajaeContextPreview = GajaeContextPreview(
  usedTokens = tokens,
  maxTokens = window,
  percent = if (tokens == null || window == null) null else (tokens * 100.0 / window).coerceIn(0.0, 100.0),
)

internal fun parseJobEvents(raw: String): List<GajaeJobEvent> {
  val arr = JSONObject(raw).getJSONArray("events")
  return List(arr.length()) { index ->
    val event = arr.getJSONObject(index)
    val payload = event.optJSONObject("payload")
    val text = payload?.let { p ->
      listOf("content", "text", "error", "reason", "toolName").firstNotNullOfOrNull(p::stringField)
    }
    GajaeJobEvent(
      seq = event.getLong("sequence"),
      type = payload?.stringField("kind") ?: "event",
      summary = (text ?: event.get("payload").toString()).take(240),
      timestamp = payload?.stringField("timestamp"),
    )
  }
}

internal fun parseSchedules(raw: String): List<GajaeScheduleItem> {
  val arr = JSONObject(raw).getJSONArray("items")
  return List(arr.length()) {
    val s = arr.getJSONObject(it)
    val state = s.getString("state")
    val intervalMs = if (s.isNull("intervalMs")) null else s.optLong("intervalMs").takeIf { it > 0L }
    GajaeScheduleItem(
      id = s.getString("id"),
      sessionId = s.getString("sessionId"),
      projectId = null,
      prompt = s.getString("prompt"),
      status = state,
      mode = s.optString("mode", "time"),
      intervalMs = intervalMs,
      runAt = Instant.ofEpochMilli(s.getLong("dueAt")).toString(),
      lastError = if (state == "failed" || state == "uncertain") s.stringField("lastOutcome") else null,
    )
  }
}

internal fun extractSessionId(raw: String): String = JSONObject(raw).getJSONObject("data").getString("sessionId")

// ---- Server-Synced Session Drafts ----

private const val GJC_PASTE_PREFIX = "\u0000gjc-paste-v1:"

/** Decodes web composer's collapsed-paste draft wrapper into editable plain text. */
internal fun decodeServerDraftText(raw: String): String {
  if (!raw.startsWith(GJC_PASTE_PREFIX)) return raw
  return runCatching {
    val obj = JSONObject(raw.removePrefix(GJC_PASTE_PREFIX))
    val parts = buildList {
      val input = obj.optString("input")
      if (input.isNotEmpty()) add(input)
      val blocks = obj.optJSONArray("blocks")
      if (blocks != null) {
        for (i in 0 until blocks.length()) {
          val text = blocks.optJSONObject(i)?.optString("text").orEmpty()
          if (text.isNotEmpty()) add(text)
        }
      }
    }
    parts.joinToString("\n\n")
  }.getOrDefault(raw)
}

internal fun parseSessionDraft(raw: String, fallbackSessionId: String = ""): GajaeSessionDraft {
  val obj = JSONObject(raw)
  return GajaeSessionDraft(
    sessionId = obj.optString("sessionId").ifBlank { fallbackSessionId },
    input = obj.optString("input"),
    revision = obj.optInt("revision", 0),
    updatedAt = obj.optLong("updatedAt", 0L),
  )
}

fun GajaeApiClient.fetchSessionDraft(sessionId: String, onResult: (Result<GajaeSessionDraft>) -> Unit) {
  if (sessionId.isBlank() || sessionId.startsWith("draft-tab:")) return
  getTextAsync("gajae-draft-get", "/api/user/session-drafts/${enc(sessionId)}") { res ->
    onResult(res.mapCatching { parseSessionDraft(it, sessionId) })
  }
}

fun GajaeApiClient.saveSessionDraft(
  sessionId: String,
  input: String,
  revision: Int? = null,
  onResult: (Result<GajaeSessionDraft>) -> Unit,
) {
  if (sessionId.isBlank() || sessionId.startsWith("draft-tab:")) return
  val payload = JSONObject().put("input", input)
  if (revision != null && revision >= 0) payload.put("revision", revision)
  val path = "/api/user/session-drafts/${enc(sessionId)}"
  thread(name = "gajae-draft-put") {
    val result = runCatching {
      val body = payload.toString().toRequestBody("application/json; charset=utf-8".toMediaType())
      val req = requestBuilder("${server.origin}$path").put(body).build()
      httpClient.newCall(req).execute().use { resp ->
        val raw = resp.body?.string().orEmpty()
        if (resp.code == 409) {
          throw IOException("409:${raw}")
        }
        if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${extractErrorMessage(raw)}")
        parseSessionDraft(raw, sessionId)
      }
    }
    mainHandler.post { onResult(result) }
  }
}
