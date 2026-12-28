package com.gajae.mobile

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.net.URLEncoder
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

private fun enc(value: String): String = URLEncoder.encode(value, "UTF-8")

// ---- Projects & Workspaces ----

fun GajaeApiClient.fetchArchivedProjects(onResult: (Result<List<GajaeProject>>) -> Unit) {
  getTextAsync("gajae-archived-projects", "/api/projects/archived") { res ->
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
    onResult(
      res.mapCatching { raw ->
        val obj = JSONObject(raw)
        val data = obj.optJSONObject("data") ?: obj
        val arr = data.optJSONArray("sessions") ?: obj.optJSONArray("sessions") ?: JSONArray()
        val hasMore = data.optBoolean("hasMore", obj.optBoolean("hasMore", false))
        val items = buildList {
          for (i in 0 until arr.length()) {
            val s = arr.optJSONObject(i) ?: continue
            val sid = s.optString("id").ifBlank { s.optString("sessionId") }.ifBlank { continue }
            add(
              GajaeSessionSummary(
                id = sid,
                title = s.optString("summary").ifBlank { s.optString("title") }.ifBlank { "Untitled session" },
                projectId = projectId,
                projectName = s.optString("projectName").ifBlank { projectId },
                provider = s.optString("provider", "gjc"),
                updatedAt = s.optString("lastActivity").ifBlank { s.optString("updated_at") }.ifBlank { null },
                archived = s.optBoolean("archived", false),
                isStarred = s.optBoolean("isStarred", false),
                messageCount = s.optInt("messageCount", 0),
                worktreePath = s.optString("worktreePath").ifBlank { null },
              )
            )
          }
        }
        items to hasMore
      }
    )
  }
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
    res.onFailure { onResult(Result.failure(it)) }
    res.onSuccess { raw ->
      val obj = runCatching { JSONObject(raw) }.getOrDefault(JSONObject())
      val cloneId = obj.optString("cloneId").ifBlank { obj.optJSONObject("data")?.optString("cloneId").orEmpty() }
      if (cloneId.isBlank()) {
        onResult(Result.success(obj))
        return@onSuccess
      }
      thread(name = "gajae-clone-sse") {
        val req = requestBuilder("${server.origin}/api/projects/clone-progress?cloneId=${enc(cloneId)}").get().build()
        runCatching {
          httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) throw IOException("Clone progress HTTP ${resp.code}")
            val stream = resp.body?.byteStream() ?: throw IOException("Empty progress stream")
            BufferedReader(InputStreamReader(stream)).useLines { lines ->
              lines.forEach { line ->
                if (line.startsWith("data:")) {
                  val data = line.removePrefix("data:").trim()
                  if (data.isNotEmpty()) {
                    mainHandler.post { onProgress(data) }
                  }
                }
              }
            }
          }
          obj
        }.also { done -> mainHandler.post { onResult(done) } }
      }
    }
  }
}

fun GajaeApiClient.renameProject(projectId: String, displayName: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync(
    "gajae-rename-proj",
    "PUT",
    "/api/projects/${enc(projectId)}/rename",
    JSONObject().put("displayName", displayName.trim()),
  ) { res -> onResult(res.map { }) }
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

fun GajaeApiClient.browseFilesystem(path: String? = null, onResult: (Result<List<GajaeFsEntry>>) -> Unit) {
  val qs = if (!path.isNullOrBlank()) "?path=${enc(path)}" else ""
  getTextAsync("gajae-browse-fs", "/api/browse-filesystem$qs") { res ->
    onResult(res.mapCatching { parseFsEntries(it) })
  }
}

fun GajaeApiClient.fetchDirSuggestions(query: String, onResult: (Result<List<String>>) -> Unit) {
  getTextAsync("gajae-dir-suggest", "/api/providers/fs/dir-suggestions?prefix=${enc(query)}") { res ->
    onResult(
      res.mapCatching { raw ->
        val obj = JSONObject(raw)
        val arr = obj.optJSONObject("data")?.optJSONArray("suggestions")
          ?: obj.optJSONArray("suggestions")
          ?: obj.optJSONArray("directories")
          ?: JSONArray()
        buildList {
          for (i in 0 until arr.length()) {
            val item = arr.opt(i)
            when (item) {
              is String -> if (item.isNotBlank()) add(item)
              is JSONObject -> item.optString("path").ifBlank { item.optString("name") }.ifBlank { null }?.let(::add)
            }
          }
        }
      }
    )
  }
}

fun GajaeApiClient.createFolder(path: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-mkdir", "POST", "/api/create-folder", JSONObject().put("path", path.trim())) { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.fetchAllProjectPermissions(onResult: (Result<List<GajaePermissionRule>>) -> Unit) {
  getTextAsync("gajae-all-perms", "/api/projects/permissions") { res ->
    onResult(res.mapCatching { parsePermissionRules(it) })
  }
}

fun GajaeApiClient.fetchProjectPermissions(projectId: String, onResult: (Result<GajaePermissionRule>) -> Unit) {
  getTextAsync("gajae-proj-perms", "/api/projects/${enc(projectId)}/permissions") { res ->
    onResult(res.mapCatching { raw ->
      val d = JSONObject(raw).let { it.optJSONObject("data") ?: it }
      val allow = mutableListOf<String>()
      val arr = d.optJSONArray("alwaysAllow") ?: JSONArray()
      for (i in 0 until arr.length()) arr.optString(i).takeIf { it.isNotBlank() }?.let(allow::add)
      GajaePermissionRule(
        projectId = projectId,
        projectName = d.optString("displayName").ifBlank { projectId },
        mode = d.optString("mode", "bypass"),
        alwaysAllow = allow,
      )
    })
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

fun GajaeApiClient.fetchMessagePage(
  sessionId: String,
  limit: Int = 80,
  offset: Int = 0,
  onResult: (Result<GajaeMessagePage>) -> Unit,
) {
  getTextAsync(
    "gajae-msg-page",
    "/api/providers/sessions/${enc(sessionId)}/messages?limit=$limit&offset=$offset&includeImages=1",
  ) { res ->
    onResult(res.mapCatching { parseMessagePage(sessionId, it) })
  }
}

fun GajaeApiClient.createQuickChatSession(onResult: (Result<String>) -> Unit) {
  sendJsonAsync("gajae-quick-chat", "POST", "/api/providers/quick-chat-sessions", JSONObject()) { res ->
    onResult(res.mapCatching { extractSessionId(it) })
  }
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

fun GajaeApiClient.askBtw(
  sessionId: String,
  question: String,
  exchanges: List<GajaeBtwExchange>,
  onResult: (Result<String>) -> Unit,
) {
  val arr = JSONArray()
  exchanges.forEach { ex ->
    arr.put(JSONObject().put("question", ex.question).put("answer", ex.answer))
  }
  val payload = JSONObject().put("question", question).put("exchanges", arr)
  sendJsonAsync("gajae-btw", "POST", "/api/providers/sessions/${enc(sessionId)}/btw", payload) { res ->
    onResult(
      res.mapCatching { raw ->
        val obj = JSONObject(raw)
        val data = obj.optJSONObject("data") ?: obj
        data.optString("answer").ifBlank { data.optString("text") }.ifBlank { data.optString("content") }
      }
    )
  }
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
  sendJsonAsync("gajae-restore-session", "POST", "/api/providers/sessions/${enc(sessionId)}/restore") { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.archiveIdleSessions(onResult: (Result<Int>) -> Unit) {
  sendJsonAsync("gajae-archive-idle", "POST", "/api/providers/sessions/archive-idle") { res ->
    onResult(res.mapCatching { raw ->
      val d = JSONObject(raw).let { it.optJSONObject("data") ?: it }
      d.optInt("archived", d.optInt("count", 0))
    })
  }
}

fun GajaeApiClient.toggleSessionStar(sessionId: String, onResult: (Result<Boolean>) -> Unit) {
  sendJsonAsync("gajae-star-session", "POST", "/api/providers/sessions/${enc(sessionId)}/toggle-star") { res ->
    onResult(res.mapCatching { raw ->
      val d = JSONObject(raw).let { it.optJSONObject("data") ?: it }
      d.optBoolean("isStarred", false)
    })
  }
}

fun GajaeApiClient.regenerateSessionTitle(sessionId: String, onResult: (Result<String>) -> Unit) {
  sendJsonAsync("gajae-regen-title", "POST", "/api/providers/sessions/${enc(sessionId)}/regenerate-title") { res ->
    onResult(res.mapCatching { raw ->
      val d = JSONObject(raw).let { it.optJSONObject("data") ?: it }
      d.optString("summary").ifBlank { d.optString("title") }
    })
  }
}

fun GajaeApiClient.exportSession(sessionId: String, onResult: (Result<String>) -> Unit) {
  getTextAsync("gajae-export", "/api/providers/sessions/${enc(sessionId)}/export", onResult)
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
    onResult(res.mapCatching { raw ->
      runCatching {
        val d = JSONObject(raw).let { it.optJSONObject("data") ?: it }
        d.optString("content").ifBlank { raw }
      }.getOrDefault(raw)
    })
  }
}

fun GajaeApiClient.fetchContextPreview(
  sessionId: String,
  provider: String = "gjc",
  onResult: (Result<GajaeContextPreview>) -> Unit,
) {
  getTextAsync("gajae-ctx-preview", "/api/providers/$provider/sessions/${enc(sessionId)}/context-preview") { res ->
    onResult(res.mapCatching { parseContextPreview(it) })
  }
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
        val stream = resp.body?.byteStream() ?: return@use
        BufferedReader(InputStreamReader(stream)).useLines { lines ->
          lines.forEach { line ->
            if (line.startsWith("data:")) {
              val data = line.removePrefix("data:").trim()
              if (data.isNotEmpty() && data != "[DONE]") {
                parseSearchHits(data).forEach { hit -> mainHandler.post { onHit(hit) } }
              }
            }
          }
        }
      }
    }
    mainHandler.post { onDone(result) }
  }
}

fun GajaeApiClient.reloadModels(provider: String = "gjc", onResult: (Result<List<GajaeModelOption>>) -> Unit) {
  sendJsonAsync("gajae-reload-models", "POST", "/api/providers/$provider/models/reload") { res ->
    onResult(res.mapCatching { parseModels(it) })
  }
}

fun GajaeApiClient.fetchProviderQuota(refresh: Boolean = false, onResult: (Result<List<GajaeProviderQuota>>) -> Unit) {
  val qs = if (refresh) "?refresh=1" else ""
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
          return@use parseSessionTabs(body)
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
    onResult(res.mapCatching { parseJobs("{\"items\":[$it]}").first() })
  }
}

fun GajaeApiClient.fetchJobEvents(jobId: String, onResult: (Result<List<GajaeJobEvent>>) -> Unit) {
  getTextAsync("gajae-job-events", "/api/gjc/jobs/${enc(jobId)}/events") { res ->
    onResult(res.mapCatching { parseJobEvents(it) })
  }
}

fun GajaeApiClient.sendJobTurn(jobId: String, sessionId: String, message: String, onResult: (Result<Unit>) -> Unit) {
  val payload = JSONObject().put("appSessionId", sessionId).put("message", message.trim())
  sendJsonAsync("gajae-job-turn", "POST", "/api/gjc/jobs/${enc(jobId)}/turns", payload) { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.resumeJob(jobId: String, sessionId: String, message: String = "", onResult: (Result<Unit>) -> Unit) {
  val payload = JSONObject().put("appSessionId", sessionId).put("message", message)
  sendJsonAsync("gajae-job-resume", "POST", "/api/gjc/jobs/${enc(jobId)}/resume", payload) { res ->
    onResult(res.map { })
  }
}

fun GajaeApiClient.fetchJobGitDiff(jobId: String, onResult: (Result<String>) -> Unit) {
  getTextAsync("gajae-job-diff", "/api/gjc/jobs/${enc(jobId)}/git/diff") { res ->
    onResult(res.mapCatching { parseGitDiff(it) })
  }
}

fun GajaeApiClient.jobGitAction(jobId: String, action: String, message: String? = null, onResult: (Result<String>) -> Unit) {
  val payload = JSONObject().apply { if (!message.isNullOrBlank()) put("message", message.trim()) }
  sendJsonAsync("gajae-job-git-$action", "POST", "/api/gjc/jobs/${enc(jobId)}/git/$action", payload, onResult)
}

// ---- Chat Schedules ----

fun GajaeApiClient.fetchSchedules(onResult: (Result<List<GajaeScheduleItem>>) -> Unit) {
  getTextAsync("gajae-schedules", "/api/chat-schedules") { res ->
    onResult(res.mapCatching { parseSchedules(it) })
  }
}

fun GajaeApiClient.createSchedule(
  sessionId: String,
  prompt: String,
  model: String = "",
  effort: String = "medium",
  mode: String = "time",
  dueAtMillis: Long = System.currentTimeMillis() + 3_600_000L,
  onResult: (Result<GajaeScheduleItem>) -> Unit,
) {
  val payload = JSONObject()
    .put("sessionId", sessionId)
    .put("prompt", prompt.trim())
    .put("model", model)
    .put("effort", effort.ifBlank { "medium" })
    .put("mode", mode)
    .put("dueAt", dueAtMillis)
    .put("authorized", true)
  sendJsonAsync("gajae-schedule-create", "POST", "/api/chat-schedules", payload) { res ->
    onResult(res.mapCatching { raw -> parseSchedules("{\"items\":[$raw]}").first() })
  }
}

fun GajaeApiClient.scheduleAction(id: String, action: String, onResult: (Result<Unit>) -> Unit) {
  sendJsonAsync("gajae-schedule-$action", "POST", "/api/chat-schedules/${enc(id)}/$action") { res ->
    onResult(res.map { })
  }
}

// ---- Generic File Upload & Shell Run ----

fun GajaeApiClient.uploadFiles(
  context: Context,
  uris: List<Uri>,
  onResult: (Result<List<GajaeImageRef>>) -> Unit,
) {
  thread(name = "gajae-upload-files") {
    val result = runCatching {
      val resolver = context.contentResolver
      val uploaded = mutableListOf<GajaeImageRef>()
      uris.forEachIndexed { idx, uri ->
        val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
          ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
          ?: "attachment-$idx"
        val mime = resolver.getType(uri) ?: "application/octet-stream"
        val bytes = resolver.openInputStream(uri)?.use { it.readBytes() }
          ?: throw IOException("Unable to read $name")

        // Step 1: init chunked upload session
        val initPayload = JSONObject()
          .put("name", name)
          .put("mimeType", mime)
          .put("size", bytes.size.toLong())
        val initReq = requestBuilder("${server.origin}/api/assets/uploads/init")
          .post(initPayload.toString().toRequestBody("application/json".toMediaType()))
          .build()
        val uploadId = httpClient.newCall(initReq).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("Upload init HTTP ${resp.code}: ${extractErrorMessage(body)}")
          JSONObject(body).optString("uploadId").ifBlank { throw IOException("Missing uploadId") }
        }

        // Step 2: send chunk (single chunk for typical phone attachments)
        val chunkBody = MultipartBody.Builder()
          .setType(MultipartBody.FORM)
          .addFormDataPart("chunk", name, bytes.toRequestBody(mime.toMediaTypeOrNull()))
          .build()
        val chunkReq = requestBuilder("${server.origin}/api/assets/uploads/${enc(uploadId)}/chunk")
          .header("Content-Range", "bytes 0-${(bytes.size - 1).coerceAtLeast(0)}/${bytes.size}")
          .post(chunkBody)
          .build()
        httpClient.newCall(chunkReq).execute().use { resp ->
          if (!resp.isSuccessful) {
            val body = resp.body?.string().orEmpty()
            throw IOException("Upload chunk HTTP ${resp.code}: ${extractErrorMessage(body)}")
          }
        }

        // Step 3: complete upload
        val completeReq = requestBuilder("${server.origin}/api/assets/uploads/${enc(uploadId)}/complete")
          .post("{}".toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(completeReq).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("Upload complete HTTP ${resp.code}: ${extractErrorMessage(body)}")
          val imageObj = JSONObject(body).optJSONObject("image")
          if (imageObj != null) {
            parseImageRefs(JSONArray().put(imageObj)).firstOrNull()?.let(uploaded::add)
          }
        }
      }
      uploaded
    }
    mainHandler.post { onResult(result) }
  }
}

fun GajaeApiClient.runOneShotShell(cwd: String, command: String, onResult: (Result<String>) -> Unit) {
  val payload = JSONObject().put("cwd", cwd).put("command", command)
  sendJsonAsync("gajae-shell-run", "POST", "/api/shell/run", payload) { res ->
    onResult(res.mapCatching { raw ->
      val obj = JSONObject(raw)
      val d = obj.optJSONObject("data") ?: obj
      val stdout = d.optString("stdout")
      val stderr = d.optString("stderr")
      val exit = d.optInt("exitCode", 0)
      buildString {
        if (stdout.isNotEmpty()) append(stdout)
        if (stderr.isNotEmpty()) {
          if (isNotEmpty()) append("\n")
          append("[stderr]\n").append(stderr)
        }
        if (isEmpty()) append("(exit $exit)")
      }
    })
  }
}

// ---- Pure JSON Parsers ----

internal fun parseMessagePage(sessionId: String, raw: String): GajaeMessagePage {
  val obj = JSONObject(raw)
  val data = obj.optJSONObject("data") ?: obj
  val messages = parseMessages(sessionId, raw)
  val hasMore = data.optBoolean("hasMore", obj.optBoolean("hasMore", false))
  val total = data.optInt("total", obj.optInt("total", messages.size))
  val offset = data.optInt("offset", obj.optInt("offset", 0))
  return GajaeMessagePage(messages = messages, hasMore = hasMore, total = total, offset = offset)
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

internal fun parseFsEntries(raw: String): List<GajaeFsEntry> {
  val trimmed = raw.trim()
  val arr = if (trimmed.startsWith("[")) JSONArray(trimmed) else {
    val obj = JSONObject(trimmed)
    obj.optJSONArray("suggestions")
      ?: obj.optJSONArray("items")
      ?: obj.optJSONArray("entries")
      ?: obj.optJSONArray("files")
      ?: obj.optJSONArray("directories")
      ?: JSONArray()
  }
  return buildList {
    for (i in 0 until arr.length()) {
      val item = arr.optJSONObject(i) ?: continue
      val path = item.optString("path").ifBlank { continue }
      val name = item.optString("name").ifBlank { path.substringAfterLast('/') }
      val isDir = item.optBoolean("isDirectory", item.optString("type") == "directory")
      add(GajaeFsEntry(name = name, path = path, isDirectory = isDir, size = item.optLong("size", 0L)))
    }
  }
}

internal fun parseSearchHits(raw: String): List<GajaeSearchHit> {
  return runCatching {
    val obj = JSONObject(raw)
    val projectResult = obj.optJSONObject("projectResult")
    if (projectResult != null) {
      val pid = projectResult.optString("projectId")
      val pname = projectResult.optString("projectName").ifBlank { projectResult.optString("project") }
      val matches = projectResult.optJSONArray("matches") ?: return emptyList()
      return buildList {
        for (i in 0 until matches.length()) {
          val m = matches.optJSONObject(i) ?: continue
          val sid = m.optString("sessionId").ifBlank { m.optString("id") }.ifBlank { continue }
          add(
            GajaeSearchHit(
              sessionId = sid,
              projectId = pid,
              projectName = pname,
              title = m.optString("sessionSummary").ifBlank { m.optString("summary") }.ifBlank { m.optString("title") }.ifBlank { "Untitled session" },
              provider = m.optString("provider", "gjc"),
              snippet = m.optString("snippet").ifBlank { m.optString("match") }.ifBlank { m.optString("excerpt") },
              matchCount = m.optInt("matchCount", 1),
            )
          )
        }
      }
    }
    listOfNotNull(parseSearchHit(raw))
  }.getOrDefault(emptyList())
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
      add(
        GajaeSessionSummary(
          id = sid,
          title = s.optString("summary").ifBlank { s.optString("title") }.ifBlank { "Untitled session" },
          projectId = s.optString("projectId"),
          projectName = s.optString("projectName").ifBlank { s.optString("projectId") },
          provider = s.optString("provider", "gjc"),
          updatedAt = s.optString("lastActivity").ifBlank { s.optString("updated_at") }.ifBlank { null },
          archived = true,
          isStarred = s.optBoolean("isStarred", false),
          messageCount = s.optInt("messageCount", 0),
        )
      )
    }
  }
}

internal fun parseProviderQuotas(raw: String): List<GajaeProviderQuota> {
  val obj = JSONObject(raw)
  val d = obj.optJSONObject("data") ?: obj
  val arr = d.optJSONArray("providers") ?: JSONArray()
  return buildList {
    for (i in 0 until arr.length()) {
      val p = arr.optJSONObject(i) ?: continue
      val provider = p.optString("provider").ifBlank { continue }
      val windows = p.optJSONArray("windows")
      val firstWin = windows?.optJSONObject(0)
      val remaining = firstWin?.optDouble("remainingPercent", Double.NaN) ?: Double.NaN
      val used = if (!remaining.isNaN()) (100.0 - remaining).coerceIn(0.0, 100.0)
      else p.optDouble("usedPercent", 0.0).coerceIn(0.0, 100.0)
      val summary = firstWin?.optString("label").orEmpty().ifBlank { p.optString("summary") }
      add(
        GajaeProviderQuota(
          provider = provider,
          label = p.optString("label").ifBlank { provider.uppercase() },
          usedPercent = used,
          resetAt = firstWin?.optString("resetAt")?.ifBlank { null } ?: p.optString("resetAt").ifBlank { null },
          summary = summary,
          status = p.optString("status", "ok"),
        )
      )
    }
  }
}

internal fun parsePermissionRules(raw: String): List<GajaePermissionRule> {
  val obj = JSONObject(raw)
  val d = obj.optJSONObject("data") ?: obj
  val arr = d.optJSONArray("projects") ?: JSONArray()
  return buildList {
    for (i in 0 until arr.length()) {
      val p = arr.optJSONObject(i) ?: continue
      val pid = p.optString("projectId").ifBlank { continue }
      val allow = mutableListOf<String>()
      val allowArr = p.optJSONArray("alwaysAllow") ?: JSONArray()
      for (j in 0 until allowArr.length()) allowArr.optString(j).takeIf { it.isNotBlank() }?.let(allow::add)
      add(
        GajaePermissionRule(
          projectId = pid,
          projectName = p.optString("displayName").ifBlank { pid },
          mode = p.optString("mode", "bypass"),
          alwaysAllow = allow,
        )
      )
    }
  }
}

internal fun parseContextPreview(raw: String): GajaeContextPreview {
  val obj = JSONObject(raw)
  val d = obj.optJSONObject("data") ?: obj
  val used = d.optLong("usedTokens", d.optLong("tokens", 0L))
  val max = d.optLong("maxTokens", d.optLong("contextWindow", 200_000L)).coerceAtLeast(1L)
  val pct = d.optDouble("percent", (used.toDouble() / max.toDouble()) * 100.0).coerceIn(0.0, 100.0)
  return GajaeContextPreview(
    usedTokens = used,
    maxTokens = max,
    percent = pct,
    summary = d.optString("summary"),
  )
}

internal fun parseJobEvents(raw: String): List<GajaeJobEvent> {
  val obj = JSONObject(raw)
  val arr = obj.optJSONArray("events") ?: obj.optJSONArray("items") ?: JSONArray()
  return buildList {
    for (i in 0 until arr.length()) {
      val e = arr.optJSONObject(i) ?: continue
      add(
        GajaeJobEvent(
          seq = e.optLong("seq", i.toLong()),
          type = e.optString("type", e.optString("kind", "event")),
          summary = e.optString("summary").ifBlank { e.optString("message") }.ifBlank { e.toString().take(240) },
          timestamp = e.optString("timestamp").ifBlank { null },
        )
      )
    }
  }
}

internal fun parseSchedules(raw: String): List<GajaeScheduleItem> {
  val obj = JSONObject(raw)
  val arr = obj.optJSONArray("items") ?: obj.optJSONArray("schedules") ?: JSONArray()
  return buildList {
    for (i in 0 until arr.length()) {
      val s = arr.optJSONObject(i) ?: continue
      val id = s.optString("id").ifBlank { continue }
      add(
        GajaeScheduleItem(
          id = id,
          sessionId = s.optString("sessionId").ifBlank { null },
          projectId = s.optString("projectId").ifBlank { null },
          prompt = s.optString("message").ifBlank { s.optString("prompt") },
          status = s.optString("status", "scheduled"),
          runAt = s.optString("runAt").ifBlank { null },
          cron = s.optString("cron").ifBlank { null },
          lastError = s.optString("lastError").ifBlank { null },
        )
      )
    }
  }
}

internal fun extractSessionId(raw: String): String {
  val obj = JSONObject(raw)
  val d = obj.optJSONObject("data") ?: obj
  return d.optString("sessionId")
    .ifBlank { d.optString("id") }
    .ifBlank { d.optJSONObject("session")?.optString("id").orEmpty() }
    .ifBlank { obj.optString("sessionId") }
}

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
        if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${raw.take(200)}")
        parseSessionDraft(raw, sessionId)
      }
    }
    mainHandler.post { onResult(result) }
  }
}
