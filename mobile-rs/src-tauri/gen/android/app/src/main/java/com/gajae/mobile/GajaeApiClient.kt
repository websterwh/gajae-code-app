package com.gajae.mobile

import android.os.Handler
import android.os.Looper
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject

data class GajaeAdbTunnelStatus(
  val running: Boolean,
  val host: String,
  val listenPort: Int?,
  val targetPort: Int,
  val activeStreams: Int,
  val phoneConnected: Boolean,
)

data class GajaeSessionSummary(
  val id: String,
  val title: String,
  val projectId: String,
  val projectName: String,
  val provider: String,
  val updatedAt: String?,
)

data class GajaeProject(
  val id: String,
  val name: String,
  val path: String,
  val sessions: List<GajaeSessionSummary>,
)

data class GajaeChatMessage(
  val id: String,
  val sessionId: String,
  val kind: String, // text, thinking, tool_use, tool_result, error, system
  val role: String?, // user, assistant
  val content: String,
  val toolName: String? = null,
  val toolId: String? = null,
  val isError: Boolean = false,
  val timestamp: String? = null,
)

data class GajaeModelOption(
  val value: String,
  val label: String,
  val group: String? = null,
  val effortDefault: String? = null,
  val effortValues: List<String> = emptyList(),
)

data class GajaePermissionRequest(
  val requestId: String,
  val sessionId: String,
  val toolName: String,
  val inputSummary: String,
  val context: String? = null,
)

sealed interface GajaeWsEvent {
  data object Connected : GajaeWsEvent
  data class Disconnected(val reason: String?) : GajaeWsEvent
  data class StreamDelta(val sessionId: String, val delta: String) : GajaeWsEvent
  data class ThinkingDelta(val sessionId: String, val delta: String) : GajaeWsEvent
  data class Message(val message: GajaeChatMessage) : GajaeWsEvent
  data class Complete(val sessionId: String, val aborted: Boolean, val success: Boolean) : GajaeWsEvent
  data class ProtocolError(val sessionId: String?, val message: String) : GajaeWsEvent
  data class Status(val sessionId: String?, val text: String) : GajaeWsEvent
  data class PermissionRequest(val request: GajaePermissionRequest) : GajaeWsEvent
  data class PermissionCancelled(val sessionId: String?, val requestId: String) : GajaeWsEvent
}

class GajaeApiClient(
  private val server: SavedServer,
  private val userAgent: String,
  private val onEvent: (GajaeWsEvent) -> Unit,
) {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val client: OkHttpClient = AcceptedCertificate.trust(
    OkHttpClient.Builder()
      .connectTimeout(15, TimeUnit.SECONDS)
      .readTimeout(30, TimeUnit.SECONDS)
      .pingInterval(25, TimeUnit.SECONDS)
      .build(),
    server.certificate,
  )

  @Volatile private var socket: WebSocket? = null
  @Volatile private var closed = false
  @Volatile private var retryMs = 1_500L
  private var subscribedSessions: Set<String> = emptySet()

  private fun requestBuilder(url: String): Request.Builder {
    val builder = Request.Builder()
      .url(url)
      .header("User-Agent", userAgent)
      .header("Origin", server.origin)
    ServerConnectionStore.cookieFor(server.origin)?.let {
      builder.header("Cookie", it)
    }
    return builder
  }

  fun fetchProjects(onResult: (Result<List<GajaeProject>>) -> Unit) {
    thread(name = "gajae-projects") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/projects?skipSync=1&sessionsLimit=40")
          .get()
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) {
            throw IOException(
              if (resp.code == 401 || resp.code == 403) "Sign in via WebView first (HTTP ${resp.code})."
              else "HTTP ${resp.code}: ${body.take(180)}"
            )
          }
          parseProjects(body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun fetchMessages(sessionId: String, limit: Int = 100, onResult: (Result<List<GajaeChatMessage>>) -> Unit) {
    thread(name = "gajae-messages") {
      val result = runCatching {
        val encoded = java.net.URLEncoder.encode(sessionId, "UTF-8")
        val req = requestBuilder("${server.origin}/api/providers/sessions/$encoded/messages?limit=$limit&offset=0")
          .get()
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) {
            throw IOException("HTTP ${resp.code}: ${body.take(180)}")
          }
          parseMessages(sessionId, body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun connectWebSocket() {
    if (closed || socket != null) return
    val wsUrl = server.origin
      .replaceFirst("https://", "wss://")
      .replaceFirst("http://", "ws://") + "/ws"

    val req = requestBuilder(wsUrl).build()
    socket = client.newWebSocket(req, object : WebSocketListener() {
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
        val event = parseWsEvent(text) ?: return
        mainHandler.post { onEvent(event) }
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
    mainHandler.postDelayed({ connectWebSocket() }, delay)
  }

  fun subscribe(sessionIds: Collection<String>) {
    val clean = sessionIds.filter { it.isNotBlank() }.toSet()
    subscribedSessions = clean
    if (clean.isNotEmpty()) sendSubscribe(clean)
  }

  private fun sendSubscribe(sessionIds: Set<String>) {
    val arr = JSONArray()
    sessionIds.forEach { id -> arr.put(JSONObject().put("sessionId", id)) }
    sendFrame(JSONObject().put("type", "chat.subscribe").put("sessions", arr))
  }

  fun sendChat(
    sessionId: String,
    content: String,
    model: String? = null,
    effort: String? = null,
  ): Boolean {
    val options = JSONObject()
    if (!model.isNullOrBlank()) options.put("model", model)
    if (!effort.isNullOrBlank() && effort != "default") options.put("effort", effort)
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
        .put("always", allow && always)
    )
  }

  fun fetchModels(provider: String = "gjc", onResult: (Result<List<GajaeModelOption>>) -> Unit) {
    thread(name = "gajae-models") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/providers/$provider/models")
          .get()
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
          parseModels(body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun fetchActiveModel(sessionId: String, provider: String = "gjc", onResult: (Result<String?>) -> Unit) {
    thread(name = "gajae-active-model") {
      val result = runCatching {
        val encoded = java.net.URLEncoder.encode(sessionId, "UTF-8")
        val req = requestBuilder("${server.origin}/api/providers/$provider/sessions/$encoded/active-model")
          .get()
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
          val obj = JSONObject(body)
          val data = obj.optJSONObject("data") ?: obj
          data.optString("model").ifBlank { null }
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun changeActiveModel(
    sessionId: String,
    model: String,
    provider: String = "gjc",
    onResult: (Result<Unit>) -> Unit,
  ) {
    thread(name = "gajae-change-model") {
      val result = runCatching {
        val encoded = java.net.URLEncoder.encode(sessionId, "UTF-8")
        val payload = JSONObject()
          .put("model", model)
          .toString()
          .toRequestBody("application/json".toMediaType())
        val req = requestBuilder("${server.origin}/api/providers/$provider/sessions/$encoded/active-model")
          .post(payload)
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  private fun parseModels(raw: String): List<GajaeModelOption> {
    val obj = JSONObject(raw)
    val arr = obj.optJSONObject("data")?.optJSONArray("models")
      ?: obj.optJSONArray("models")
      ?: JSONArray()
    val out = ArrayList<GajaeModelOption>(arr.length())
    for (i in 0 until arr.length()) {
      val item = arr.optJSONObject(i) ?: continue
      val value = item.optString("value").ifBlank { continue }
      val label = item.optString("label").ifBlank { value }
      val group = item.optString("group").ifBlank { null }
      val effortObj = item.optJSONObject("effort")
      val effortDefault = effortObj?.optString("default")?.ifBlank { null }
      val effortArr = effortObj?.optJSONArray("values")
      val effortValues = if (effortArr != null) {
        buildList {
          for (j in 0 until effortArr.length()) {
            val ev = effortArr.optJSONObject(j)?.optString("value")
              ?: effortArr.optString(j)
            if (!ev.isNullOrBlank()) add(ev)
          }
        }
      } else emptyList()
      out.add(
        GajaeModelOption(
          value = value,
          label = label,
          group = group,
          effortDefault = effortDefault,
          effortValues = effortValues,
        )
      )
    }
    return out
  }

  fun fetchRunningSessions(onResult: (Result<Set<String>>) -> Unit) {
    thread(name = "gajae-running") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/providers/sessions/running")
          .get()
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
          val obj = JSONObject(body)
          val arr = obj.optJSONObject("data")?.optJSONArray("sessions")
            ?: obj.optJSONArray("sessions")
            ?: JSONArray()
          val ids = LinkedHashSet<String>(arr.length())
          for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val sid = item.optString("sessionId").ifBlank { item.optString("id") }
            if (sid.isNotBlank()) ids.add(sid)
          }
          ids
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun createSession(
    projectId: String,
    projectName: String,
    projectPath: String,
    provider: String = "gjc",
    onResult: (Result<GajaeSessionSummary>) -> Unit,
  ) {
    thread(name = "gajae-create-session") {
      val result = runCatching {
        val payload = JSONObject()
          .put("provider", provider)
          .put("projectPath", projectPath)
          .toString()
          .toRequestBody("application/json".toMediaType())
        val req = requestBuilder("${server.origin}/api/providers/sessions")
          .post(payload)
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
          val obj = JSONObject(body)
          val data = obj.optJSONObject("data") ?: obj
          val sid = data.optString("sessionId").ifBlank { data.optString("id") }
          if (sid.isBlank()) throw IOException("Server did not return a session id.")
          GajaeSessionSummary(
            id = sid,
            title = "New session",
            projectId = projectId,
            projectName = projectName,
            provider = data.optString("provider", provider),
            updatedAt = null,
          )
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun renameSession(sessionId: String, summary: String, onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-rename-session") {
      val result = runCatching {
        val encoded = java.net.URLEncoder.encode(sessionId, "UTF-8")
        val payload = JSONObject()
          .put("summary", summary.trim())
          .toString()
          .toRequestBody("application/json".toMediaType())
        val req = requestBuilder("${server.origin}/api/providers/sessions/$encoded")
          .put(payload)
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun archiveSession(sessionId: String, onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-archive-session") {
      val result = runCatching {
        val encoded = java.net.URLEncoder.encode(sessionId, "UTF-8")
        val req = requestBuilder("${server.origin}/api/providers/sessions/$encoded")
          .delete()
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun abortSession(sessionId: String): Boolean {
    return sendFrame(JSONObject().put("type", "chat.abort").put("sessionId", sessionId))
  }

  fun fetchAdbTunnelStatus(onResult: (Result<GajaeAdbTunnelStatus>) -> Unit) {
    thread(name = "gajae-adb-status") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/automation/phone/adb-tunnel")
          .get()
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
          parseAdbTunnelStatus(body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun startAdbTunnel(listenPort: Int = 0, targetPort: Int = 5555, onResult: (Result<GajaeAdbTunnelStatus>) -> Unit) {
    thread(name = "gajae-adb-start") {
      val result = runCatching {
        val payload = JSONObject()
          .put("listenPort", listenPort)
          .put("targetPort", targetPort)
          .toString()
          .toRequestBody("application/json".toMediaType())
        val req = requestBuilder("${server.origin}/api/automation/phone/adb-tunnel")
          .post(payload)
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
          parseAdbTunnelStatus(body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun stopAdbTunnel(onResult: (Result<GajaeAdbTunnelStatus>) -> Unit) {
    thread(name = "gajae-adb-stop") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/automation/phone/adb-tunnel")
          .delete()
          .build()
        client.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
          parseAdbTunnelStatus(body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  private fun parseAdbTunnelStatus(raw: String): GajaeAdbTunnelStatus {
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

  private fun parseProjects(raw: String): List<GajaeProject> {
    val trimmed = raw.trim()
    val list: JSONArray = when {
      trimmed.startsWith("[") -> JSONArray(trimmed)
      else -> {
        val obj = JSONObject(trimmed)
        obj.optJSONArray("projects")
          ?: obj.optJSONObject("data")?.optJSONArray("projects")
          ?: JSONArray()
      }
    }
    val projects = ArrayList<GajaeProject>(list.length())
    for (i in 0 until list.length()) {
      val item = list.optJSONObject(i) ?: continue
      val id = item.optString("projectId").ifBlank { item.optString("id") }.ifBlank { continue }
      val name = item.optString("displayName").ifBlank { item.optString("name") }.ifBlank { id }
      val path = item.optString("fullPath").ifBlank { item.optString("path") }
      val sessionsArr = item.optJSONArray("sessions") ?: JSONArray()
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
          )
        )
      }
      projects.add(GajaeProject(id = id, name = name, path = path, sessions = sessions))
    }
    return projects
  }

  private fun parseMessages(sessionId: String, raw: String): List<GajaeChatMessage> {
    val obj = JSONObject(raw)
    val data = obj.optJSONObject("data") ?: obj
    val arr = data.optJSONArray("messages") ?: obj.optJSONArray("messages") ?: JSONArray()
    val out = ArrayList<GajaeChatMessage>(arr.length())
    for (i in 0 until arr.length()) {
      val m = arr.optJSONObject(i) ?: continue
      parseMessageObject(m, sessionId)?.let(out::add)
    }
    return out
  }

  private fun parseMessageObject(m: JSONObject, fallbackSessionId: String): GajaeChatMessage? {
    val kind = m.optString("kind").ifBlank { m.optString("type") }.ifBlank { return null }
    val sessionId = m.optString("sessionId").ifBlank { fallbackSessionId }
    val role = m.optString("role").ifBlank { null }
    val content = extractContent(m.opt("content"))
    val toolName = m.optString("toolName").ifBlank { null }
    val toolId = m.optString("toolId").ifBlank { m.optString("toolCallId") }.ifBlank { null }
    val id = m.optString("id").ifBlank { "$kind-${sessionId}-${System.nanoTime()}" }
    val ts = m.optString("timestamp").ifBlank { null }

    return when (kind) {
      "text", "thinking", "error", "system" -> {
        if (content.isBlank() && kind == "text") null
        else GajaeChatMessage(
          id = id,
          sessionId = sessionId,
          kind = kind,
          role = role,
          content = content,
          timestamp = ts,
        )
      }
      "tool_use" -> {
        val inputSummary = m.opt("toolInput")?.toString()?.take(240).orEmpty()
        GajaeChatMessage(
          id = id,
          sessionId = sessionId,
          kind = "tool_use",
          role = "assistant",
          content = inputSummary,
          toolName = toolName ?: "Tool",
          toolId = toolId,
          timestamp = ts,
        )
      }
      "tool_result" -> GajaeChatMessage(
        id = id,
        sessionId = sessionId,
        kind = "tool_result",
        role = "assistant",
        content = content.take(2_000),
        toolName = toolName,
        toolId = toolId,
        isError = m.optBoolean("isError", false),
        timestamp = ts,
      )
      else -> null
    }
  }

  private fun parseWsEvent(raw: String): GajaeWsEvent? {
    val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return null
    val kind = obj.optString("kind").ifBlank { obj.optString("type") }
    val sessionId = obj.optString("sessionId").ifBlank { obj.optString("actualSessionId") }.ifBlank { null }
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
        if (text.isNotBlank() && text != "session_state") GajaeWsEvent.Status(sessionId, text) else null
      }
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
      "text", "thinking", "tool_use", "tool_result", "system" -> {
        val sid = sessionId ?: return null
        parseMessageObject(obj, sid)?.let { GajaeWsEvent.Message(it) }
      }
      else -> null
    }
  }

  private fun extractContent(value: Any?): String {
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
}
