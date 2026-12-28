package com.gajae.mobile

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import java.io.IOException
import java.net.URLEncoder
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

class GajaeApiClient(
  internal val server: SavedServer,
  private val userAgent: String,
  private val onEvent: (GajaeWsEvent) -> Unit,
) {
  internal val mainHandler = Handler(Looper.getMainLooper())
  val httpClient: OkHttpClient = AcceptedCertificate.trust(
    OkHttpClient.Builder()
      .connectTimeout(15, TimeUnit.SECONDS)
      .readTimeout(45, TimeUnit.SECONDS)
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

  // ---- Auth ----

  fun fetchAuthStatus(onResult: (Result<GajaeAuthStatus>) -> Unit) {
    thread(name = "gajae-auth-status") {
      val result = runCatching {
        val statusReq = requestBuilder("${server.origin}/api/auth/oidc/status")
          .header("Accept", "application/json")
          .get()
          .build()
        val statusJson = httpClient.newCall(statusReq).execute().use { resp ->
          captureCookies(resp)
          if (!resp.isSuccessful) throw IOException("Auth status HTTP ${resp.code}")
          JSONObject(resp.body?.string().orEmpty())
        }
        val data = statusJson.optJSONObject("data") ?: statusJson
        val enforced = data.optBoolean("enabled", data.optBoolean("oidcEnabled", false))
        val ssoEnabled = data.optBoolean("ssoEnabled", data.optBoolean("configured", enforced))
        val localEnabled = data.optBoolean("localEnabled", data.optBoolean("localLogin", false))
        val mobileSignIn = data.optBoolean("mobileSignIn", false)
        val userCheck = runCatching {
          val userReq = requestBuilder("${server.origin}/api/auth/user")
            .header("Accept", "application/json")
            .get()
            .build()
          httpClient.newCall(userReq).execute().use { resp ->
            captureCookies(resp)
            resp.isSuccessful
          }
        }.getOrDefault(false)
        val localInfo = if (!userCheck && enforced) {
          runCatching {
            val req = requestBuilder("${server.origin}/api/auth/local/status")
              .header("Accept", "application/json")
              .get()
              .build()
            httpClient.newCall(req).execute().use { resp ->
              if (!resp.isSuccessful) null
              else JSONObject(resp.body?.string().orEmpty()).optJSONObject("data")
            }
          }.getOrNull()
        } else null
        val resolvedLocal = localEnabled || (localInfo?.optBoolean("hasPassword", false) == true)
        GajaeAuthStatus(
          oidcEnforced = enforced,
          ssoEnabled = ssoEnabled || data.optString("loginUrl").isNotEmpty(),
          localEnabled = resolvedLocal,
          mobileSignIn = mobileSignIn,
          signedIn = userCheck,
          username = localInfo?.optString("username")?.takeIf { it.isNotBlank() },
        )
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun fetchCurrentUser(onResult: (Result<GajaeUserInfo>) -> Unit) {
    thread(name = "gajae-user") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/auth/user").get().build()
        httpClient.newCall(req).execute().use { resp ->
          captureCookies(resp)
          if (!resp.isSuccessful) throw IOException("Not signed in (HTTP ${resp.code}).")
          val obj = JSONObject(resp.body?.string().orEmpty())
          val u = obj.optJSONObject("user") ?: obj.optJSONObject("data")?.optJSONObject("user") ?: obj
          GajaeUserInfo(
            id = u.optString("id").ifBlank { u.optString("sub", "user") },
            email = u.optString("email").takeIf { it.isNotBlank() },
            name = u.optString("name").ifBlank { u.optString("username") }.takeIf { it.isNotBlank() },
          )
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun loginLocalPassword(
    username: String,
    password: String,
    onResult: (Result<Unit>) -> Unit,
  ) {
    thread(name = "gajae-local-login") {
      val result = runCatching {
        val payload = JSONObject()
          .put("username", username.trim())
          .put("password", password)
          .toString()
        val req = requestBuilder("${server.origin}/api/auth/local/login")
          .post(payload.toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(req).execute().use { resp ->
          captureCookies(resp)
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) {
            val msg = runCatching {
              JSONObject(body).optJSONObject("error")?.optString("message")
                ?: JSONObject(body).optString("error")
            }.getOrNull()?.takeIf { it.isNotBlank() } ?: "Sign-in failed (HTTP ${resp.code})."
            throw IOException(msg)
          }
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun redeemOidcCode(code: String, verifier: String, onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-oidc-finish") {
      val result = runCatching {
        val ec = URLEncoder.encode(code, "UTF-8")
        val ev = URLEncoder.encode(verifier, "UTF-8")
        val req = requestBuilder("${server.origin}/api/auth/oidc/mobile/finish?code=$ec&verifier=$ev")
          .get()
          .build()
        httpClient.newCall(req).execute().use { resp ->
          captureCookies(resp)
          if (resp.code !in 200..399) {
            val body = resp.body?.string().orEmpty()
            throw IOException("Sign-in verification failed (HTTP ${resp.code}): ${body.take(140)}")
          }
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun logout(onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-logout") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/auth/logout")
          .post("{}".toRequestBody("application/json".toMediaType()))
          .build()
        runCatching { httpClient.newCall(req).execute().close() }
        ServerConnectionStore.clearCookies(server.origin)
      }
      mainHandler.post { onResult(result) }
    }
  }

  // ---- UI Preferences ----

  fun fetchUiPreferences(onResult: (Result<GajaeUiPreferences>) -> Unit) {
    thread(name = "gajae-ui-prefs-get") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/ui-preferences").get().build()
        httpClient.newCall(req).execute().use { resp ->
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
          parseUiPreferences(resp.body?.string().orEmpty())
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun updateUiPreferences(patch: Map<String, Boolean>, onResult: (Result<GajaeUiPreferences>) -> Unit) {
    thread(name = "gajae-ui-prefs-put") {
      val result = runCatching {
        val payload = JSONObject()
        patch.forEach { (k, v) -> payload.put(k, v) }
        val req = requestBuilder("${server.origin}/api/ui-preferences")
          .put(payload.toString().toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(140)}")
          parseUiPreferences(body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  // ---- Projects & Sessions ----

  fun fetchProjects(onResult: (Result<List<GajaeProject>>) -> Unit) {
    thread(name = "gajae-projects") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/projects?skipSync=1&sessionsLimit=40")
          .get()
          .build()
        httpClient.newCall(req).execute().use { resp ->
          captureCookies(resp)
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) {
            throw IOException(
              if (resp.code == 401 || resp.code == 403) "HTTP ${resp.code}"
              else "HTTP ${resp.code}: ${body.take(180)}"
            )
          }
          parseProjects(body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun fetchMessages(
    sessionId: String,
    limit: Int = 100,
    includeImages: Boolean = true,
    onResult: (Result<List<GajaeChatMessage>>) -> Unit,
  ) {
    thread(name = "gajae-messages") {
      val result = runCatching {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val req = requestBuilder(
          "${server.origin}/api/providers/sessions/$encoded/messages?limit=$limit&offset=0&includeImages=$includeImages"
        )
          .get()
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(180)}")
          parseMessages(sessionId, body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun fetchRunningSessions(onResult: (Result<Set<String>>) -> Unit) {
    thread(name = "gajae-running") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/providers/sessions/running")
          .get()
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
          val obj = JSONObject(body)
          val data = obj.optJSONObject("data") ?: obj
          val arr = data.optJSONArray("sessions")
            ?: data.optJSONArray("running")
            ?: JSONArray()
          buildSet {
            for (i in 0 until arr.length()) {
              val item = arr.opt(i)
              when (item) {
                is String -> if (item.isNotBlank()) add(item)
                is JSONObject -> {
                  val sid = item.optString("sessionId").ifBlank { item.optString("id") }
                  if (sid.isNotBlank()) add(sid)
                }
              }
            }
          }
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
    useWorktree: Boolean = false,
    onResult: (Result<GajaeSessionSummary>) -> Unit,
  ) {
    thread(name = "gajae-create-session") {
      val result = runCatching {
        val payload = JSONObject()
          .put("provider", provider)
          .put("projectPath", projectPath)
          .toString()
        val endpoint = if (useWorktree) "/api/providers/worktree-sessions" else "/api/providers/sessions"
        val req = requestBuilder("${server.origin}$endpoint")
          .post(payload.toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(180)}")
          val obj = JSONObject(body)
          val data = obj.optJSONObject("data") ?: obj
          val sessionObj = data.optJSONObject("session") ?: data
          val sid = sessionObj.optString("sessionId")
            .ifBlank { sessionObj.optString("id") }
            .ifBlank { throw IOException("Server did not return a session id.") }
          val title = sessionObj.optString("summary")
            .ifBlank { sessionObj.optString("title") }
            .ifBlank { "New session" }
          GajaeSessionSummary(
            id = sid,
            title = title,
            projectId = projectId,
            projectName = projectName,
            provider = sessionObj.optString("provider", provider),
            updatedAt = sessionObj.optString("lastActivity").ifBlank { null },
          )
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun renameSession(sessionId: String, summary: String, onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-rename-session") {
      val result = runCatching {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val payload = JSONObject().put("summary", summary.trim()).toString()
        val req = requestBuilder("${server.origin}/api/providers/sessions/$encoded")
          .put(payload.toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(180)}")
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun archiveSession(sessionId: String, onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-archive-session") {
      val result = runCatching {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val req = requestBuilder("${server.origin}/api/providers/sessions/$encoded")
          .delete()
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(180)}")
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun deleteSession(sessionId: String, force: Boolean = true, onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-delete-session") {
      val result = runCatching {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val qs = if (force) "?force=true" else ""
        val req = requestBuilder("${server.origin}/api/providers/sessions/$encoded$qs")
          .delete()
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(180)}")
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  // ---- Images & Slash Commands ----

  fun uploadImages(
    context: Context,
    uris: List<Uri>,
    onResult: (Result<List<GajaeImageRef>>) -> Unit,
  ) {
    thread(name = "gajae-upload-images") {
      val result = runCatching {
        val bodyBuilder = MultipartBody.Builder().setType(MultipartBody.FORM)
        val resolver = context.contentResolver
        var added = 0
        for (uri in uris.take(5)) {
          val mimeType = resolver.getType(uri) ?: "image/png"
          var displayName = "image-${added + 1}.png"
          resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
              c.getString(0)?.takeIf { it.isNotBlank() }?.let { displayName = it }
            }
          }
          val bytes = resolver.openInputStream(uri)?.use { it.readBytes() }
            ?: throw IOException("Could not read $displayName")
          bodyBuilder.addFormDataPart(
            "images",
            displayName,
            bytes.toRequestBody(mimeType.toMediaTypeOrNull()),
          )
          added++
        }
        if (added == 0) throw IOException("No images selected.")
        val req = requestBuilder("${server.origin}/api/assets/images")
          .post(bodyBuilder.build())
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val raw = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("Upload failed (HTTP ${resp.code}): ${raw.take(160)}")
          parseImageRefs(JSONObject(raw).optJSONArray("images"))
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun fetchCommands(
    projectId: String? = null,
    sessionId: String? = null,
    provider: String = "gjc",
    onResult: (Result<List<GajaeSlashCommand>>) -> Unit,
  ) {
    thread(name = "gajae-commands") {
      val result = runCatching {
        val qs = buildList {
          if (!projectId.isNullOrBlank()) add("projectId=${URLEncoder.encode(projectId, "UTF-8")}")
          if (!sessionId.isNullOrBlank()) add("sessionId=${URLEncoder.encode(sessionId, "UTF-8")}")
        }.joinToString("&").let { if (it.isEmpty()) "" else "?$it" }
        val req = requestBuilder("${server.origin}/api/providers/$provider/commands$qs")
          .get()
          .build()
        httpClient.newCall(req).execute().use { resp ->
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
          val obj = JSONObject(resp.body?.string().orEmpty())
          val data = obj.optJSONObject("data") ?: obj
          val arr = data.optJSONArray("commands") ?: obj.optJSONArray("commands") ?: JSONArray()
          buildList {
            for (i in 0 until arr.length()) {
              val c = arr.optJSONObject(i) ?: continue
              val name = c.optString("name").trimStart('/').ifBlank { continue }
              add(
                GajaeSlashCommand(
                  name = "/$name",
                  description = c.optString("description").ifBlank { c.optString("summary") },
                  source = c.optString("source").ifBlank { null },
                )
              )
            }
          }
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  // ---- Models & Effort ----

  fun fetchModels(provider: String = "gjc", onResult: (Result<List<GajaeModelOption>>) -> Unit) {
    thread(name = "gajae-models") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/providers/$provider/models")
          .get()
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(180)}")
          parseModels(body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun fetchActiveModel(sessionId: String, provider: String = "gjc", onResult: (Result<String?>) -> Unit) {
    thread(name = "gajae-active-model") {
      val result = runCatching {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val req = requestBuilder("${server.origin}/api/providers/$provider/sessions/$encoded/active-model")
          .get()
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
          val data = JSONObject(body).optJSONObject("data") ?: JSONObject(body)
          data.optString("model").ifBlank { data.optString("value") }.ifBlank { null }
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun changeActiveModel(
    sessionId: String,
    model: String,
    provider: String = "gjc",
    onResult: (Result<String?>) -> Unit,
  ) {
    thread(name = "gajae-change-model") {
      val result = runCatching {
        val encoded = URLEncoder.encode(sessionId, "UTF-8")
        val payload = JSONObject().put("model", model).toString()
        val req = requestBuilder("${server.origin}/api/providers/$provider/sessions/$encoded/active-model")
          .post(payload.toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(180)}")
          val data = JSONObject(body).optJSONObject("data") ?: JSONObject(body)
          data.optString("model").ifBlank { model }
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  // ---- Git ----

  fun fetchGitStatus(projectId: String, onResult: (Result<GajaeGitStatus>) -> Unit) {
    thread(name = "gajae-git-status") {
      val result = runCatching {
        val encoded = URLEncoder.encode(projectId, "UTF-8")
        val req = requestBuilder("${server.origin}/api/git/status?project=$encoded").get().build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
          parseGitStatus(body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun fetchGitDiff(projectId: String, filePath: String? = null, onResult: (Result<String>) -> Unit) {
    thread(name = "gajae-git-diff") {
      val result = runCatching {
        val ep = URLEncoder.encode(projectId, "UTF-8")
        val fileQuery = if (!filePath.isNullOrBlank()) "&file=${URLEncoder.encode(filePath, "UTF-8")}" else ""
        val req = requestBuilder("${server.origin}/api/git/diff?project=$ep$fileQuery").get().build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
          parseGitDiff(body, filePath)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun fetchGitBranches(projectId: String, onResult: (Result<List<String>>) -> Unit) {
    thread(name = "gajae-git-branches") {
      val result = runCatching {
        val ep = URLEncoder.encode(projectId, "UTF-8")
        val req = requestBuilder("${server.origin}/api/git/branches?project=$ep").get().build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
          val arr = JSONObject(body).optJSONArray("branches") ?: JSONArray()
          buildList {
            for (i in 0 until arr.length()) {
              when (val item = arr.opt(i)) {
                is String -> add(item)
                is JSONObject -> item.optString("name").ifBlank { null }?.let(::add)
              }
            }
          }
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun checkoutBranch(projectId: String, branch: String, onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-git-checkout") {
      val result = runCatching {
        val payload = JSONObject().put("project", projectId).put("branch", branch).toString()
        val req = requestBuilder("${server.origin}/api/git/checkout")
          .post(payload.toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun fetchGitCommits(projectId: String, limit: Int = 12, onResult: (Result<List<GajaeGitCommit>>) -> Unit) {
    thread(name = "gajae-git-commits") {
      val result = runCatching {
        val ep = URLEncoder.encode(projectId, "UTF-8")
        val req = requestBuilder("${server.origin}/api/git/commits?project=$ep&limit=$limit").get().build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
          val arr = JSONObject(body).optJSONArray("commits") ?: JSONArray()
          buildList {
            for (i in 0 until arr.length()) {
              val c = arr.optJSONObject(i) ?: continue
              val hash = c.optString("hash").ifBlank { c.optString("sha") }
              add(
                GajaeGitCommit(
                  hash = hash,
                  shortHash = hash.take(7),
                  message = c.optString("message").ifBlank { c.optString("subject") },
                  author = c.optString("author"),
                  date = c.optString("date"),
                )
              )
            }
          }
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun gitCommit(projectId: String, message: String, onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-git-commit") {
      val result = runCatching {
        val payload = JSONObject().put("project", projectId).put("message", message.trim()).toString()
        val req = requestBuilder("${server.origin}/api/git/commit")
          .post(payload.toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun gitAction(projectId: String, action: String, onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-git-$action") {
      val result = runCatching {
        val payload = JSONObject().put("project", projectId).toString()
        val req = requestBuilder("${server.origin}/api/git/$action")
          .post(payload.toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  // ---- Jobs ----

  fun fetchJobs(onResult: (Result<List<GajaeJob>>) -> Unit) {
    thread(name = "gajae-jobs-list") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/gjc/jobs?archived=include").get().build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
          parseJobs(body)
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun createJob(projectPath: String, message: String, onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-jobs-create") {
      val result = runCatching {
        val payload = JSONObject()
          .put("projectPath", projectPath)
          .put("message", message.trim())
          .toString()
        val req = requestBuilder("${server.origin}/api/gjc/jobs")
          .post(payload.toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  fun jobAction(jobId: String, action: String, onResult: (Result<Unit>) -> Unit) {
    thread(name = "gajae-job-$action") {
      val result = runCatching {
        val ej = URLEncoder.encode(jobId, "UTF-8")
        val req = requestBuilder("${server.origin}/api/gjc/jobs/$ej/$action")
          .post("{}".toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  // ---- ADB Tunnel ----

  fun fetchAdbTunnelStatus(onResult: (Result<GajaeAdbTunnelStatus>) -> Unit) {
    thread(name = "gajae-adb-status") {
      val result = runCatching {
        val req = requestBuilder("${server.origin}/api/automation/phone/adb-tunnel")
          .get()
          .build()
        httpClient.newCall(req).execute().use { resp ->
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
        val req = requestBuilder("${server.origin}/api/automation/phone/adb-tunnel")
          .post(payload.toRequestBody("application/json".toMediaType()))
          .build()
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(180)}")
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
        httpClient.newCall(req).execute().use { resp ->
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${body.take(160)}")
          parseAdbTunnelStatus(body)
        }
      }
      mainHandler.post { onResult(result) }
    }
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
    mainHandler.postDelayed({ if (!closed) connectWebSocket() }, delay)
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
    images: List<GajaeImageRef> = emptyList(),
  ): Boolean {
    val options = JSONObject()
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

  fun sendGoal(sessionId: String, op: String, objective: String? = null, requestId: String = "goal-${System.currentTimeMillis()}"): Boolean {
    val frame = JSONObject()
      .put("type", "chat.goal")
      .put("sessionId", sessionId)
      .put("requestId", requestId)
      .put("op", op)
    if (!objective.isNullOrBlank()) frame.put("objective", objective)
    return sendFrame(frame)
  }

  internal fun getTextAsync(threadName: String, path: String, onResult: (Result<String>) -> Unit) {
    thread(name = threadName) {
      val result = runCatching {
        val req = requestBuilder("${server.origin}$path").get().build()
        httpClient.newCall(req).execute().use { resp ->
          captureCookies(resp)
          val body = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${extractErrorMessage(body)}")
          body
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  internal fun sendJsonAsync(
    threadName: String,
    method: String,
    path: String,
    payload: JSONObject? = null,
    onResult: (Result<String>) -> Unit,
  ) {
    thread(name = threadName) {
      val result = runCatching {
        val body = (payload?.toString() ?: "{}").toRequestBody("application/json".toMediaType())
        val builder = requestBuilder("${server.origin}$path")
        val req = when (method.uppercase()) {
          "POST" -> builder.post(body).build()
          "PUT" -> builder.put(body).build()
          "PATCH" -> builder.patch(body).build()
          "DELETE" -> if (payload != null) builder.delete(body).build() else builder.delete().build()
          else -> builder.get().build()
        }
        httpClient.newCall(req).execute().use { resp ->
          captureCookies(resp)
          val text = resp.body?.string().orEmpty()
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}: ${extractErrorMessage(text)}")
          text
        }
      }
      mainHandler.post { onResult(result) }
    }
  }

  internal fun downloadBytesAsync(threadName: String, path: String, method: String = "GET", onResult: (Result<Pair<String, ByteArray>>) -> Unit) {
    thread(name = threadName) {
      val result = runCatching {
        val builder = requestBuilder("${server.origin}$path")
        val req = if (method == "POST") builder.post("{}".toRequestBody("application/json".toMediaType())).build() else builder.get().build()
        httpClient.newCall(req).execute().use { resp ->
          captureCookies(resp)
          if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
          val mime = resp.header("Content-Type") ?: "application/octet-stream"
          mime to (resp.body?.bytes() ?: ByteArray(0))
        }
      }
      mainHandler.post { onResult(result) }
    }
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

internal fun parseUiPreferences(raw: String): GajaeUiPreferences {
  val obj = JSONObject(raw)
  val prefs = obj.optJSONObject("preferences") ?: obj
  return GajaeUiPreferences(
    revision = obj.optInt("revision", 0),
    defaultUseWorktree = prefs.optBoolean("defaultUseWorktree", true),
    showImagePreviews = prefs.optBoolean("showImagePreviews", true),
    voiceEnabled = prefs.optBoolean("voiceEnabled", false),
    voiceStreaming = prefs.optBoolean("voiceStreaming", true),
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

internal fun parseModels(raw: String): List<GajaeModelOption> {
  val obj = JSONObject(raw)
  val arr = obj.optJSONObject("data")?.optJSONArray("models")
    ?: obj.optJSONArray("models")
    ?: return emptyList()
  val out = ArrayList<GajaeModelOption>(arr.length())
  for (i in 0 until arr.length()) {
    val item = arr.optJSONObject(i) ?: continue
    val value = item.optString("value").ifBlank { item.optString("id") }.ifBlank { continue }
    val label = item.optString("label").ifBlank { item.optString("name") }.ifBlank { value }
    val group = item.optString("group").ifBlank { item.optString("provider") }.ifBlank { null }
    val effortObj = item.optJSONObject("effort")
    val effortDefault = effortObj?.optString("default")?.ifBlank { null }
    val effortValues = mutableListOf<String>()
    val optionsArr = effortObj?.optJSONArray("options")
    if (optionsArr != null) {
      for (j in 0 until optionsArr.length()) {
        when (val opt = optionsArr.opt(j)) {
          is String -> if (opt.isNotBlank()) effortValues.add(opt)
          is JSONObject -> {
            val v = opt.optString("value").ifBlank { opt.optString("id") }
            if (v.isNotBlank()) effortValues.add(v)
          }
        }
      }
    }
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

internal fun parseMessages(sessionId: String, raw: String): List<GajaeChatMessage> {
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

internal fun parseMessageObject(m: JSONObject, fallbackSessionId: String): GajaeChatMessage? {
  val kind = m.optString("kind").ifBlank { m.optString("type") }.ifBlank { return null }
  val sessionId = m.optString("sessionId").ifBlank { fallbackSessionId }
  val role = m.optString("role").ifBlank { null }
  val content = extractMessageContent(m.opt("content"))
  val toolName = m.optString("toolName").ifBlank { null }
  val toolId = m.optString("toolId").ifBlank { m.optString("toolCallId") }.ifBlank { null }
  val id = m.optString("id").ifBlank { "$kind-$sessionId-${System.nanoTime()}" }
  val ts = m.optString("timestamp").ifBlank { null }
  val images = parseImageRefs(m.optJSONArray("images"))
    .ifEmpty { parseImageRefs(m.optJSONObject("toolResult")?.optJSONArray("images")) }

  val entryId = m.optString("entryId").ifBlank { m.optString("uuid") }.ifBlank { null }
  val toolInputJson = m.opt("toolInput")?.toString()?.ifBlank { null }
  val truncated = m.optBoolean("truncated", false)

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
        entryId = entryId,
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
      entryId = entryId,
      truncated = truncated || content.length > 8_000,
    )
    else -> null
  }
}

internal fun parseGitDiff(raw: String, filePath: String? = null): String {
  return runCatching {
    val obj = JSONObject(raw)
    obj.optString("diff").takeIf { it.isNotBlank() }?.let { return it }
    val files = obj.optJSONArray("files") ?: return obj.optString("error").ifBlank { "No diff available." }
    val matching = buildList {
      for (i in 0 until files.length()) {
        val f = files.optJSONObject(i) ?: continue
        val path = f.optString("path")
        if (filePath.isNullOrBlank() || path == filePath) add(f)
      }
    }
    if (matching.isEmpty()) return if (filePath.isNullOrBlank()) "No changes." else "No diff for $filePath."
    matching.joinToString("\n\n") { f ->
      val path = f.optString("path")
      val patch = if (f.isNull("patch")) null else f.optString("patch")
      when {
        !patch.isNullOrBlank() -> if (matching.size == 1) patch else "=== $path ===\n$patch"
        f.optBoolean("binary", false) -> "=== $path ===\n(binary file)"
        f.optBoolean("tooLarge", false) -> "=== $path ===\n(diff too large)"
        f.optBoolean("patchOmitted", false) -> "=== $path ===\n(diff omitted)"
        else -> "=== $path ===\n(no patch)"
      }
    }
  }.getOrDefault(raw)
}

internal fun parseGitStatus(raw: String): GajaeGitStatus {
  val obj = JSONObject(raw)
  val files = mutableListOf<GajaeGitFileChange>()
  val stagedSet = buildSet {
    val stagedArr = obj.optJSONArray("staged") ?: JSONArray()
    for (i in 0 until stagedArr.length()) {
      stagedArr.optString(i).takeIf { it.isNotBlank() }?.let(::add)
    }
  }
  val modified = obj.optJSONArray("modified") ?: JSONArray()
  val added = obj.optJSONArray("added") ?: JSONArray()
  val deleted = obj.optJSONArray("deleted") ?: JSONArray()
  val untracked = obj.optJSONArray("untracked") ?: JSONArray()
  fun addArr(arr: JSONArray, status: String, defaultStaged: Boolean) {
    for (i in 0 until arr.length()) {
      val item = arr.opt(i)
      when (item) {
        is String -> if (item.isNotBlank()) files.add(GajaeGitFileChange(item, status, defaultStaged || item in stagedSet))
        is JSONObject -> {
          val p = item.optString("path").ifBlank { continue }
          files.add(GajaeGitFileChange(p, item.optString("status", status), item.optBoolean("staged", defaultStaged || p in stagedSet)))
        }
      }
    }
  }
  addArr(modified, "M", false)
  addArr(added, "A", true)
  addArr(deleted, "D", false)
  addArr(untracked, "?", false)
  val branch = if (obj.isNull("branch")) "" else obj.optString("branch", "HEAD")
  val err = obj.optString("error").ifBlank {
    if (obj.has("isRepository") && !obj.optBoolean("isRepository", true)) "Not a git repository" else null
  }
  return GajaeGitStatus(
    branch = branch.ifBlank { "No repository" },
    ahead = obj.optInt("ahead", 0),
    behind = obj.optInt("behind", 0),
    files = files,
    error = err,
  )
}

internal fun parseJobs(raw: String): List<GajaeJob> {
  val obj = JSONObject(raw)
  val arr = obj.optJSONArray("items")
    ?: obj.optJSONArray("jobs")
    ?: obj.optJSONObject("data")?.optJSONArray("items")
    ?: obj.optJSONObject("data")?.optJSONArray("jobs")
    ?: JSONArray()
  return buildList {
    for (i in 0 until arr.length()) {
      val j = arr.optJSONObject(i) ?: continue
      val id = j.optString("jobId").ifBlank { j.optString("id") }.ifBlank { continue }
      add(
        GajaeJob(
          id = id,
          status = j.optString("status", "unknown"),
          message = j.optString("message").ifBlank { j.optString("prompt") },
          projectPath = j.optString("projectPath").ifBlank { j.optString("repoPath") },
          branch = j.optString("branch").ifBlank { null },
          createdAt = j.optString("createdAt").ifBlank { null },
          updatedAt = j.optString("updatedAt").ifBlank { null },
          archived = j.optBoolean("archived", false),
        )
      )
    }
  }
}

internal fun parseWsEvent(raw: String): GajaeWsEvent? {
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
      GajaeWsEvent.PermissionAlwaysFailed(sessionId, requestId, obj.optString("error", "Failed to save always-allow rule."))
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
      GajaeWsEvent.ChatSubscribed(sid, obj.optBoolean("isProcessing", false), pending)
    }
    "chat_steered" -> {
      val sid = sessionId ?: return null
      GajaeWsEvent.ChatSteered(sid, obj.optBoolean("steered", false), obj.optString("reason").ifBlank { null }, obj.optString("content"))
    }
    "chat_goal" -> {
      GajaeWsEvent.ChatGoal(
        sessionId = sessionId,
        requestId = obj.optString("requestId"),
        resultJson = obj.opt("result")?.toString(),
        error = obj.optString("error").ifBlank { null },
      )
    }
    "text", "thinking", "tool_use", "tool_result", "system" -> {
      val sid = sessionId ?: return null
      parseMessageObject(obj, sid)?.let { GajaeWsEvent.Message(it) }
    }
    else -> null
  }
}

internal fun extractErrorMessage(raw: String): String {
  if (raw.isBlank()) return "Request failed."
  return runCatching {
    val obj = JSONObject(raw)
    obj.optString("error")
      .ifBlank { obj.optString("message") }
      .ifBlank { raw.take(180) }
  }.getOrDefault(raw.take(180))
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
