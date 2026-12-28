package com.gajae.mobile

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import java.io.IOException
import java.net.URLDecoder
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject

internal const val READ_TIMEOUT_SECONDS = 45L

/** Git, uploads, side chats and title generation answer only when their own work ends. */
internal const val PROCESS_TIMEOUT_SECONDS = 600L

class GajaeApiClient(
  internal val server: SavedServer,
  private val userAgent: String,
  private val onEvent: (GajaeWsEvent) -> Unit,
) {
  internal val mainHandler = Handler(Looper.getMainLooper())
  val httpClient: OkHttpClient = AcceptedCertificate.trust(
    OkHttpClient.Builder()
      .connectTimeout(15, TimeUnit.SECONDS)
      .readTimeout(READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
      .pingInterval(25, TimeUnit.SECONDS)
      .followRedirects(false)
      .followSslRedirects(false)
      .build(),
    server.certificate,
  )

  @Volatile private var socket: WebSocket? = null
  @Volatile private var closed = false
  @Volatile private var retryMs = 1_500L
  private var subscribedSessions: Set<String> = emptySet()
  private val replay = ChatReplay()

  /** Steers without an answer yet; the server repeats their results on subscribe. */
  var pendingSteers: (String) -> List<String> = { emptyList() }

  fun requestBuilder(url: String): Request.Builder {
    val builder = Request.Builder()
      .url(url)
      .header("User-Agent", userAgent)
      .header("Origin", server.origin)
    ServerConnectionStore.cookieFor(server.origin)?.let {
      builder.header("Cookie", it)
    }
    return builder
  }

  private fun captureCookies(resp: Response) {
    val cookies = resp.headers("Set-Cookie")
    if (cookies.isNotEmpty()) {
      ServerConnectionStore.storeCookies(server.origin, cookies)
    }
  }

  // ---- Requests ----

  /** Returns the response body; a refusal fails with the server's own message. */
  internal fun executeText(request: Request, readTimeoutSeconds: Long = READ_TIMEOUT_SECONDS): String =
    clientFor(readTimeoutSeconds).newCall(request).execute().use { resp ->
      captureCookies(resp)
      val body = resp.body?.string().orEmpty()
      if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${extractErrorMessage(body)}")
      body
    }

  internal fun clientFor(readTimeoutSeconds: Long): OkHttpClient =
    if (readTimeoutSeconds == READ_TIMEOUT_SECONDS) httpClient
    else httpClient.newBuilder().readTimeout(readTimeoutSeconds, TimeUnit.SECONDS).build()

  internal fun getText(path: String): String = executeText(requestBuilder("${server.origin}$path").get().build())

  /** Runs [block] off the main thread and reports its outcome on it. */
  internal fun <T> background(threadName: String, onResult: (Result<T>) -> Unit, block: () -> T) {
    thread(name = threadName) {
      val result = runCatching(block)
      mainHandler.post { onResult(result) }
    }
  }

  // ---- Auth ----

  fun fetchAuthStatus(onResult: (Result<GajaeAuthStatus>) -> Unit) = background("gajae-auth-status", onResult) {
    val raw = getText("/api/auth/oidc/status")
    // Every /api/auth route answers without a session, so only a gated route
    // tells whether the server admits this client.
    val probe = requestBuilder("${server.origin}/api/user/ui-preferences").get().build()
    val admitted = httpClient.newCall(probe).execute().use { resp ->
      captureCookies(resp)
      if (!resp.isSuccessful && resp.code != 401) {
        throw IOException("HTTP ${resp.code}: ${extractErrorMessage(resp.body?.string().orEmpty())}")
      }
      resp.isSuccessful
    }
    val status = parseAuthStatus(raw, admitted)
    if (!admitted && !status.oidcEnforced) throw IOException("This server requires an API key, which the app cannot send.")
    status
  }

  fun fetchCurrentUser(onResult: (Result<GajaeUserInfo>) -> Unit) = background("gajae-user", onResult) {
    val user = JSONObject(getText("/api/auth/user")).getJSONObject("user")
    GajaeUserInfo(id = user.get("id").toString(), email = null, name = user.stringField("username"))
  }

  fun loginLocalPassword(
    username: String,
    password: String,
    onResult: (Result<Unit>) -> Unit,
  ) = sendJsonAsync(
    "gajae-local-login", "POST", "/api/auth/local/login",
    JSONObject().put("username", username.trim()).put("password", password),
  ) { res -> onResult(res.map { }) }

  fun redeemOidcCode(code: String, verifier: String, onResult: (Result<Unit>) -> Unit) = background("gajae-oidc-finish", onResult) {
    val path = "/api/auth/oidc/mobile/finish?code=${encodeSegment(code)}&verifier=${encodeSegment(verifier)}"
    httpClient.newCall(requestBuilder("${server.origin}$path").get().build()).execute().use { resp ->
      oidcFinishError(resp.code, resp.header("Location"))?.let { throw IOException(it) }
      captureCookies(resp)
    }
  }

  /** The local session is dropped even when the server could not be told. */
  fun logout(onResult: (Result<Unit>) -> Unit) = background("gajae-logout", onResult) {
    try {
      executeText(
        requestBuilder("${server.origin}/api/auth/oidc/logout").post("{}".toRequestBody("application/json".toMediaType())).build()
      )
      Unit
    } finally {
      ServerConnectionStore.clearCookies(server.origin)
    }
  }

  // ---- UI Preferences ----

  fun fetchUiPreferences(onResult: (Result<GajaeUiPreferences>) -> Unit) =
    getTextAsync("gajae-ui-prefs-get", "/api/user/ui-preferences") { res -> onResult(res.mapCatching(::parseUiPreferences)) }

  fun updateUiPreferences(patch: Map<String, Boolean>, onResult: (Result<GajaeUiPreferences>) -> Unit) {
    val payload = JSONObject()
    patch.forEach { (k, v) -> payload.put(k, v) }
    sendJsonAsync("gajae-ui-prefs-put", "PUT", "/api/user/ui-preferences", payload) { res ->
      onResult(res.mapCatching(::parseUiPreferences))
    }
  }

  // ---- Projects & Sessions ----

  fun fetchProjects(onResult: (Result<List<GajaeProject>>) -> Unit) =
    getTextAsync("gajae-projects", "/api/projects?skipSync=1&sessionsLimit=40") { res -> onResult(res.mapCatching(::parseProjects)) }

  fun fetchRunningSessions(onResult: (Result<Set<String>>) -> Unit) =
    getTextAsync("gajae-running", "/api/providers/sessions/running") { res -> onResult(res.mapCatching(::parseRunningSessions)) }

  /**
   * [useWorktree] is a preference: like the web client, a folder that cannot
   * host a worktree (not a repository root, or no commit yet) runs in place.
   */
  fun createSession(
    projectId: String,
    projectName: String,
    projectPath: String,
    provider: String = "gjc",
    useWorktree: Boolean = false,
    onResult: (Result<GajaeSessionSummary>) -> Unit,
  ) = background("gajae-create-session", onResult) {
    val worktree = useWorktree && runCatching {
      parseGitStatus(getText("/api/git/status?project=${encodeSegment(projectId)}")).worktreeEligible
    }.getOrDefault(false)
    val endpoint = if (worktree) "/api/providers/worktree-sessions" else "/api/providers/sessions"
    val payload = JSONObject().put("provider", provider).put("projectPath", projectPath).toString()
    val raw = executeText(
      requestBuilder("${server.origin}$endpoint").post(payload.toRequestBody("application/json".toMediaType())).build()
    )
    GajaeSessionSummary(
      id = extractSessionId(raw),
      title = "New session",
      projectId = projectId,
      projectName = projectName,
      provider = provider,
      updatedAt = null,
    )
  }

  fun renameSession(sessionId: String, summary: String, onResult: (Result<Unit>) -> Unit) =
    sendJsonAsync("gajae-rename-session", "PUT", sessionPath(sessionId), JSONObject().put("summary", summary.trim())) { res ->
      onResult(res.map { })
    }

  fun archiveSession(sessionId: String, onResult: (Result<Unit>) -> Unit) {
    val (method, path) = archiveSessionRequest(sessionId)
    sendJsonAsync("gajae-archive-session", method, path) { res -> onResult(res.map { }) }
  }

  fun deleteSession(sessionId: String, force: Boolean = true, onResult: (Result<Unit>) -> Unit) {
    if (!force) return archiveSession(sessionId, onResult)
    val query = if (isAcpSession(sessionId)) "" else "?force=true"
    sendJsonAsync("gajae-delete-session", "DELETE", sessionPath(sessionId) + query) { res -> onResult(res.map { }) }
  }

  // ---- Images & Slash Commands ----

  fun uploadImages(
    context: Context,
    uris: List<Uri>,
    onResult: (Result<List<GajaeImageRef>>) -> Unit,
  ) = background("gajae-upload-images", onResult) {
    val resolver = context.contentResolver
    // The route refuses a request with more than five files.
    uris.chunked(5).flatMap { batch ->
      val form = MultipartBody.Builder().setType(MultipartBody.FORM)
      batch.forEachIndexed { index, uri ->
        val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
          ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
          ?.takeIf { it.isNotBlank() } ?: "image-${index + 1}.png"
        val bytes = resolver.openInputStream(uri)?.use { it.readBytes() } ?: throw IOException("Could not read $name")
        form.addFormDataPart("images", name, bytes.toRequestBody((resolver.getType(uri) ?: "image/png").toMediaTypeOrNull()))
      }
      val raw = executeText(
        requestBuilder("${server.origin}/api/assets/images").post(form.build()).build(), PROCESS_TIMEOUT_SECONDS,
      )
      parseImageRefs(JSONObject(raw).getJSONArray("images"))
    }
  }

  /** The provider's commands followed by its skills, as the web slash menu lists them. */
  fun fetchCommands(
    projectId: String? = null,
    sessionId: String? = null,
    provider: String = "gjc",
    onResult: (Result<List<GajaeSlashCommand>>) -> Unit,
  ) = background("gajae-commands", onResult) {
    val query = commandQuery(projectId, sessionId)
    parseCommands(getText("/api/providers/$provider/commands$query")) +
      parseSkillCommands(getText("/api/providers/$provider/skills$query"))
  }

  // ---- Models & Effort ----

  /** The last catalog the server returned; context previews need its window sizes. */
  @Volatile internal var modelOptions: List<GajaeModelOption> = emptyList()

  fun fetchModels(provider: String = "gjc", onResult: (Result<List<GajaeModelOption>>) -> Unit) =
    getTextAsync("gajae-models", "/api/providers/$provider/models") { res ->
      onResult(res.mapCatching(::parseModels).onSuccess { modelOptions = it })
    }

  /** The model pinned to the session, or null when it follows the default. */
  fun fetchActiveModel(sessionId: String, provider: String = "gjc", onResult: (Result<String?>) -> Unit) =
    getTextAsync("gajae-active-model", activeModelPath(sessionId, provider)) { res ->
      onResult(res.mapCatching(::parseActiveModel))
    }

  fun changeActiveModel(
    sessionId: String,
    model: String,
    provider: String = "gjc",
    onResult: (Result<String?>) -> Unit,
  ) = sendJsonAsync("gajae-change-model", "POST", activeModelPath(sessionId, provider), JSONObject().put("model", model)) { res ->
    onResult(res.mapCatching { parseActiveModel(it) ?: throw IOException("The server did not save the model.") })
  }

  // ---- Git ----

  /** With [sessionId] the session's own worktree is read instead of the project checkout. */
  fun fetchGitStatus(projectId: String, sessionId: String? = null, onResult: (Result<GajaeGitStatus>) -> Unit) =
    getTextAsync("gajae-git-status", "/api/git/status${gitQuery(projectId, sessionId)}") { res ->
      onResult(res.mapCatching(::parseGitStatus))
    }

  /** The route always returns every changed file; [filePath] selects one of them here. */
  fun fetchGitDiff(projectId: String, filePath: String? = null, sessionId: String? = null, onResult: (Result<String>) -> Unit) =
    getTextAsync("gajae-git-diff", "/api/git/diff${gitQuery(projectId, sessionId)}") { res ->
      onResult(res.mapCatching { parseGitDiff(it, filePath) })
    }

  fun fetchGitBranches(projectId: String, onResult: (Result<List<String>>) -> Unit) =
    getTextAsync("gajae-git-branches", "/api/git/branches${gitQuery(projectId)}") { res ->
      onResult(res.mapCatching(::parseGitBranches))
    }

  fun checkoutBranch(projectId: String, branch: String, onResult: (Result<Unit>) -> Unit) =
    sendJsonAsync(
      "gajae-git-checkout", "POST", "/api/git/checkout", JSONObject().put("project", projectId).put("branch", branch),
    ) { res -> onResult(res.map { }) }

  fun fetchGitCommits(projectId: String, limit: Int = 12, onResult: (Result<List<GajaeGitCommit>>) -> Unit) =
    getTextAsync("gajae-git-commits", "/api/git/commits${gitQuery(projectId)}&limit=$limit") { res ->
      onResult(res.mapCatching(::parseGitCommits))
    }

  /** Commits what is already staged; the server never stages files itself. */
  fun gitCommit(projectId: String, message: String, sessionId: String? = null, onResult: (Result<Unit>) -> Unit) =
    sendJsonAsync(
      "gajae-git-commit", "POST", "/api/git/commit", gitPayload(projectId, sessionId).put("message", message.trim()),
      PROCESS_TIMEOUT_SECONDS,
    ) { res -> onResult(res.map { }) }

  /** [action] is `fetch`, `pull` or `push`. */
  fun gitAction(projectId: String, action: String, sessionId: String? = null, onResult: (Result<Unit>) -> Unit) =
    sendJsonAsync(
      "gajae-git-$action", "POST", "/api/git/$action", gitPayload(projectId, sessionId), PROCESS_TIMEOUT_SECONDS,
    ) { res -> onResult(res.map { }) }

  // ---- Jobs ----

  /** A job record does not say whether it is archived; only the list filter does. */
  fun fetchJobs(onResult: (Result<List<GajaeJob>>) -> Unit) = background("gajae-jobs-list", onResult) {
    (listJobs("exclude") + listJobs("only")).distinctBy { it.id }.sortedByDescending { it.createdAt }
  }

  private fun listJobs(archived: String): List<GajaeJob> {
    val jobs = mutableListOf<GajaeJob>()
    var cursor: String? = null
    do {
      val after = cursor?.let { "&cursor=${encodeSegment(it)}" }.orEmpty()
      val raw = getText("/api/gjc/jobs?archived=$archived&limit=100$after")
      jobs += parseJobs(raw, archived = archived == "only")
      cursor = JSONObject(raw).stringField("nextCursor")
    } while (cursor != null)
    return jobs
  }

  fun createJob(projectPath: String, message: String, onResult: (Result<Unit>) -> Unit) =
    sendJsonAsync(
      "gajae-jobs-create", "POST", "/api/gjc/jobs",
      JSONObject().put("projectPath", projectPath).put("message", message.trim()), PROCESS_TIMEOUT_SECONDS,
    ) { res -> onResult(res.map { }) }

  /** [action] is `abort`, `archive` or `unarchive`. */
  fun jobAction(jobId: String, action: String, onResult: (Result<Unit>) -> Unit) =
    sendJsonAsync("gajae-job-$action", "POST", "/api/gjc/jobs/${encodeSegment(jobId)}/$action") { res ->
      onResult(res.mapCatching { raw ->
        if (action == "abort" && !JSONObject(raw).getBoolean("aborted")) throw IOException("The job is no longer running.")
      })
    }

  // ---- ADB Tunnel ----

  fun fetchAdbTunnelStatus(onResult: (Result<GajaeAdbTunnelStatus>) -> Unit) =
    getTextAsync("gajae-adb-status", "/api/automation/phone/adb-tunnel") { res -> onResult(res.mapCatching(::parseAdbTunnelStatus)) }

  fun startAdbTunnel(listenPort: Int = 0, targetPort: Int = 5555, onResult: (Result<GajaeAdbTunnelStatus>) -> Unit) =
    sendJsonAsync(
      "gajae-adb-start", "POST", "/api/automation/phone/adb-tunnel",
      JSONObject().put("listenPort", listenPort).put("targetPort", targetPort),
    ) { res -> onResult(res.mapCatching(::parseAdbTunnelStatus)) }

  fun stopAdbTunnel(onResult: (Result<GajaeAdbTunnelStatus>) -> Unit) =
    sendJsonAsync("gajae-adb-stop", "DELETE", "/api/automation/phone/adb-tunnel") { res ->
      onResult(res.mapCatching(::parseAdbTunnelStatus))
    }

  // ---- WebSocket ----

  fun connectWebSocket() {
    if (closed || socket != null) return
    val wsUrl = server.origin
      .replaceFirst("https://", "wss://")
      .replaceFirst("http://", "ws://") + "/ws"
    val req = requestBuilder(wsUrl).build()
    socket = httpClient.newWebSocket(req, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        retryMs = 1_500L
        mainHandler.post {
          onEvent(GajaeWsEvent.Connected)
          if (subscribedSessions.isNotEmpty()) {
            sendSubscribe(subscribedSessions)
          }
        }
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (closed || socket !== webSocket) return
        val event = parseWsEvent(text, replay) ?: return
        mainHandler.post { if (!closed) onEvent(event) }
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(code, reason)
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        if (socket === webSocket) socket = null
        mainHandler.post { onEvent(GajaeWsEvent.Disconnected(reason.ifBlank { null })) }
        scheduleReconnect()
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        if (socket === webSocket) socket = null
        mainHandler.post { onEvent(GajaeWsEvent.Disconnected(t.message ?: response?.message)) }
        scheduleReconnect()
      }
    })
  }

  private fun scheduleReconnect() {
    if (closed) return
    val delay = retryMs
    retryMs = (retryMs * 2).coerceAtMost(20_000L)
    mainHandler.postDelayed({ if (!closed) connectWebSocket() }, delay)
  }

  fun subscribe(sessionIds: Collection<String>) {
    val clean = sessionIds.filter { it.isNotBlank() }.toSet()
    subscribedSessions = clean
    if (clean.isNotEmpty()) sendSubscribe(clean)
  }

  private fun sendSubscribe(sessionIds: Set<String>) {
    sendFrame(replay.subscribeFrame(sessionIds, pendingSteers))
  }

  fun sendChat(
    sessionId: String,
    content: String,
    model: String? = null,
    effort: String? = null,
    images: List<GajaeImageRef> = emptyList(),
  ): Boolean {
    val options = JSONObject().put("goalUiVersion", 1)
    if (!model.isNullOrBlank()) options.put("model", model)
    if (!effort.isNullOrBlank()) options.put("effort", effort)
    if (images.isNotEmpty()) {
      val arr = JSONArray()
      images.forEach { img ->
        arr.put(
          JSONObject()
            .put("path", img.path)
            .apply {
              img.name?.let { put("name", it) }
              img.mimeType?.let { put("mimeType", it) }
              if (img.size > 0L) put("size", img.size)
            }
        )
      }
      options.put("images", arr)
    }
    return sendFrame(
      JSONObject()
        .put("type", "chat.send")
        .put("sessionId", sessionId)
        .put("content", content)
        .put("options", options)
    )
  }

  fun respondPermission(requestId: String, allow: Boolean, always: Boolean = false): Boolean {
    return sendFrame(
      JSONObject()
        .put("type", "chat.permission-response")
        .put("requestId", requestId)
        .put("allow", allow)
        .put("always", always)
    )
  }

  fun sendSteer(sessionId: String, content: String, requestId: String? = null): Boolean {
    val frame = JSONObject()
      .put("type", "chat.steer")
      .put("sessionId", sessionId)
      .put("content", content)
    if (!requestId.isNullOrBlank()) frame.put("requestId", requestId)
    return sendFrame(frame)
  }

  internal fun sendGoal(
    sessionId: String, projectId: String, requestId: String, operation: String,
    snapshot: GajaeGoalSnapshot?, objective: String?,
  ): Boolean = sendFrame(goalFrame(sessionId, projectId, requestId, operation, snapshot, objective))

  internal fun getTextAsync(threadName: String, path: String, onResult: (Result<String>) -> Unit) =
    background(threadName, onResult) { getText(path) }

  internal fun sendJsonAsync(
    threadName: String,
    method: String,
    path: String,
    payload: JSONObject? = null,
    readTimeoutSeconds: Long = READ_TIMEOUT_SECONDS,
    onResult: (Result<String>) -> Unit,
  ) = background(threadName, onResult) {
    val body = (payload?.toString() ?: "{}").toRequestBody("application/json".toMediaType())
    val builder = requestBuilder("${server.origin}$path")
    val request = when (method) {
      "POST" -> builder.post(body)
      "PUT" -> builder.put(body)
      "DELETE" -> builder.delete()
      else -> throw IllegalArgumentException("Unsupported method $method")
    }
    executeText(request.build(), readTimeoutSeconds)
  }

  fun abortSession(sessionId: String): Boolean {
    return sendFrame(JSONObject().put("type", "chat.abort").put("sessionId", sessionId))
  }

  private fun sendFrame(frame: JSONObject): Boolean {
    val ws = socket ?: return false
    return ws.send(frame.toString())
  }

  fun close() {
    closed = true
    mainHandler.removeCallbacksAndMessages(null)
    socket?.close(1000, "Leaving native chat")
    socket = null
  }
}

// ---- Pure JSON parsers (unit-testable on the JVM) ----

/** `optString` turns JSON null into the text "null"; this returns null for it. */
internal fun JSONObject.stringField(key: String): String? = (opt(key) as? String)?.takeIf { it.isNotBlank() }

private fun JSONArray.objects(): List<JSONObject> = List(length()) { getJSONObject(it) }

internal fun parseAuthStatus(raw: String, admitted: Boolean): GajaeAuthStatus {
  val data = JSONObject(raw).getJSONObject("data")
  // `enabled` alone is a half-filled form; the gate acts on `configured`.
  val enforced = data.getBoolean("configured") && !data.optBoolean("noAuth")
  return GajaeAuthStatus(
    oidcEnforced = enforced,
    ssoEnabled = enforced,
    // The server does not tell a signed-out client whether a password is set;
    // its login route answers that with a message of its own.
    localEnabled = enforced,
    mobileSignIn = data.optBoolean("mobileSignIn"),
    signedIn = admitted,
  )
}

/** Success is a 303 to the app; an expired or unknown code is a 302 to the login page. */
internal fun oidcFinishError(code: Int, location: String?): String? = when {
  code == 303 -> null
  location != null && "error=" in location ->
    URLDecoder.decode(location.substringAfter("error=").substringBefore('&'), "UTF-8")
  else -> "Sign-in verification failed (HTTP $code)."
}

internal fun isAcpSession(sessionId: String): Boolean = sessionId.startsWith("acp:")

/** ACP conversations share the session lists but have their own routes. */
internal fun sessionPath(sessionId: String): String =
  if (isAcpSession(sessionId)) "/api/acp/sessions/${encodeSegment(sessionId.removePrefix("acp:"))}"
  else "/api/providers/sessions/${encodeSegment(sessionId)}"

internal fun archiveSessionRequest(sessionId: String): Pair<String, String> =
  if (isAcpSession(sessionId)) "POST" to "${sessionPath(sessionId)}/hide" else "DELETE" to sessionPath(sessionId)

internal fun activeModelPath(sessionId: String, provider: String): String =
  "/api/providers/$provider/sessions/${encodeSegment(sessionId)}/active-model"

internal fun gitQuery(projectId: String, sessionId: String? = null): String =
  "?project=${encodeSegment(projectId)}" + sessionId?.let { "&sessionId=${encodeSegment(it)}" }.orEmpty()

private fun gitPayload(projectId: String, sessionId: String?): JSONObject =
  JSONObject().put("project", projectId).apply { sessionId?.let { put("sessionId", it) } }

/** The server refuses a session without its project. */
internal fun commandQuery(projectId: String?, sessionId: String?): String {
  if (projectId.isNullOrBlank()) return ""
  return "?projectId=${encodeSegment(projectId)}" +
    if (sessionId.isNullOrBlank()) "" else "&sessionId=${encodeSegment(sessionId)}"
}

internal fun parseRunningSessions(raw: String): Set<String> =
  JSONObject(raw).getJSONObject("data").getJSONArray("sessions").objects().mapTo(mutableSetOf()) { it.getString("sessionId") }

internal fun parseCommands(raw: String): List<GajaeSlashCommand> =
  JSONObject(raw).getJSONObject("data").getJSONArray("commands").objects().map {
    GajaeSlashCommand(it.getString("name"), it.optString("description"), it.stringField("namespace"))
  }

internal fun parseSkillCommands(raw: String): List<GajaeSlashCommand> =
  JSONObject(raw).getJSONObject("data").getJSONArray("skills").objects().map {
    GajaeSlashCommand(it.getString("command"), it.optString("description"), it.stringField("scope"))
  }

internal fun parseActiveModel(raw: String): String? = JSONObject(raw).getJSONObject("data").stringField("model")

internal fun goalFrame(
  sessionId: String, projectId: String, requestId: String, operation: String,
  snapshot: GajaeGoalSnapshot? = null, objective: String? = null,
): JSONObject {
  val frame = JSONObject().put("type", "chat.goal").put("sessionId", sessionId)
    .put("projectId", projectId).put("requestId", requestId).put("operation", operation)
  if (operation == "get") return frame
  require(snapshot != null && snapshot.supported && snapshot.canControl)
  frame.put("runId", snapshot.runId ?: JSONObject.NULL)
  if (operation == "create") {
    val text = objective.orEmpty().trim()
    require(text.length in 1..8_000)
    frame.put("goalId", JSONObject.NULL).put("objective", text)
  } else {
    frame.put("goalId", requireNotNull(snapshot.goalId))
  }
  return frame
}

private fun parseGoalSnapshot(result: JSONObject): GajaeGoalSnapshot? {
  if (!result.has("supported")) return null
  val goal = result.optJSONObject("goal")
  return GajaeGoalSnapshot(
    supported = result.optBoolean("supported"),
    canControl = result.optBoolean("canControl"),
    runId = result.stringField("runId"),
    goalId = goal?.stringField("id"),
    objective = goal?.stringField("objective"),
    status = goal?.stringField("status"),
    resumeRequired = result.optBoolean("resumeRequired"),
  )
}

// OkHttp receives frames on its reader thread; the activity subscribes on main.
internal class ChatReplay {
  private class Cursor {
    var generation: String? = null
    var lastSeq = 0L
    val retired = mutableSetOf<String>()
  }
  private val cursors = mutableMapOf<String, Cursor>()

  @Synchronized fun subscribeFrame(
    sessionIds: Set<String>, pendingSteers: (String) -> List<String> = { emptyList() },
  ): JSONObject {
    val sessions = JSONArray()
    for (id in sessionIds) {
      val cursor = cursors[id]
      val session = JSONObject().put("sessionId", id)
        .put("replayGeneration", cursor?.generation ?: JSONObject.NULL)
        .put("lastSeq", cursor?.lastSeq ?: 0L)
      pendingSteers(id).takeIf { it.isNotEmpty() }?.let { session.put("pendingSteers", JSONArray(it)) }
      sessions.put(session)
    }
    return JSONObject().put("type", "chat.subscribe").put("sessions", sessions)
  }

  enum class Decision { ACCEPT, RESET, IGNORE }

  @Synchronized fun track(sessionId: String, subscribed: Boolean, frame: JSONObject): Decision {
    val generation = frame.stringField("replayGeneration")
    val seq = frame.optLong("seq", 0L)
    if (!subscribed && seq <= 0 && generation == null) return Decision.ACCEPT
    val cursor = cursors.getOrPut(sessionId) { Cursor() }
    if (generation != null && generation in cursor.retired) return Decision.IGNORE
    if (!subscribed && seq <= 0) return Decision.ACCEPT
    if (!subscribed && generation == null) {
      return if (cursor.generation == null) Decision.ACCEPT else Decision.IGNORE
    }
    val reset = cursor.generation != null && generation != cursor.generation
    if (generation != cursor.generation) {
      cursor.generation?.let { cursor.retired.add(it) }
      cursor.generation = generation
      cursor.lastSeq = 0
    }
    // lastSeq on an acknowledgement advertises the replay end, not receipt.
    if (subscribed) return if (reset) Decision.RESET else Decision.ACCEPT
    if (seq <= cursor.lastSeq) return Decision.IGNORE
    cursor.lastSeq = seq
    return Decision.ACCEPT
  }
}

internal fun parseUiPreferences(raw: String): GajaeUiPreferences {
  val obj = JSONObject(raw)
  val prefs = obj.optJSONObject("preferences") ?: obj
  return GajaeUiPreferences(
    revision = obj.optInt("revision", 0),
    defaultUseWorktree = prefs.optBoolean("defaultUseWorktree", true),
    showImagePreviews = prefs.optBoolean("showImagePreviews", true),
    voiceEnabled = prefs.optBoolean("voiceEnabled", false),
    voiceStreaming = prefs.optBoolean("voiceStreaming", false),
  )
}

internal fun parseAdbTunnelStatus(raw: String): GajaeAdbTunnelStatus {
  val obj = JSONObject(raw)
  return GajaeAdbTunnelStatus(
    running = obj.optBoolean("running", false),
    host = obj.optString("host", "127.0.0.1"),
    listenPort = if (obj.isNull("listenPort")) null else obj.optInt("listenPort"),
    targetPort = obj.optInt("targetPort", 5555),
    activeStreams = obj.optInt("activeStreams", 0),
    phoneConnected = obj.optBoolean("phoneConnected", false),
  )
}

/** Presets come first, then the models themselves; a cold runtime answers without `MODELS`. */
internal fun parseModels(raw: String): List<GajaeModelOption> {
  val catalog = JSONObject(raw).getJSONObject("data").getJSONObject("models")
  val entries = catalog.getJSONArray("OPTIONS").objects() + catalog.optJSONArray("MODELS")?.objects().orEmpty()
  return entries.map { item ->
    val effort = item.optJSONObject("effort")
    GajaeModelOption(
      value = item.getString("value"),
      label = item.getString("label"),
      group = item.stringField("group"),
      effortDefault = effort?.stringField("default"),
      effortValues = effort?.optJSONArray("values")?.objects().orEmpty().map { it.getString("value") },
      contextWindow = item.optLong("contextWindow").takeIf { it > 0L },
      defaultSelector = item.optJSONObject("roles")?.stringField("default"),
    )
  }.distinctBy { it.value }
}

internal fun parseProjects(raw: String): List<GajaeProject> {
  val trimmed = raw.trim()
  val list: JSONArray = when {
    trimmed.startsWith("[") -> JSONArray(trimmed)
    else -> {
      val obj = JSONObject(trimmed)
      obj.optJSONArray("projects") ?: obj.optJSONObject("data")?.optJSONArray("projects") ?: JSONArray()
    }
  }
  val projects = ArrayList<GajaeProject>(list.length())
  for (i in 0 until list.length()) {
    val p = list.optJSONObject(i) ?: continue
    val id = p.optString("projectId")
      .ifBlank { p.optString("name") }
      .ifBlank { p.optString("id") }
      .ifBlank { continue }
    val name = p.optString("displayName")
      .ifBlank { p.optString("name") }
      .ifBlank { id }
    val path = p.optString("fullPath")
      .ifBlank { p.optString("path") }
      .ifBlank { id }
    val meta = p.optJSONObject("sessionMeta")
    val hasMore = meta?.optBoolean("hasMore", false) ?: false
    val sessionsArr = p.optJSONArray("sessions") ?: JSONArray()
    val sessions = ArrayList<GajaeSessionSummary>(sessionsArr.length())
    for (j in 0 until sessionsArr.length()) {
      val s = sessionsArr.optJSONObject(j) ?: continue
      val sid = s.optString("id").ifBlank { s.optString("sessionId") }.ifBlank { continue }
      val title = s.optString("summary")
        .ifBlank { s.optString("title") }
        .ifBlank { "Untitled session" }
      sessions.add(
        GajaeSessionSummary(
          id = sid,
          title = title,
          projectId = id,
          projectName = name,
          provider = s.optString("provider", "gjc"),
          updatedAt = s.optString("lastActivity").ifBlank { s.optString("updated_at") }.ifBlank { null },
          archived = s.optBoolean("archived", false),
          isStarred = s.optBoolean("isStarred", false),
          messageCount = s.optInt("messageCount", 0),
          worktreePath = s.optString("worktreePath").ifBlank { null },
        )
      )
    }
    val totalSessions = meta?.optInt("total", sessions.size) ?: sessions.size
    projects.add(
      GajaeProject(
        id = id,
        name = name,
        path = path,
        sessions = sessions,
        isStarred = p.optBoolean("isStarred", false),
        isArchived = p.optBoolean("isArchived", false),
        origin = p.optString("origin", "explicit"),
        hasMoreSessions = hasMore,
        totalSessions = totalSessions,
        fullPath = p.optString("fullPath").ifBlank { path },
      )
    )
  }
  return projects
}

internal fun parseImageRefs(arr: JSONArray?): List<GajaeImageRef> {
  if (arr == null || arr.length() == 0) return emptyList()
  val out = ArrayList<GajaeImageRef>(arr.length())
  for (i in 0 until arr.length()) {
    val item = arr.optJSONObject(i) ?: continue
    val path = item.optString("path").ifBlank { item.optString("filename") }.ifBlank { continue }
    out.add(
      GajaeImageRef(
        path = path,
        name = item.optString("name").ifBlank { null },
        mimeType = item.optString("mimeType").ifBlank { null },
        size = item.optLong("size", 0L),
      )
    )
  }
  return out
}

private val persistedTextPart = Regex("""(.+):[0-9]+:text""")

internal fun parseMessages(sessionId: String, raw: String): List<GajaeChatMessage> {
  val obj = JSONObject(raw)
  val data = obj.optJSONObject("data") ?: obj
  val arr = data.optJSONArray("messages") ?: obj.optJSONArray("messages") ?: JSONArray()
  val out = ArrayList<GajaeChatMessage>(arr.length())
  for (i in 0 until arr.length()) {
    val m = arr.optJSONObject(i) ?: continue
    parseMessageObject(m, sessionId, persisted = true)?.let(out::add)
  }
  return out
}

internal fun parseMessageObject(m: JSONObject, fallbackSessionId: String, persisted: Boolean = false): GajaeChatMessage? {
  val kind = m.optString("kind").ifBlank { m.optString("type") }.ifBlank { return null }
  val sessionId = m.optString("sessionId").ifBlank { fallbackSessionId }
  val role = m.optString("role").ifBlank { null }
  val content = extractMessageContent(m.opt("content"))
  val toolName = m.optString("toolName").ifBlank { null }
  val toolId = m.optString("toolId").ifBlank { m.optString("toolCallId") }.ifBlank { null }
  val wireId = m.stringField("id")
  val id = wireId ?: "$kind-$sessionId-${System.nanoTime()}"
  val ts = m.optString("timestamp").ifBlank { null }
  val result = m.optJSONObject("toolResult")
  val images = parseImageRefs(m.optJSONArray("images"))
    .ifEmpty { parseImageRefs(result?.optJSONArray("images")) }

  val entryId = if (persisted && kind == "text" && role == "user") {
    m.stringField("entryId") ?: wireId?.let { persistedTextPart.matchEntire(it)?.groupValues?.get(1) }
  } else null
  val toolInputJson = m.opt("toolInput")?.toString()?.ifBlank { null }
  val truncated = m.optBoolean("toolResultTruncated") || m.optBoolean("truncated")

  return when (kind) {
    "text", "thinking", "error", "system" -> {
      if (content.isBlank() && kind == "text" && images.isEmpty()) null
      else GajaeChatMessage(
        id = id,
        sessionId = sessionId,
        kind = kind,
        role = role,
        content = content,
        timestamp = ts,
        images = images,
        entryId = entryId,
      )
    }
    "tool_use" -> {
      val inputSummary = toolInputJson?.take(240).orEmpty()
      val output = result?.let { extractMessageContent(it.opt("content")) }
      GajaeChatMessage(
        id = id,
        sessionId = sessionId,
        kind = "tool_use",
        role = "assistant",
        content = inputSummary,
        toolName = toolName ?: "Tool",
        toolId = toolId,
        timestamp = ts,
        images = images,
        toolInputJson = toolInputJson,
        toolResultContent = output?.take(8_000),
        isError = result?.optBoolean("isError") == true || m.optBoolean("isError"),
        truncated = truncated || result?.optBoolean("truncated") == true || (output?.length ?: 0) > 8_000,
      )
    }
    "tool_result" -> GajaeChatMessage(
      id = id,
      sessionId = sessionId,
      kind = "tool_result",
      role = "assistant",
      content = content.take(8_000),
      toolName = toolName,
      toolId = toolId,
      isError = m.optBoolean("isError", false),
      timestamp = ts,
      images = images,
      truncated = truncated || content.length > 8_000,
    )
    else -> null
  }
}

/** Git reads report a failed command as `{error, details}` with status 200. */
private fun gitResponse(raw: String): JSONObject {
  val obj = JSONObject(raw)
  if (obj.stringField("error") != null) throw IOException(extractErrorMessage(raw))
  return obj
}

internal fun parseGitDiff(raw: String, filePath: String? = null): String {
  val files = gitResponse(raw).getJSONArray("files").objects()
    .filter { filePath.isNullOrBlank() || it.optString("path") == filePath }
  if (files.isEmpty()) return if (filePath.isNullOrBlank()) "No changes." else "No diff for $filePath."
  return files.joinToString("\n\n") { f ->
    val path = f.optString("path")
    val patch = f.stringField("patch")
    when {
      patch != null -> if (files.size == 1) patch else "=== $path ===\n$patch"
      f.optBoolean("binary", false) -> "=== $path ===\n(binary file)"
      f.optBoolean("tooLarge", false) -> "=== $path ===\n(diff too large)"
      f.optBoolean("patchOmitted", false) -> "=== $path ===\n(diff omitted)"
      else -> "=== $path ===\n(no patch)"
    }
  }
}

internal fun parseGitStatus(raw: String): GajaeGitStatus {
  val obj = gitResponse(raw)
  val isRepository = obj.optBoolean("isRepository", true)
  fun paths(key: String): List<String> = obj.getJSONArray(key).let { arr -> List(arr.length()) { arr.getString(it) } }
  val staged = paths("staged").toSet()
  val files = listOf("modified" to "M", "added" to "A", "deleted" to "D", "untracked" to "?").flatMap { (key, status) ->
    paths(key).map { GajaeGitFileChange(it, status, it in staged) }
  }
  return GajaeGitStatus(
    branch = obj.stringField("branch") ?: "No repository",
    files = files,
    error = if (isRepository) null else "Not a git repository",
    worktreeEligible = obj.optBoolean("worktreeEligible"),
    hasCommits = obj.optBoolean("hasCommits"),
    hasRemotes = obj.optBoolean("hasRemotes"),
    isRepository = isRepository,
  )
}

internal fun parseGitBranches(raw: String): List<String> =
  gitResponse(raw).getJSONArray("branches").let { arr -> List(arr.length()) { arr.getString(it) } }

internal fun parseGitCommits(raw: String): List<GajaeGitCommit> =
  gitResponse(raw).getJSONArray("commits").objects().map { c ->
    val hash = c.getString("hash")
    GajaeGitCommit(
      hash = hash,
      shortHash = hash.take(7),
      message = c.optString("message"),
      author = c.optString("author"),
      date = c.optString("date"),
      stats = c.optString("stats"),
      refs = c.optJSONArray("refs")?.let { arr -> List(arr.length()) { arr.getString(it) } }.orEmpty(),
    )
  }

internal fun parseJobs(raw: String, archived: Boolean = false): List<GajaeJob> =
  JSONObject(raw).getJSONArray("items").objects().map { parseJob(it, archived) }

internal fun parseJob(job: JSONObject, archived: Boolean = false): GajaeJob = GajaeJob(
  id = job.getString("jobId"),
  status = job.getString("state"),
  message = job.stringField("prompt").orEmpty(),
  projectPath = job.stringField("repositoryRoot").orEmpty(),
  branch = job.stringField("branch"),
  createdAt = job.stringField("createdAt"),
  archived = archived,
  sessionId = job.optJSONObject("currentRun")?.stringField("appSessionId"),
)

internal fun parseWsEvent(raw: String, replay: ChatReplay? = null): GajaeWsEvent? {
  val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return null
  val kind = obj.optString("kind").ifBlank { obj.optString("type") }
  val sessionId = obj.stringField("sessionId") ?: obj.stringField("actualSessionId")
  val decision = sessionId?.let { replay?.track(it, kind == "chat_subscribed", obj) }
  if (decision == ChatReplay.Decision.IGNORE) return null
  return when (kind) {
    "stream_delta" -> {
      val delta = obj.optString("content")
      if (sessionId != null && delta.isNotEmpty()) GajaeWsEvent.StreamDelta(sessionId, delta) else null
    }
    "thinking_delta" -> {
      val delta = obj.optString("content")
      if (sessionId != null && delta.isNotEmpty()) GajaeWsEvent.ThinkingDelta(sessionId, delta) else null
    }
    "complete" -> {
      if (sessionId != null) {
        GajaeWsEvent.Complete(
          sessionId = sessionId,
          aborted = obj.optBoolean("aborted", false),
          success = obj.optBoolean("success", obj.optInt("exitCode", 0) == 0),
        )
      } else null
    }
    "protocol_error" -> GajaeWsEvent.ProtocolError(sessionId, obj.optString("error", "Request failed."))
    "error" -> {
      val text = obj.optString("content").ifBlank { obj.optString("error", "Run failed.") }
      if (sessionId != null) {
        GajaeWsEvent.Message(
          GajaeChatMessage(
            id = obj.optString("id").ifBlank { "err-${System.nanoTime()}" },
            sessionId = sessionId,
            kind = "error",
            role = null,
            content = text,
          )
        )
      } else GajaeWsEvent.ProtocolError(null, text)
    }
    "status" -> {
      val text = obj.optString("text")
      if (text == "server_draining" || text == "restarting") GajaeWsEvent.ServerDraining
      else if (text.isNotBlank() && text != "session_state") GajaeWsEvent.Status(sessionId, text)
      else null
    }
    "server_draining" -> GajaeWsEvent.ServerDraining
    "ui_preferences_changed" -> GajaeWsEvent.UiPreferencesChanged(parseUiPreferences(raw))
    "permission_request" -> {
      val requestId = obj.optString("requestId").ifBlank { return null }
      val sid = sessionId ?: return null
      val toolName = obj.optString("toolName").ifBlank { "Tool" }
      val inputSummary = when (val rawInput = obj.opt("input")) {
        null, JSONObject.NULL -> ""
        is String -> rawInput
        else -> rawInput.toString()
      }.take(600)
      val contextText = obj.optString("context").ifBlank { null }?.take(300)
      GajaeWsEvent.PermissionRequest(
        GajaePermissionRequest(
          requestId = requestId,
          sessionId = sid,
          toolName = toolName,
          inputSummary = inputSummary,
          context = contextText,
        )
      )
    }
    "permission_cancelled" -> {
      val requestId = obj.optString("requestId").ifBlank { return null }
      GajaeWsEvent.PermissionCancelled(sessionId, requestId)
    }
    "permission_always_failed" -> {
      val requestId = obj.optString("requestId").ifBlank { return null }
      GajaeWsEvent.PermissionAlwaysFailed(sessionId, requestId, obj.stringField("message") ?: "Failed to save always-allow rule.")
    }
    "session_tabs_changed" -> GajaeWsEvent.SessionTabsChanged(obj.optInt("revision", 0))
    "session_draft_changed" -> {
      val sid = sessionId ?: return null
      GajaeWsEvent.SessionDraftChanged(sid, obj.optInt("revision", 0), obj.optLong("updatedAt", 0L))
    }
    "chat_subscribed" -> {
      val sid = sessionId ?: return null
      val pendingArr = obj.optJSONArray("pendingPermissions") ?: JSONArray()
      val pending = buildList {
        for (i in 0 until pendingArr.length()) {
          val p = pendingArr.optJSONObject(i) ?: continue
          val rid = p.optString("requestId").ifBlank { continue }
          add(
            GajaePermissionRequest(
              requestId = rid,
              sessionId = p.optString("sessionId").ifBlank { sid },
              toolName = p.optString("toolName").ifBlank { "Tool" },
              inputSummary = p.opt("input")?.toString()?.take(600).orEmpty(),
              context = p.optString("context").ifBlank { null }?.take(300),
            )
          )
        }
      }
      GajaeWsEvent.ChatSubscribed(sid, obj.optBoolean("isProcessing", false), pending, decision == ChatReplay.Decision.RESET)
    }
    "chat_steered" -> {
      val sid = sessionId ?: return null
      GajaeWsEvent.ChatSteered(sid, obj.optBoolean("steered", false), obj.optString("reason").ifBlank { null }, obj.optString("content"), obj.stringField("requestId"))
    }
    "chat_goal" -> {
      val result = obj.optJSONObject("result")
      GajaeWsEvent.ChatGoal(
        sessionId = sessionId ?: return null,
        requestId = obj.stringField("requestId") ?: return null,
        snapshot = result?.let(::parseGoalSnapshot),
        started = result?.optBoolean("started") == true,
        error = obj.stringField("error"),
      )
    }
    "text", "thinking", "tool_use", "tool_result", "system" -> {
      val sid = sessionId ?: return null
      parseMessageObject(obj, sid)?.let { GajaeWsEvent.Message(it) }
    }
    else -> null
  }
}

/** Routes answer `{error: "text", details?}`; the global handler answers `{error: {code, message}}`. */
internal fun extractErrorMessage(raw: String): String {
  if (raw.isBlank()) return "Request failed."
  val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return raw.take(180)
  val message = obj.optJSONObject("error")?.stringField("message")
    ?: obj.stringField("error") ?: obj.stringField("message") ?: return raw.take(180)
  val details = obj.stringField("details")
  return if (details == null || details in message) message else "$message: $details"
}

internal fun extractMessageContent(value: Any?): String {
  return when (value) {
    null, JSONObject.NULL -> ""
    is String -> value
    is JSONArray -> {
      buildString {
        for (i in 0 until value.length()) {
          val part = value.opt(i)
          when (part) {
            is String -> append(part)
            is JSONObject -> {
              val text = part.optString("text")
              if (text.isNotEmpty()) append(text)
            }
          }
        }
      }
    }
    else -> value.toString()
  }
}
