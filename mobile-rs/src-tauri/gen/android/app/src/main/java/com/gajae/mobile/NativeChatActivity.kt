package com.gajae.mobile

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.media.MediaPlayer
import android.os.Build
import android.os.Bundle
import android.speech.RecognizerIntent
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.NotificationManagerCompat
import java.io.File
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val BUILTIN_SLASH_COMMANDS = listOf(
  GajaeSlashCommand("/new", "Start a new session"),
  GajaeSlashCommand("/compact", "Compact conversation context"),
  GajaeSlashCommand("/clear", "Clear current draft/context"),
  GajaeSlashCommand("/move", "Move session to another workspace"),
  GajaeSlashCommand("/btw", "Ask a read-only side question"),
  GajaeSlashCommand("/goal", "Open Goal Mode controls"),
  GajaeSlashCommand("/help", "Show available commands"),
)

/**
 * Full 1:1 native Jetpack Compose Android client for Gajae Code App.
 */
class NativeChatActivity : ComponentActivity() {
  private val incomingSessionId = mutableStateOf<String?>(null)
  private val forceConnectScreen = mutableStateOf(false)
  private val pendingOidcResult = mutableStateOf<String?>(null)
  private var activeOidcAttempt: OidcAttempt? = null

  private val notificationPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission()
  ) { }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    PhoneLink.restore(this)
    handleIntent(intent)
    maybeRequestNotificationsOnFirstLaunch()

    val userAgent = "GajaeMobile/${BuildConfig.VERSION_NAME}"
    setContent {
      var themeMode by remember { mutableStateOf(ServerConnectionStore.loadThemeMode(this)) }
      GajaeComposeTheme(themeMode = themeMode) {
        GajaeNativeApp(
          userAgent = userAgent,
          incomingSessionId = incomingSessionId.value,
          forceConnect = forceConnectScreen.value,
          pendingOidcCallback = pendingOidcResult.value,
          activeOidcAttempt = activeOidcAttempt,
          themeMode = themeMode,
          onThemeModeChange = { next ->
            themeMode = next
            ServerConnectionStore.saveThemeMode(this, next)
          },
          onStartOidc = { attempt -> activeOidcAttempt = attempt },
          onClearOidc = {
            activeOidcAttempt = null
            pendingOidcResult.value = null
          },
          onClearForceConnect = { forceConnectScreen.value = false },
          onConsumeIncomingSession = { incomingSessionId.value = null },
          onOpenWebView = {
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
          },
        )
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    handleIntent(intent)
  }

  private fun handleIntent(intent: Intent?) {
    if (intent == null) return
    intent.data?.takeIf { isSignedInCallback(it, packageName) }?.let { uri ->
      pendingOidcResult.value = uri.toString()
      return
    }
    if (intent.action == ACTION_CHANGE_SERVER) {
      forceConnectScreen.value = true
    }
    validSessionId(intent.getStringExtra(EXTRA_SESSION_ID))?.let {
      incomingSessionId.value = it
    }
  }

  private fun maybeRequestNotificationsOnFirstLaunch() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    if (NotificationManagerCompat.from(this).areNotificationsEnabled()) return
    val prefs = getSharedPreferences("shell", MODE_PRIVATE)
    if (prefs.getBoolean("asked_notifications", false)) return
    prefs.edit().putBoolean("asked_notifications", true).apply()
    notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
  }

  override fun onResume() {
    super.onResume()
    SessionNotifications.isForeground = true
  }

  override fun onPause() {
    SessionNotifications.isForeground = false
    super.onPause()
  }
}

@Composable
private fun GajaeNativeApp(
  userAgent: String,
  incomingSessionId: String?,
  forceConnect: Boolean,
  pendingOidcCallback: String?,
  activeOidcAttempt: OidcAttempt?,
  themeMode: ThemeMode,
  onThemeModeChange: (ThemeMode) -> Unit,
  onStartOidc: (OidcAttempt) -> Unit,
  onClearOidc: () -> Unit,
  onClearForceConnect: () -> Unit,
  onConsumeIncomingSession: () -> Unit,
  onOpenWebView: () -> Unit,
) {
  val context = LocalContext.current
  var activeServer by remember { mutableStateOf(ServerConnectionStore.load(context)) }
  var requireAuthOnly by remember { mutableStateOf(false) }

  LaunchedEffect(pendingOidcCallback, activeOidcAttempt) {
    val returned = pendingOidcCallback ?: return@LaunchedEffect
    val attempt = activeOidcAttempt
    onClearOidc()
    if (attempt == null) return@LaunchedEffect
    parseOidcCallback(returned).onSuccess { code ->
      val server = activeServer?.takeIf { it.origin == attempt.serverOrigin }
        ?: ServerConnectionStore.load(context)
        ?: SavedServer(attempt.serverOrigin, AcceptedCertificate.current())
      val client = GajaeApiClient(server, userAgent) { }
      client.redeemOidcCode(code, attempt.verifier) { res ->
        client.close()
        res.onSuccess {
          activeServer = server
          requireAuthOnly = false
          onClearForceConnect()
        }.onFailure { err ->
          Toast.makeText(context, err.message ?: "Sign-in failed.", Toast.LENGTH_LONG).show()
        }
      }
    }.onFailure { err ->
      Toast.makeText(context, err.message ?: "Sign-in cancelled.", Toast.LENGTH_LONG).show()
    }
  }

  val server = activeServer
  if (server == null || forceConnect || requireAuthOnly) {
    ConnectScreen(
      initialServer = server,
      userAgent = userAgent,
      requireAuthOnly = requireAuthOnly && !forceConnect,
      onStartOidc = onStartOidc,
      onConnected = { connected ->
        activeServer = connected
        requireAuthOnly = false
        onClearForceConnect()
      },
      onOpenWebView = onOpenWebView,
    )
    return
  }

  NativeChatWorkspace(
    savedServer = server,
    userAgent = userAgent,
    incomingSessionId = incomingSessionId,
    themeMode = themeMode,
    onThemeModeChange = onThemeModeChange,
    onConsumeIncomingSession = onConsumeIncomingSession,
    onRequireAuth = { requireAuthOnly = true },
    onSwitchServer = { requireAuthOnly = false; activeServer = null },
    onOpenWebView = onOpenWebView,
  )
}

@Composable
private fun NativeChatWorkspace(
  savedServer: SavedServer,
  userAgent: String,
  incomingSessionId: String?,
  themeMode: ThemeMode,
  onThemeModeChange: (ThemeMode) -> Unit,
  onConsumeIncomingSession: () -> Unit,
  onRequireAuth: () -> Unit,
  onSwitchServer: () -> Unit,
  onOpenWebView: () -> Unit,
) {
  val context = LocalContext.current
  val palette = GajaeTheme.palette
  val scope = rememberCoroutineScope()
  val drawerState = rememberDrawerState(DrawerValue.Closed)

  var connected by remember { mutableStateOf(false) }
  var serverDraining by remember { mutableStateOf(false) }
  var loadingProjects by remember { mutableStateOf(true) }
  var errorText by remember { mutableStateOf<String?>(null) }
  var userInfo by remember { mutableStateOf<GajaeUserInfo?>(null) }
  var uiPrefs by remember { mutableStateOf(GajaeUiPreferences()) }
  var toolDensity by remember { mutableStateOf(ServerConnectionStore.loadToolDensity(context)) }
  var tabPrefs by remember { mutableStateOf(ServerConnectionStore.loadTabPreferences(context)) }
  var fontSize by remember { mutableStateOf(ServerConnectionStore.loadFontSize(context)) }
  var projectSortOrder by remember { mutableStateOf(ServerConnectionStore.loadProjectSortOrder(context)) }
  fun changeToolDensity(value: ToolOutputDensity) {
    toolDensity = value
    ServerConnectionStore.saveToolDensity(context, value)
  }
  var permissionMode by remember { mutableStateOf("bypass") }

  val projects = remember { mutableStateListOf<GajaeProject>() }
  val archivedProjects = remember { mutableStateListOf<GajaeProject>() }
  val archivedSessions = remember { mutableStateListOf<GajaeSessionSummary>() }
  val quotas = remember { mutableStateListOf<GajaeProviderQuota>() }
  val schedules = remember { mutableStateListOf<GajaeScheduleItem>() }
  val skills = remember { mutableStateListOf<GajaeSkillItem>() }

  var tabsBase by remember { mutableStateOf<GajaeSessionTabsState?>(null) }
  var savingTabs by remember { mutableStateOf(false) }
  var announcedTabsRevision by remember { mutableStateOf(0) }
  val sessionTabs = remember { mutableStateListOf<GajaeSessionTab>() }
  val closedTabIds = remember { mutableStateListOf<String>() }
  var activeSessionId by remember { mutableStateOf<String?>(null) }

  val messagesBySession = remember { mutableStateMapOf<String, List<GajaeChatMessage>>() }
  val hasMoreBySession = remember { mutableStateMapOf<String, Boolean>() }
  val loadingSession = remember { mutableStateMapOf<String, Boolean>() }
  val streamingBySession = remember { mutableStateMapOf<String, String>() }
  val thinkingBySession = remember { mutableStateMapOf<String, String>() }
  val runningSessions = remember { mutableStateMapOf<String, Boolean>() }
  val attentionSessions = remember { mutableStateListOf<String>() }
  val queuedBySession = remember { mutableStateMapOf<String, List<QueuedMessage>>() }
  val statusBySession = remember { mutableStateMapOf<String, String>() }
  val pendingImagesBySession = remember { mutableStateMapOf<String, List<GajaeImageRef>>() }
  val contextBySession = remember { mutableStateMapOf<String, GajaeContextPreview>() }
  var uploadingImages by remember { mutableStateOf(false) }
  val slashCommands = remember { mutableStateListOf<GajaeSlashCommand>().apply { addAll(BUILTIN_SLASH_COMMANDS) } }

  val availableModels = remember { mutableStateListOf<GajaeModelOption>() }
  val modelBySession = remember { mutableStateMapOf<String, String>() }
  val effortBySession = remember { mutableStateMapOf<String, String>() }
  val pendingPermissionsBySession = remember { mutableStateMapOf<String, List<GajaePermissionRequest>>() }
  var lastGoalResult by remember { mutableStateOf<GajaeWsEvent.ChatGoal?>(null) }

  var draft by remember { mutableStateOf("") }
  val draftBySession = remember { mutableStateMapOf<String, String>() }
  val draftRevisionBySession = remember { mutableStateMapOf<String, Int>() }
  val draftDirtyBySession = remember { mutableStateMapOf<String, Boolean>() }
  val draftSaveJobs = remember { mutableMapOf<String, Job>() }
  var voiceRecording by remember { mutableStateOf(false) }

  // Fullscreen sheets & dialogs
  var showSettings by remember { mutableStateOf(false) }
  var agentSidebarTab by remember { mutableStateOf<Int?>(null) }
  var showCommandPalette by remember { mutableStateOf(false) }
  var showCreateProject by remember { mutableStateOf(false) }
  var showStats by remember { mutableStateOf(false) }
  var showAcp by remember { mutableStateOf(false) }
  var showSchedules by remember { mutableStateOf(false) }
  var showBtw by remember { mutableStateOf(false) }
  var showGoal by remember { mutableStateOf(false) }
  var showSkills by remember { mutableStateOf(false) }
  var showModelDialog by remember { mutableStateOf(false) }
  var lightboxBitmap by remember { mutableStateOf<Bitmap?>(null) }
  var toolViewer by remember { mutableStateOf<Pair<String, String>?>(null) }
  var exportDialog by remember { mutableStateOf<Pair<String, String>?>(null) }

  var renameSessionTarget by remember { mutableStateOf<GajaeSessionSummary?>(null) }
  var renameProjectTarget by remember { mutableStateOf<GajaeProject?>(null) }
  var renameDraft by remember { mutableStateOf("") }
  var moveSessionTarget by remember { mutableStateOf<GajaeSessionSummary?>(null) }
  var permissionsProjectTarget by remember { mutableStateOf<GajaeProject?>(null) }
  var confirmDeleteSession by remember { mutableStateOf<GajaeSessionSummary?>(null) }
  var confirmDeleteProject by remember { mutableStateOf<GajaeProject?>(null) }

  var clientRef by remember { mutableStateOf<GajaeApiClient?>(null) }

  fun toast(msg: String) = Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()

  fun findSession(id: String): GajaeSessionSummary? {
    for (p in projects) p.sessions.firstOrNull { it.id == id }?.let { return it }
    archivedSessions.firstOrNull { it.id == id }?.let { return it }
    return null
  }

  fun activeSession(): GajaeSessionSummary? = activeSessionId?.let(::findSession)

  fun activeProject(): GajaeProject? {
    val active = activeSession()
    return projects.firstOrNull { it.id == active?.projectId } ?: projects.firstOrNull()
  }

  fun localTabs() = GajaeSessionTabsState(
    tabsBase?.revision ?: 0, sessionTabs.toList(),
    closedTabIds.distinct().filterNot { id -> sessionTabs.any { it.id == id } }.takeLast(300),
  )

  fun applyTabs(api: GajaeApiClient, state: GajaeSessionTabsState) {
    sessionTabs.clear()
    sessionTabs.addAll(state.tabs)
    closedTabIds.clear()
    closedTabIds.addAll(state.closed)
    val ids = state.tabs.map { it.id }
    if (activeSessionId !in ids) activeSessionId = ids.firstOrNull()
    ServerConnectionStore.saveOpenTabs(context, savedServer.origin, ids)
    api.subscribe(ids)
  }

  fun syncTabsToServer(retries: Int = 2) {
    val api = clientRef ?: return
    ServerConnectionStore.saveOpenTabs(context, savedServer.origin, sessionTabs.map { it.id })
    if (savingTabs || !tabPrefs.enabled || !tabPrefs.sync) return
    val state = localTabs()
    savingTabs = true
    api.saveSessionTabs(state) { res ->
      savingTabs = false
      val conflict = res.exceptionOrNull() as? SessionTabsConflict
      val remote = conflict?.current ?: res.getOrElse {
        errorText = it.message ?: "Could not save tabs."
        return@saveSessionTabs
      }
      val merged = mergeSessionTabs(if (conflict != null) tabsBase else state, localTabs(), remote)
      tabsBase = remote
      applyTabs(api, merged)
      if (merged != remote) {
        if (conflict == null) syncTabsToServer()
        else if (retries > 0) syncTabsToServer(retries - 1)
        else errorText = conflict.message
      }
    }
  }

  fun loadTabsFromServer(api: GajaeApiClient) {
    if (!tabPrefs.enabled || !tabPrefs.sync) return
    api.fetchSessionTabs { res ->
      res.onSuccess { state ->
        if (savingTabs || state.revision <= (tabsBase?.revision ?: -1)) return@onSuccess
        // A device joining keeps the shared tabs plus the session it is showing.
        val merged = if (tabsBase == null && state.revision > 0) {
          val showing = sessionTabs.firstOrNull { it.id == activeSessionId && state.tabs.none { tab -> tab.id == it.id } }
          state.copy(tabs = state.tabs + listOfNotNull(showing), closed = state.closed - setOfNotNull(showing?.id))
        }
          else mergeSessionTabs(tabsBase, localTabs(), state)
        tabsBase = state
        applyTabs(api, merged)
        if (merged != state) syncTabsToServer()
      }
    }
  }

  val pageOffsets = remember { mutableMapOf<String, Int>() }
  val pageRequests = remember { mutableMapOf<String, Long>() }
  fun loadMessages(sessionId: String, force: Boolean = false) {
    val api = clientRef ?: return
    if (!force && (pageOffsets.containsKey(sessionId) || loadingSession[sessionId] == true)) return
    val ticket = (pageRequests[sessionId] ?: 0L) + 1
    pageRequests[sessionId] = ticket
    loadingSession[sessionId] = true
    api.fetchMessagePage(sessionId, limit = 80, offset = 0) { res ->
      if (pageRequests[sessionId] != ticket) return@fetchMessagePage
      loadingSession[sessionId] = false
      res.onSuccess { page ->
        messagesBySession[sessionId] = page.messages.distinctBy { it.id }
        pageOffsets[sessionId] = page.nextOffset
        hasMoreBySession[sessionId] = page.hasMore
      }.onFailure { err -> errorText = err.message ?: "Failed to load messages." }
    }
    api.fetchContextPreview(sessionId) { res -> res.onSuccess { contextBySession[sessionId] = it } }
    api.fetchActiveModel(sessionId) { res ->
      res.onSuccess { m -> if (!m.isNullOrBlank()) modelBySession[sessionId] = m }
    }
  }

  fun loadMoreMessages(sessionId: String) {
    val api = clientRef ?: return
    if (loadingSession[sessionId] == true) return
    val offset = pageOffsets[sessionId] ?: return
    val ticket = pageRequests[sessionId]
    loadingSession[sessionId] = true
    api.fetchMessagePage(sessionId, limit = 80, offset = offset) { res ->
      if (pageRequests[sessionId] != ticket) return@fetchMessagePage
      loadingSession[sessionId] = false
      res.onSuccess { page ->
        val current = messagesBySession[sessionId].orEmpty()
        val seen = current.mapTo(mutableSetOf()) { it.id }
        messagesBySession[sessionId] = page.messages.filter { seen.add(it.id) } + current
        pageOffsets[sessionId] = page.nextOffset
        hasMoreBySession[sessionId] = page.hasMore && page.nextOffset > offset
      }.onFailure { errorText = it.message ?: "Failed to load older messages." }
    }
  }

  fun updateDraftForSession(sessionId: String?, value: String, immediate: Boolean = false) {
    draft = value
    val sid = sessionId ?: return
    if (sid.startsWith("draft-tab:")) return
    draftBySession[sid] = value
    draftDirtyBySession[sid] = true
    draftSaveJobs.remove(sid)?.cancel()
    draftSaveJobs[sid] = scope.launch {
      if (!immediate && value.isNotEmpty()) delay(400L)
      val api = clientRef ?: return@launch
      val targetText = draftBySession[sid].orEmpty()
      val baseRev = draftRevisionBySession[sid]
      api.saveSessionDraft(sid, targetText, baseRev) { res ->
        res.onSuccess { saved ->
          draftRevisionBySession[sid] = saved.revision
          if (draftBySession[sid].orEmpty() == targetText) {
            draftDirtyBySession[sid] = false
          }
        }.onFailure { err ->
          val msg = err.message.orEmpty()
          if (msg.startsWith("409:")) {
            runCatching { parseSessionDraft(msg.removePrefix("409:"), sid) }.onSuccess { current ->
              draftRevisionBySession[sid] = current.revision
              // Active local edit wins once with the refreshed server revision.
              if (draftDirtyBySession[sid] == true) {
                api.saveSessionDraft(sid, draftBySession[sid].orEmpty(), current.revision) { retryRes ->
                  retryRes.onSuccess { updated ->
                    draftRevisionBySession[sid] = updated.revision
                    if (draftBySession[sid].orEmpty() == updated.input) draftDirtyBySession[sid] = false
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  fun pullDraftForSession(sessionId: String?) {
    val sid = sessionId ?: return
    if (sid.startsWith("draft-tab:")) return
    val api = clientRef ?: return
    api.fetchSessionDraft(sid) { res ->
      res.onSuccess { remote ->
        val known = draftRevisionBySession[sid]
        if (known != null && remote.revision < known) return@onSuccess
        draftRevisionBySession[sid] = remote.revision
        if (remote.revision == 0) {
          val local = draftBySession[sid].orEmpty()
          if (local.isNotEmpty() && draftDirtyBySession[sid] != true) {
            updateDraftForSession(sid, local, immediate = false)
          }
          return@onSuccess
        }
        if (draftDirtyBySession[sid] != true) {
          val decoded = decodeServerDraftText(remote.input)
          draftBySession[sid] = decoded
          if (activeSessionId == sid) draft = decoded
        }
      }
    }
  }

  fun openSession(session: GajaeSessionSummary) {
    if (sessionTabs.none { it.id == session.id }) {
      sessionTabs.add(GajaeSessionTab(session.id, session.title, session.projectId))
      syncTabsToServer()
    }
    attentionSessions.remove(session.id)
    activeSessionId = session.id
    draft = draftBySession[session.id].orEmpty()
    pullDraftForSession(session.id)
    loadMessages(session.id)
    clientRef?.subscribe(sessionTabs.map { it.id })
    clientRef?.fetchCommands(session.projectId, session.id) { res ->
      res.onSuccess { cmds ->
        slashCommands.clear()
        slashCommands.addAll((BUILTIN_SLASH_COMMANDS + cmds).distinctBy { it.name })
      }
    }
    scope.launch { drawerState.close() }
  }

  fun refreshAll(api: GajaeApiClient) {
    loadingProjects = true
    api.fetchProjects { res ->
      loadingProjects = false
      res.onSuccess { list ->
        projects.clear()
        projects.addAll(list)
        if (sessionTabs.isEmpty() && (tabsBase?.revision ?: 0) == 0) {
          val savedIds = ServerConnectionStore.loadOpenTabs(context, savedServer.origin)
          val restored = savedIds.mapNotNull { id -> list.flatMap { it.sessions }.firstOrNull { it.id == id } }
          if (restored.isNotEmpty()) {
            sessionTabs.addAll(restored.map { GajaeSessionTab(it.id, it.title, it.projectId) })
            activeSessionId = restored.first().id
          } else {
            list.firstOrNull()?.sessions?.firstOrNull()?.let { first ->
              sessionTabs.add(GajaeSessionTab(first.id, first.title, first.projectId))
              activeSessionId = first.id
            }
          }
        }
        activeSessionId?.let {
          draft = draftBySession[it].orEmpty()
          pullDraftForSession(it)
          loadMessages(it)
        }
        api.subscribe(sessionTabs.map { it.id })
      }.onFailure { err ->
        if (err.message?.contains("401") == true) onRequireAuth()
        else errorText = err.message ?: "Failed to load projects."
      }
    }
    api.fetchArchivedProjects { res -> res.onSuccess { archivedProjects.clear(); archivedProjects.addAll(it) } }
    api.fetchArchivedSessions { res -> res.onSuccess { archivedSessions.clear(); archivedSessions.addAll(it) } }
    api.fetchProviderQuota { res -> res.onSuccess { quotas.clear(); quotas.addAll(it) } }
    api.fetchSchedules { res -> res.onSuccess { schedules.clear(); schedules.addAll(it) } }
    api.fetchSkills { res -> res.onSuccess { skills.clear(); skills.addAll(it) } }
    api.fetchRunningSessions { res ->
      res.onSuccess { set ->
        runningSessions.clear()
        set.forEach { runningSessions[it] = true }
      }
    }
  }

  fun echoUserMessage(sessionId: String, text: String, images: List<GajaeImageRef> = emptyList()) {
    messagesBySession[sessionId] = messagesBySession[sessionId].orEmpty() + GajaeChatMessage(
      id = "local-${System.nanoTime()}",
      sessionId = sessionId,
      kind = "text",
      role = "user",
      content = text,
      images = images,
    )
  }

  /** Starts a turn. False means nothing was sent and the caller must keep the message. */
  fun startTurn(sessionId: String, text: String, images: List<GajaeImageRef>): Boolean {
    val sent = connected && clientRef?.sendChat(
      sessionId, text, modelBySession[sessionId], effortBySession[sessionId], images,
    ) == true
    if (!sent) {
      toast("Not connected. Your message was kept.")
      return false
    }
    echoUserMessage(sessionId, text, images)
    runningSessions[sessionId] = true
    return true
  }

  fun sendQueued(sessionId: String, message: QueuedMessage) {
    if (startTurn(sessionId, message.content, message.images)) {
      queuedBySession[sessionId] = queuedBySession[sessionId].orEmpty().filterNot { it.id == message.id }
    }
  }

  // Image & generic file upload pickers
  val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
    val sid = activeSessionId ?: return@rememberLauncherForActivityResult
    if (uris.isEmpty()) return@rememberLauncherForActivityResult
    uploadingImages = true
    clientRef?.uploadImages(context, uris) { res ->
      uploadingImages = false
      res.onSuccess { uploaded ->
        pendingImagesBySession[sid] = pendingImagesBySession[sid].orEmpty() + uploaded
      }.onFailure { toast(it.message ?: "Image upload failed.") }
    }
  }

  val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
    val sid = activeSessionId ?: return@rememberLauncherForActivityResult
    if (uris.isEmpty()) return@rememberLauncherForActivityResult
    uploadingImages = true
    clientRef?.uploadFiles(context, uris) { res ->
      uploadingImages = false
      res.onSuccess { uploaded ->
        pendingImagesBySession[sid] = pendingImagesBySession[sid].orEmpty() + uploaded
      }.onFailure { toast(it.message ?: "File upload failed.") }
    }
  }

  val voiceLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    voiceRecording = false
    if (result.resultCode == Activity.RESULT_OK) {
      val spoken = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
      if (!spoken.isNullOrBlank()) {
        val next = if (draft.isBlank()) spoken else "$draft $spoken"
        updateDraftForSession(activeSessionId, next)
      }
    }
  }

  DisposableEffect(savedServer.origin) {
    val api = GajaeApiClient(savedServer, userAgent) { event ->
      when (event) {
        GajaeWsEvent.Connected -> {
          connected = true
          serverDraining = false
          activeSessionId?.takeIf { pageOffsets.containsKey(it) }?.let { loadMessages(it, force = true) }
          pullDraftForSession(activeSessionId)
        }
        is GajaeWsEvent.Disconnected -> connected = false
        GajaeWsEvent.ServerDraining -> serverDraining = true
        is GajaeWsEvent.UiPreferencesChanged -> uiPrefs = event.preferences
        is GajaeWsEvent.SessionTabsChanged -> {
          announcedTabsRevision = maxOf(announcedTabsRevision, event.revision)
        }
        is GajaeWsEvent.SessionDraftChanged -> {
          val known = draftRevisionBySession[event.sessionId]
          if (known == null || event.revision > known) {
            if (event.sessionId == activeSessionId || draftBySession.containsKey(event.sessionId)) {
              pullDraftForSession(event.sessionId)
            }
          }
        }
        is GajaeWsEvent.ChatSubscribed -> {
          runningSessions[event.sessionId] = event.isProcessing
          pendingPermissionsBySession[event.sessionId] = event.pendingPermissions
          if (event.resetReplay) {
            streamingBySession.remove(event.sessionId)
            thinkingBySession.remove(event.sessionId)
            loadMessages(event.sessionId, force = true)
          }
        }
        is GajaeWsEvent.StreamDelta -> {
          runningSessions[event.sessionId] = true
          streamingBySession[event.sessionId] = (streamingBySession[event.sessionId] ?: "") + event.delta
        }
        is GajaeWsEvent.ThinkingDelta -> {
          thinkingBySession[event.sessionId] = (thinkingBySession[event.sessionId] ?: "") + event.delta
        }
        is GajaeWsEvent.Status -> statusBySession[event.sessionId ?: activeSessionId ?: ""] = event.text
        is GajaeWsEvent.Message -> {
          val msg = event.message
          val current = messagesBySession[msg.sessionId].orEmpty()
          val index = current.indexOfFirst { it.id == msg.id }
          messagesBySession[msg.sessionId] = if (index < 0) current + msg
            else current.toMutableList().apply { set(index, msg) }
          if (msg.kind == "text" && msg.role == "assistant") streamingBySession.remove(msg.sessionId)
        }
        is GajaeWsEvent.Complete -> {
          val sid = event.sessionId
          runningSessions[sid] = false
          statusBySession.remove(sid)
          val streamed = streamingBySession.remove(sid)
          if (!streamed.isNullOrBlank()) {
            messagesBySession[sid] = messagesBySession[sid].orEmpty() + GajaeChatMessage(
              id = "stream-${System.nanoTime()}",
              sessionId = sid,
              kind = "text",
              role = "assistant",
              content = streamed,
            )
          }
          thinkingBySession.remove(sid)
          if (sid != activeSessionId && sid !in attentionSessions) attentionSessions.add(sid)
          val next = queuedBySession[sid].orEmpty().nextToSend()
          if (!event.aborted && next != null) sendQueued(sid, next)
          else clientRef?.let { loadMessages(sid, force = true) }
        }
        is GajaeWsEvent.ProtocolError -> errorText = event.message
        is GajaeWsEvent.PermissionRequest -> {
          val req = event.request
          val cur = pendingPermissionsBySession[req.sessionId].orEmpty()
          pendingPermissionsBySession[req.sessionId] = cur.filterNot { it.requestId == req.requestId } + req
          if (req.sessionId != activeSessionId && req.sessionId !in attentionSessions) attentionSessions.add(req.sessionId)
        }
        is GajaeWsEvent.PermissionCancelled -> {
          val sid = event.sessionId
          if (sid != null) {
            pendingPermissionsBySession[sid] = pendingPermissionsBySession[sid].orEmpty().filterNot { it.requestId == event.requestId }
          }
        }
        is GajaeWsEvent.PermissionAlwaysFailed -> toast(event.message)
        is GajaeWsEvent.ChatSteered -> {
          val queue = queuedBySession[event.sessionId].orEmpty()
          // The answer can arrive twice: once live and once after a reconnect.
          if (event.requestId != null && event.requestId in queue.pendingSteers()) {
            queuedBySession[event.sessionId] = queue.settleSteer(event.requestId, event.steered)
            if (event.steered) echoUserMessage(event.sessionId, event.content)
            else toast("The agent did not take it (${event.reason}). It is still queued.")
          }
        }
        is GajaeWsEvent.ChatGoal -> lastGoalResult = event
      }
    }
    api.pendingSteers = { queuedBySession[it].orEmpty().pendingSteers() }
    clientRef = api
    api.fetchAuthStatus { authRes ->
      authRes.onSuccess { status ->
        if (!status.signedIn && (status.oidcEnforced || status.localEnabled)) {
          onRequireAuth()
          return@onSuccess
        }
        api.fetchCurrentUser { u -> u.onSuccess { userInfo = it } }
        api.fetchUiPreferences { p -> p.onSuccess { uiPrefs = it } }
        api.fetchModels { m -> m.onSuccess { availableModels.clear(); availableModels.addAll(it) } }
        loadTabsFromServer(api)
        refreshAll(api)
        api.connectWebSocket()
      }.onFailure { err -> errorText = err.message ?: "Unable to connect to server." }
    }
    onDispose {
      api.close()
      clientRef = null
    }
  }

  LaunchedEffect(tabPrefs) { clientRef?.let(::loadTabsFromServer) }

  LaunchedEffect(announcedTabsRevision, savingTabs) {
    if (!savingTabs && announcedTabsRevision > (tabsBase?.revision ?: 0)) clientRef?.let(::loadTabsFromServer)
  }

  LaunchedEffect(activeSessionId) {
    draft = activeSessionId?.let { draftBySession[it] }.orEmpty()
    pullDraftForSession(activeSessionId)
    activeSessionId?.let { loadMessages(it) }
  }

  LaunchedEffect(incomingSessionId, projects.size) {
    val target = incomingSessionId ?: return@LaunchedEffect
    val found = findSession(target)
    if (found != null) {
      openSession(found)
      onConsumeIncomingSession()
    }
  }

  val listState = remember(activeSessionId) { LazyListState() }
  val activeMessages = activeSessionId?.let { messagesBySession[it] }.orEmpty()
  val activeStreaming = activeSessionId?.let { streamingBySession[it] }.orEmpty()
  val activeThinking = activeSessionId?.let { thinkingBySession[it] }.orEmpty()
  val activeStatus = activeSessionId?.let { statusBySession[it] }
  val activeRunning = activeSessionId?.let { runningSessions[it] } == true
  val activePermissions = activeSessionId?.let { pendingPermissionsBySession[it] }.orEmpty()
  val activeCtx = activeSessionId?.let { contextBySession[it] }

  var initialScroll by remember(activeSessionId) { mutableStateOf(true) }
  val isNearBottom by remember(listState) {
    derivedStateOf {
      val info = listState.layoutInfo
      val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: 0
      info.totalItemsCount <= 1 || lastVisible >= info.totalItemsCount - 3
    }
  }
  LaunchedEffect(activeMessages.size, activeStreaming.length, activeSessionId) {
    if ((initialScroll || isNearBottom) && (activeMessages.isNotEmpty() || activeStreaming.isNotBlank())) {
      listState.scrollToItem(listState.layoutInfo.totalItemsCount.coerceAtLeast(activeMessages.size))
      initialScroll = false
    }
  }

  fun performSend() {
    val api = clientRef ?: return
    val sid = activeSessionId ?: return
    val text = draft.trim()
    val imgs = pendingImagesBySession[sid].orEmpty()
    if (text.isBlank() && imgs.isEmpty()) return

    when {
      text == "/btw" -> { updateDraftForSession(sid, "", immediate = true); showBtw = true; return }
      text == "/goal" -> { updateDraftForSession(sid, "", immediate = true); showGoal = true; return }
      text == "/new" -> {
        updateDraftForSession(sid, "", immediate = true)
        activeProject()?.let { proj ->
          api.createSession(proj.id, proj.name, proj.fullPath, useWorktree = uiPrefs.defaultUseWorktree) { res ->
            res.onSuccess { created -> refreshAll(api); openSession(created) }
          }
        }
        return
      }
      text == "/clear" -> { updateDraftForSession(sid, "", immediate = true); return }
    }

    if (activeRunning) {
      queuedBySession[sid] = queuedBySession[sid].orEmpty() +
        QueuedMessage(java.util.UUID.randomUUID().toString(), text, imgs)
    } else if (!startTurn(sid, text, imgs)) return
    updateDraftForSession(sid, "", immediate = true)
    pendingImagesBySession[sid] = emptyList()
  }

  fun speakText(text: String) {
    val api = clientRef ?: return
    api.synthesizeSpeech(text) { res ->
      res.onSuccess { bytes ->
        runCatching {
          val file = File.createTempFile("gajae-tts-", ".mp3", context.cacheDir)
          file.writeBytes(bytes)
          MediaPlayer().apply {
            setDataSource(file.absolutePath)
            setOnCompletionListener { it.release(); file.delete() }
            prepare()
            start()
          }
        }.onFailure { toast("Playback failed: ${it.message}") }
      }.onFailure { toast("TTS unavailable: ${it.message}") }
    }
  }

  ModalNavigationDrawer(
    drawerState = drawerState,
    drawerContent = {
      GajaeSessionDrawer(
        serverOrigin = savedServer.origin,
        projects = projects,
        archivedProjects = archivedProjects,
        archivedSessions = archivedSessions,
        quotas = quotas,
        schedules = schedules,
        loadingProjects = loadingProjects,
        activeSessionId = activeSessionId,
        runningSessions = runningSessions,
        attentionSessions = attentionSessions.toSet(),
        defaultUseWorktree = uiPrefs.defaultUseWorktree,
        userLabel = userInfo?.name ?: userInfo?.email,
        onSelectSession = ::openSession,
        onCreateSession = { proj, useWt ->
          val api = clientRef ?: return@GajaeSessionDrawer
          if (useWt) {
            api.createWorktreeSession(proj.fullPath) { res ->
              res.onSuccess { newId ->
                refreshAll(api)
                openSession(GajaeSessionSummary(newId, "New session", proj.id, proj.name, "gjc", null))
              }.onFailure { toast(it.message ?: "Failed to create session.") }
            }
          } else {
            api.createSession(proj.id, proj.name, proj.fullPath, useWorktree = false) { res ->
              res.onSuccess { created ->
                refreshAll(api)
                openSession(created)
              }.onFailure { toast(it.message ?: "Failed to create session.") }
            }
          }
        },
        onQuickChat = {
          clientRef?.let { api ->
            api.createQuickChatSession { res ->
              res.onSuccess { session ->
                refreshAll(api)
                openSession(session)
              }.onFailure { toast(it.message ?: "Quick chat failed.") }
            }
          }
        },
        onNewProject = { scope.launch { drawerState.close() }; showCreateProject = true },
        onScratchWorkspace = {
          clientRef?.let { api ->
            api.startScratchWorkspace { res ->
              res.onSuccess { toast("Scratch workspace ready."); refreshAll(api) }
                .onFailure { toast(it.message ?: "Failed to open scratch.") }
            }
          }
        },
        onLoadMoreSessions = { proj ->
          clientRef?.fetchProjectSessionsPage(proj.id, limit = 20, offset = proj.sessions.size) { res ->
            res.onSuccess { (more, hasMore) ->
              val idx = projects.indexOfFirst { it.id == proj.id }
              if (idx >= 0) {
                val merged = (proj.sessions + more).distinctBy { it.id }
                projects[idx] = proj.copy(sessions = merged, hasMoreSessions = hasMore)
              }
            }
          }
        },
        onProjectAction = { proj, action ->
          val api = clientRef ?: return@GajaeSessionDrawer
          when (action) {
            "star" -> api.toggleProjectStar(proj.id) { refreshAll(api) }
            "rename" -> { renameProjectTarget = proj; renameDraft = proj.name }
            "permissions" -> permissionsProjectTarget = proj
            "archive" -> api.archiveProject(proj.id) { refreshAll(api) }
            "restore" -> api.restoreProject(proj.id) { refreshAll(api) }
            "delete" -> confirmDeleteProject = proj
          }
        },
        onSessionAction = { session, action ->
          val api = clientRef ?: return@GajaeSessionDrawer
          when (action) {
            "star" -> api.toggleSessionStar(session.id) { refreshAll(api) }
            "rename" -> { renameSessionTarget = session; renameDraft = session.title }
            "regen_title" -> api.regenerateSessionTitle(session.id) { res ->
              res.onSuccess { toast("Title updated."); refreshAll(api) }.onFailure { toast(it.message ?: "Failed.") }
            }
            "fork" -> api.forkSession(session.id) { res ->
              res.onSuccess { newId ->
                refreshAll(api)
                openSession(session.copy(id = newId, title = "${session.title} (fork)"))
              }.onFailure { toast(it.message ?: "Fork failed.") }
            }
            "move" -> moveSessionTarget = session
            "export" -> api.exportSession(session.id) { res ->
              res.onSuccess { exportDialog = session.title to it }.onFailure { toast(it.message ?: "Export failed.") }
            }
            "archive" -> api.archiveSession(session.id) { refreshAll(api) }
            "restore" -> api.restoreSession(session.id) { refreshAll(api) }
            "delete" -> confirmDeleteSession = session
          }
        },
        onArchiveIdle = { days ->
          clientRef?.let { api ->
            api.archiveIdleSessions(days) { res ->
              res.onSuccess { count -> toast("Archived $count idle sessions."); refreshAll(api) }
                .onFailure { toast(it.message ?: "Archiving idle sessions failed.") }
            }
          }
        },
        onRefresh = { clientRef?.let(::refreshAll) },
        onRefreshSchedules = {
          clientRef?.fetchSchedules { res -> res.onSuccess { schedules.clear(); schedules.addAll(it) } }
        },
        onScheduleAction = { task, action ->
          clientRef?.let { api ->
            api.scheduleAction(task.id, action) { res ->
              res.onSuccess {
                if (action == "delete") schedules.removeAll { it.id == task.id }
                api.fetchSchedules { list -> list.onSuccess { schedules.clear(); schedules.addAll(it) } }
              }.onFailure { toast(it.message ?: "Failed to $action schedule.") }
            }
          }
        },
        onOpenGit = { scope.launch { drawerState.close() }; agentSidebarTab = 0 },
        onOpenJobs = { scope.launch { drawerState.close() }; agentSidebarTab = 1 },
        onOpenStats = { scope.launch { drawerState.close() }; showStats = true },
        onOpenAcp = { scope.launch { drawerState.close() }; showAcp = true },
        onOpenSchedules = { scope.launch { drawerState.close() }; showSchedules = true },
        onOpenCommandPalette = { scope.launch { drawerState.close() }; showCommandPalette = true },
        onOpenSettings = { scope.launch { drawerState.close() }; showSettings = true },
      )
    },
  ) {
    Box(modifier = Modifier.fillMaxSize().background(palette.background)) {
      Column(modifier = Modifier.fillMaxSize().statusBarsPadding()) {
        val shownSession = activeSession()
        val tabsBar: @Composable () -> Unit = {
          GajaeSessionTabsBar(
            tabs = sessionTabs,
            projectLabel = { id -> projects.firstOrNull { it.id == id }?.name ?: id },
            activeSessionId = activeSessionId,
            runningSessions = runningSessions,
            attentionSessions = attentionSessions.toSet(),
            onSelectTab = { tab ->
              val found = findSession(tab.id)
                ?: GajaeSessionSummary(tab.id, tab.title, tab.project, tab.project, "gjc", null)
              openSession(found)
            },
            onCloseTab = { id ->
              val idx = sessionTabs.indexOfFirst { it.id == id }
              if (idx >= 0) {
                sessionTabs.removeAt(idx)
                closedTabIds.add(id)
                if (activeSessionId == id) activeSessionId = sessionTabs.lastOrNull()?.id
                syncTabsToServer()
              }
            },
            onCloseOtherTabs = { keepId ->
              closedTabIds.addAll(sessionTabs.filter { it.id != keepId && !it.pinned }.map { it.id })
              sessionTabs.removeAll { it.id != keepId && !it.pinned }
              activeSessionId = keepId
              syncTabsToServer()
            },
            onTogglePin = { id ->
              val idx = sessionTabs.indexOfFirst { it.id == id }
              if (idx >= 0) {
                val t = sessionTabs[idx]
                sessionTabs[idx] = t.copy(pinned = !t.pinned)
                syncTabsToServer()
              }
            },
            onReorderTabs = { from, to ->
              if (from in sessionTabs.indices && to in sessionTabs.indices) {
                val item = sessionTabs.removeAt(from)
                sessionTabs.add(to, item)
                syncTabsToServer()
              }
            },
            onNewTab = {
              val proj = activeProject() ?: return@GajaeSessionTabsBar
              clientRef?.let { api ->
                api.createSession(proj.id, proj.name, proj.fullPath, useWorktree = uiPrefs.defaultUseWorktree) { res ->
                  res.onSuccess { created ->
                    refreshAll(api)
                    openSession(created)
                  }
                }
              }
            },
          )
        }
        ChatHeader(
          connected = connected,
          density = toolDensity,
          onOpenMenu = { scope.launch { drawerState.open() } },
          onCycleDensity = { changeToolDensity(toolDensity.next()) },
          onOpenPanel = { agentSidebarTab = 0 },
        ) {
          if (tabPrefs.enabled) tabsBar()
          else ChatTitle(
            title = activeSessionId?.let { id -> shownSession?.title ?: sessionTabs.firstOrNull { it.id == id }?.title ?: "New Session" },
            project = if (shownSession?.projectId == "quick") "" else activeProject()?.name.orEmpty(),
            provider = shownSession?.provider,
            onRename = { shownSession?.let { renameSessionTarget = it; renameDraft = it.title } },
          )
        }
        errorText?.let { err ->
          Box(modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)) {
            GajaeErrorBanner(err) { errorText = null }
          }
        }

        // Messages list
        LazyColumn(
          state = listState,
          modifier = Modifier.weight(1f).fillMaxWidth(),
          contentPadding = PaddingValues(16.dp),
          verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.Bottom),
        ) {
          val sid = activeSessionId
          if (sid == null) {
            item {
              Box(Modifier.fillParentMaxHeight(), contentAlignment = Alignment.Center) {
                GajaeEmptyState(
                  title = "Gajae Code",
                  subtitle = "Ready to help with your project.",
                )
              }
            }
          } else {
            if (hasMoreBySession[sid] == true) {
              item(key = "load-more") {
                Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                  TextButton(enabled = loadingSession[sid] != true, onClick = { loadMoreMessages(sid) }) {
                    Text("Load older messages", color = palette.primary, fontSize = 12.sp)
                  }
                }
              }
            }
            if (loadingSession[sid] == true && activeMessages.isEmpty()) {
              item(key = "loading") { GajaeLoadingRow("Loading transcript…") }
            } else if (activeMessages.isEmpty() && !activeRunning && activeStreaming.isBlank() && activeThinking.isBlank()) {
              item(key = "empty-session") {
                Box(Modifier.fillParentMaxHeight(), contentAlignment = Alignment.Center) {
                  GajaeEmptyState(
                    title = "Gajae Code",
                    subtitle = "This session has no messages yet.",
                  )
                }
              }
            }
            items(activeMessages, key = { it.id }) { msg ->
              MessageRow(
                message = msg,
                serverOrigin = savedServer.origin,
                api = clientRef,
                showImagePreviews = uiPrefs.showImagePreviews,
                toolDensity = toolDensity,
                sessionProvider = shownSession?.provider,
                onImageClick = { bmp -> lightboxBitmap = bmp },
                onBranchFromMessage = { entryId ->
                  clientRef?.let { api ->
                    api.branchSessionFromEntry(sid, entryId) { res ->
                      res.onSuccess { newId ->
                        refreshAll(api)
                        openSession(GajaeSessionSummary(newId, "Branched session", activeProject()?.id ?: "", activeProject()?.name ?: "", "gjc", null))
                      }.onFailure { toast(it.message ?: "Branch failed.") }
                    }
                  }
                },
                onSpeakMessage = ::speakText,
                onInspectFullToolResult = { m ->
                  val tid = m.toolId ?: return@MessageRow
                  clientRef?.fetchToolResultFull(sid, tid) { res ->
                    res.onSuccess { full -> toolViewer = (m.toolName ?: "Tool output") to full }
                      .onFailure { toast(it.message ?: "Failed to load output.") }
                  }
                },
              )
            }
            if (activeRunning || activeStreaming.isNotBlank() || activeThinking.isNotBlank()) {
              item(key = "live") {
                LiveAssistantBubble(activeStreaming, activeThinking, activeStatus)
              }
            }
            items(activePermissions, key = { "perm-${it.requestId}" }) { req ->
              PermissionApprovalCard(req) { allow, always ->
                clientRef?.respondPermission(req.requestId, allow, always)
                pendingPermissionsBySession[sid] = pendingPermissionsBySession[sid].orEmpty().filterNot { it.requestId == req.requestId }
              }
            }
          }
        }

        // Composer
        val activeModelVal = activeSessionId?.let { modelBySession[it] }
        val activeEffortVal = activeSessionId?.let { effortBySession[it] }
        val modelLabel = buildString {
          append(availableModels.firstOrNull { it.value == activeModelVal }?.label ?: activeModelVal ?: "Model")
          if (!activeEffortVal.isNullOrBlank()) append(" · ").append(activeEffortVal)
        }
        ChatComposer(
          draft = draft,
          onDraftChange = { updateDraftForSession(activeSessionId, it) },
          activeSessionId = activeSessionId,
          isRunning = activeRunning,
          queuedMessages = activeSessionId?.let { queuedBySession[it] }.orEmpty(),
          onRemoveQueued = { message ->
            val sid = activeSessionId ?: return@ChatComposer
            queuedBySession[sid] = queuedBySession[sid].orEmpty().filterNot { it.id == message.id }
          },
          onSteerQueued = { message ->
            val sid = activeSessionId ?: return@ChatComposer
            val requestId = java.util.UUID.randomUUID().toString()
            if (connected && clientRef?.sendSteer(sid, message.content, requestId) == true) {
              queuedBySession[sid] = queuedBySession[sid].orEmpty()
                .map { if (it.id == message.id) it.copy(steerRequestId = requestId) else it }
            } else toast("Not connected. Your message is still queued.")
          },
          onSendQueued = { message -> activeSessionId?.let { sendQueued(it, message) } },
          pendingImages = activeSessionId?.let { pendingImagesBySession[it] }.orEmpty(),
          uploadingImages = uploadingImages,
          onPickImages = { imagePicker.launch("image/*") },
          onPickFiles = { filePicker.launch("*/*") },
          onRemoveImage = { idx ->
            val sid = activeSessionId ?: return@ChatComposer
            pendingImagesBySession[sid] = pendingImagesBySession[sid].orEmpty().filterIndexed { i, _ -> i != idx }
          },
          voiceEnabled = uiPrefs.voiceEnabled,
          voiceRecording = voiceRecording,
          onToggleVoice = {
            voiceRecording = true
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
              putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            }
            runCatching { voiceLauncher.launch(intent) }.onFailure {
              voiceRecording = false
              toast("Speech recognition unavailable.")
            }
          },
          slashCommands = slashCommands,
          onPickCommand = { cmd -> updateDraftForSession(activeSessionId, "$cmd ") },
          modelLabel = modelLabel,
          contextPercent = activeCtx?.percent,
          onOpenModelPicker = { showModelDialog = true },
          permissionMode = permissionMode,
          onCyclePermissionMode = {
            val next = when (permissionMode) {
              "bypass" -> "default"
              "default" -> "ask"
              else -> "bypass"
            }
            permissionMode = next
            activeProject()?.let { proj ->
              clientRef?.updateProjectPermissionMode(proj.id, next) { toast("Permission mode: $next") }
            }
          },
          toolDensity = toolDensity,
          onCycleToolDensity = { changeToolDensity(toolDensity.next()) },
          onOpenSkills = { showSkills = true },
          onOpenGoal = { showGoal = true },
          onOpenBtw = { showBtw = true },
          onOpenSchedule = { showSchedules = true },
          onSend = ::performSend,
          onAbort = { activeSessionId?.let { clientRef?.abortSession(it) } },
        )
      }

      if (serverDraining) {
        ServerDrainingOverlay(onRetry = { clientRef?.connectWebSocket() })
      }
    }
  }

  // ---- Modals & Full-Screen Ported Screens ----

  lightboxBitmap?.let { bmp ->
    ImageLightboxDialog(bitmap = bmp, onDismiss = { lightboxBitmap = null })
  }

  toolViewer?.let { (title, content) ->
    ToolResultViewerDialog(title, content) { toolViewer = null }
  }

  exportDialog?.let { (title, content) ->
    ExportTextDialog(title, content) { exportDialog = null }
  }

  if (showSettings) {
    SettingsFullScreenDialog(
      server = savedServer,
      userInfo = userInfo,
      userAgent = userAgent,
      api = clientRef,
      themeMode = themeMode,
      onThemeModeChange = onThemeModeChange,
      uiPrefs = uiPrefs,
      onUpdateUiPref = { key, value ->
        clientRef?.updateUiPreferences(mapOf(key to value)) { res ->
          res.onSuccess { uiPrefs = it }.onFailure { toast(it.message ?: "Failed to save preference.") }
        }
      },
      tabPreferences = tabPrefs,
      onTabPreferencesChange = {
        tabPrefs = it
        ServerConnectionStore.saveTabPreferences(context, it)
      },
      toolDensity = toolDensity,
      onToolDensityChange = ::changeToolDensity,
      fontSize = fontSize,
      onFontSizeChange = {
        fontSize = it
        ServerConnectionStore.saveFontSize(context, it)
      },
      projectSortOrder = projectSortOrder,
      onProjectSortOrderChange = {
        projectSortOrder = it
        ServerConnectionStore.saveProjectSortOrder(context, it)
      },
      onSwitchServer = { showSettings = false; onSwitchServer() },
      onSignOut = {
        showSettings = false
        clientRef?.logout { ServerConnectionStore.clearCookies(savedServer.origin); onRequireAuth() }
      },
      onOpenWebView = { showSettings = false; onOpenWebView() },
      onDismiss = { showSettings = false },
    )
  }

  agentSidebarTab?.let { initTab ->
    clientRef?.let { api ->
      AgentSidebarFullScreenDialog(
        initialTab = initTab,
        project = activeProject(),
        activeSession = activeSession(),
        activeModel = activeSessionId?.let { modelBySession[it] },
        serverOrigin = savedServer.origin,
        api = api,
        onDismiss = { agentSidebarTab = null },
      )
    }
  }

  if (showCommandPalette) {
    clientRef?.let { api ->
      CommandPaletteDialog(
        api = api,
        projects = projects,
        activeProject = activeProject(),
        onSelectSession = ::openSession,
        onSelectSearchHit = { hit ->
          openSession(GajaeSessionSummary(hit.sessionId, hit.title, hit.projectId, hit.projectName, hit.provider, null))
        },
        onQuickAction = { act ->
          when (act) {
            "new_session" -> activeProject()?.let { p ->
              api.createSession(p.id, p.name, p.fullPath, useWorktree = uiPrefs.defaultUseWorktree) { res ->
                res.onSuccess { created -> refreshAll(api); openSession(created) }
              }
            }
            "quick_chat" -> api.createQuickChatSession { res ->
              res.onSuccess { session -> refreshAll(api); openSession(session) }
                .onFailure { toast(it.message ?: "Quick chat failed.") }
            }
            "new_project" -> showCreateProject = true
            "scratch" -> api.startScratchWorkspace { refreshAll(api) }
            "git" -> agentSidebarTab = 0
            "jobs" -> agentSidebarTab = 1
            "stats" -> showStats = true
            "acp" -> showAcp = true
            "btw" -> showBtw = true
            "settings" -> showSettings = true
          }
        },
        onDismiss = { showCommandPalette = false },
      )
    }
  }

  if (showCreateProject) {
    clientRef?.let { api ->
      CreateProjectWizardDialog(
        api = api,
        onCreated = { showCreateProject = false; refreshAll(api) },
        onDismiss = { showCreateProject = false },
      )
    }
  }

  if (showStats) {
    clientRef?.let { api -> StatsFullScreenDialog(api) { showStats = false } }
  }

  if (showAcp) {
    clientRef?.let { api ->
      AcpFullScreenDialog(activeProject()?.fullPath ?: "/workspace", api) { showAcp = false }
    }
  }

  if (showSchedules) {
    clientRef?.let { api ->
      SchedulesDialog(
        schedules = schedules,
        activeSessionId = activeSessionId,
        activeModel = activeSessionId?.let { modelBySession[it] }.orEmpty(),
        activeEffort = activeSessionId?.let { effortBySession[it] } ?: "medium",
        api = api,
        onRefresh = { api.fetchSchedules { res -> res.onSuccess { schedules.clear(); schedules.addAll(it) } } },
        onDismiss = { showSchedules = false },
      )
    }
  }

  if (showBtw) {
    val sid = activeSessionId
    val api = clientRef
    if (sid != null && api != null) {
      BtwPanelDialog(sid, api) { showBtw = false }
    } else showBtw = false
  }

  if (showGoal) {
    val sid = activeSessionId
    val api = clientRef
    val projectId = activeSession()?.projectId ?: sessionTabs.firstOrNull { it.id == sid }?.project
    if (sid != null && api != null && projectId != null) {
      GoalControlDialog(sid, projectId, lastGoalResult, api) { showGoal = false }
    } else showGoal = false
  }

  if (showSkills) {
    SkillPickerDialog(
      skills = skills,
      onPick = { sk -> updateDraftForSession(activeSessionId, "/skill:${sk.name} " + draft) },
      onDismiss = { showSkills = false },
    )
  }

  if (showModelDialog) {
    val sid = activeSessionId
    ModelAndEffortPickerDialog(
      models = availableModels,
      selectedModel = sid?.let { modelBySession[it] },
      selectedEffort = sid?.let { effortBySession[it] },
      onSelect = { model, effort ->
        if (sid != null) {
          modelBySession[sid] = model
          if (effort != null) effortBySession[sid] = effort
          clientRef?.changeActiveModel(sid, model) { }
        }
      },
      onReload = {
        clientRef?.reloadModels { res ->
          res.onSuccess { availableModels.clear(); availableModels.addAll(it); toast("Models reloaded.") }
        }
      },
      onDismiss = { showModelDialog = false },
    )
  }

  renameSessionTarget?.let { s ->
    AlertDialog(
      onDismissRequest = { renameSessionTarget = null },
      title = { Text("Rename session") },
      text = {
        OutlinedTextField(value = renameDraft, onValueChange = { renameDraft = it }, singleLine = true, modifier = Modifier.fillMaxWidth())
      },
      confirmButton = {
        Button(onClick = {
          val api = clientRef ?: return@Button
          api.renameSession(s.id, renameDraft) { res ->
            res.onSuccess { renameSessionTarget = null; refreshAll(api) }.onFailure { toast(it.message ?: "Rename failed.") }
          }
        }) { Text("Save") }
      },
      dismissButton = { TextButton(onClick = { renameSessionTarget = null }) { Text("Cancel") } },
    )
  }

  renameProjectTarget?.let { p ->
    AlertDialog(
      onDismissRequest = { renameProjectTarget = null },
      title = { Text("Rename project") },
      text = {
        OutlinedTextField(value = renameDraft, onValueChange = { renameDraft = it }, singleLine = true, modifier = Modifier.fillMaxWidth())
      },
      confirmButton = {
        Button(onClick = {
          val api = clientRef ?: return@Button
          api.renameProject(p.id, renameDraft) { res ->
            res.onSuccess { renameProjectTarget = null; refreshAll(api) }.onFailure { toast(it.message ?: "Rename failed.") }
          }
        }) { Text("Save") }
      },
      dismissButton = { TextButton(onClick = { renameProjectTarget = null }) { Text("Cancel") } },
    )
  }

  moveSessionTarget?.let { s ->
    clientRef?.let { api ->
      MoveSessionDialog(s, projects, api, onMoved = { moveSessionTarget = null; refreshAll(api) }) {
        moveSessionTarget = null
      }
    }
  }

  permissionsProjectTarget?.let { p ->
    clientRef?.let { api -> ProjectPermissionsDialog(p, api) { permissionsProjectTarget = null } }
  }

  confirmDeleteSession?.let { s ->
    GajaeConfirmDialog(
      title = "Delete session permanently?",
      body = "Deletes \"${s.title}\" and cannot be undone.",
      confirmLabel = "Delete",
      destructive = true,
      onConfirm = {
        confirmDeleteSession = null
        clientRef?.let { api ->
          api.deleteSession(s.id, force = true) {
            sessionTabs.removeAll { it.id == s.id }
            if (activeSessionId == s.id) activeSessionId = sessionTabs.lastOrNull()?.id
            refreshAll(api)
          }
        }
      },
      onDismiss = { confirmDeleteSession = null },
    )
  }

  confirmDeleteProject?.let { p ->
    GajaeConfirmDialog(
      title = "Delete project?",
      body = "Removes \"${p.name}\" from the project list (files on disk are kept).",
      confirmLabel = "Delete",
      destructive = true,
      onConfirm = {
        confirmDeleteProject = null
        clientRef?.let { api -> api.deleteProject(p.id, deleteFiles = false) { refreshAll(api) } }
      },
      onDismiss = { confirmDeleteProject = null },
    )
  }
}
