package com.gajae.mobile

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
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
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.core.app.NotificationManagerCompat
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

private val BUILTIN_SLASH_COMMANDS = listOf(
  GajaeSlashCommand("/new", "Start a new session"),
  GajaeSlashCommand("/compact", "Compact conversation context"),
  GajaeSlashCommand("/clear", "Clear current draft/context"),
  GajaeSlashCommand("/move", "Move session to another workspace"),
  GajaeSlashCommand("/help", "Show available commands"),
)

/**
 * Full native Jetpack Compose Android client for Gajae.
 * Hosts onboarding/auth, sessions, streaming chat, images, voice, models,
 * permission approvals, Git status/diff/commit, Jobs, Settings, phone control,
 * and ADB tunnel controls — with MainActivity (WebView) kept as a fallback.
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

  // Complete OIDC PKCE callback whenever the browser tab redirects back to the app.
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

  val projects = remember { mutableStateListOf<GajaeProject>() }
  val tabs = remember { mutableStateListOf<GajaeSessionSummary>() }
  var activeSessionId by remember { mutableStateOf<String?>(null) }
  val messagesBySession = remember { mutableStateMapOf<String, List<GajaeChatMessage>>() }
  val loadingSession = remember { mutableStateMapOf<String, Boolean>() }
  val streamingBySession = remember { mutableStateMapOf<String, String>() }
  val thinkingBySession = remember { mutableStateMapOf<String, String>() }
  val runningSessions = remember { mutableStateMapOf<String, Boolean>() }
  val queuedBySession = remember { mutableStateMapOf<String, List<String>>() }
  val statusBySession = remember { mutableStateMapOf<String, String>() }
  val pendingImagesBySession = remember { mutableStateMapOf<String, List<GajaeImageRef>>() }
  var uploadingImages by remember { mutableStateOf(false) }
  val slashCommands = remember { mutableStateListOf<GajaeSlashCommand>().apply { addAll(BUILTIN_SLASH_COMMANDS) } }

  var draft by remember { mutableStateOf("") }
  var showSettings by remember { mutableStateOf(false) }
  var showGit by remember { mutableStateOf(false) }
  var showJobs by remember { mutableStateOf(false) }
  var lightboxBitmap by remember { mutableStateOf<Bitmap?>(null) }

  var managingSession by remember { mutableStateOf<GajaeSessionSummary?>(null) }
  var renameDraft by remember { mutableStateOf("") }
  var sessionActionBusy by remember { mutableStateOf(false) }
  var sessionActionError by remember { mutableStateOf<String?>(null) }

  val availableModels = remember { mutableStateListOf<GajaeModelOption>() }
  val modelBySession = remember { mutableStateMapOf<String, String>() }
  val effortBySession = remember { mutableStateMapOf<String, String>() }
  var showModelDialog by remember { mutableStateOf(false) }
  var loadingModels by remember { mutableStateOf(false) }
  val pendingPermissionsBySession = remember { mutableStateMapOf<String, List<GajaePermissionRequest>>() }

  var clientRef by remember { mutableStateOf<GajaeApiClient?>(null) }

  fun persistTabs() {
    ServerConnectionStore.saveOpenTabs(context, savedServer.origin, tabs.map { it.id })
  }

  fun findSession(id: String): GajaeSessionSummary? {
    for (p in projects) {
      p.sessions.firstOrNull { it.id == id }?.let { return it }
    }
    return null
  }

  fun activeProject(): GajaeProject? {
    val active = tabs.firstOrNull { it.id == activeSessionId }
    return projects.firstOrNull { it.id == active?.projectId } ?: projects.firstOrNull()
  }

  fun loadMessages(sessionId: String, force: Boolean = false) {
    val api = clientRef ?: return
    if (!force && messagesBySession.containsKey(sessionId)) return
    loadingSession[sessionId] = true
    api.fetchMessages(sessionId, includeImages = uiPrefs.showImagePreviews) { res ->
      loadingSession[sessionId] = false
      res.onSuccess { list -> messagesBySession[sessionId] = list }
        .onFailure { err -> errorText = err.message ?: "Failed to load messages." }
    }
  }

  fun selectSession(summary: GajaeSessionSummary) {
    if (tabs.none { it.id == summary.id }) {
      tabs.add(summary)
      persistTabs()
    }
    activeSessionId = summary.id
    clientRef?.subscribe(tabs.map { it.id })
    loadMessages(summary.id)
    if (!modelBySession.containsKey(summary.id)) {
      clientRef?.fetchActiveModel(summary.id) { res ->
        res.getOrNull()?.let { modelBySession[summary.id] = it }
      }
    }
  }

  fun closeTab(id: String) {
    val idx = tabs.indexOfFirst { it.id == id }
    if (idx < 0) return
    tabs.removeAt(idx)
    persistTabs()
    if (activeSessionId == id) {
      activeSessionId = tabs.getOrNull((idx - 1).coerceAtLeast(0))?.id
      activeSessionId?.let { loadMessages(it) }
    }
    clientRef?.subscribe(tabs.map { it.id })
  }

  fun sendMessageNow(sessionId: String, text: String, images: List<GajaeImageRef> = emptyList()) {
    val api = clientRef ?: return
    val clean = text.trim()
    if (clean.isEmpty() && images.isEmpty()) return
    val optimistic = GajaeChatMessage(
      id = "local-${System.nanoTime()}",
      sessionId = sessionId,
      kind = "text",
      role = "user",
      content = clean,
      images = images,
    )
    messagesBySession[sessionId] = (messagesBySession[sessionId] ?: emptyList()) + optimistic
    runningSessions[sessionId] = true
    streamingBySession[sessionId] = ""
    thinkingBySession[sessionId] = ""
    errorText = null
    if (!api.sendChat(sessionId, clean, modelBySession[sessionId], effortBySession[sessionId], images)) {
      errorText = "Not connected to server yet. Message kept in queue."
      runningSessions[sessionId] = false
      queuedBySession[sessionId] = listOf(clean) + (queuedBySession[sessionId] ?: emptyList())
    }
  }

  fun refreshProjectsAndRunning(api: GajaeApiClient) {
    loadingProjects = true
    api.fetchProjects { res ->
      loadingProjects = false
      res.onSuccess { list ->
        serverDraining = false
        projects.clear()
        projects.addAll(list)
        if (tabs.isEmpty()) {
          val savedIds = ServerConnectionStore.loadOpenTabs(context, savedServer.origin)
          savedIds.forEach { sid -> findSession(sid)?.let(tabs::add) }
          if (tabs.isEmpty()) {
            list.firstNotNullOfOrNull { it.sessions.firstOrNull { s -> !s.archived } }?.let(tabs::add)
          }
          persistTabs()
        }
        val target = incomingSessionId?.let(::findSession)
          ?: activeSessionId?.let { id -> tabs.firstOrNull { it.id == id } }
          ?: tabs.firstOrNull()
        target?.let {
          selectSession(it)
          if (incomingSessionId != null) onConsumeIncomingSession()
        }
      }.onFailure { err ->
        val msg = err.message.orEmpty()
        if (msg.contains("HTTP 401") || msg.contains("HTTP 403")) {
          onRequireAuth()
        } else {
          errorText = msg.ifBlank { "Failed to load projects." }
        }
      }
    }
    api.fetchRunningSessions { res ->
      res.onSuccess { running ->
        runningSessions.clear()
        running.forEach { runningSessions[it] = true }
      }
    }
  }

  fun handleCreateSession(project: GajaeProject, useWorktree: Boolean) {
    val api = clientRef ?: return
    sessionActionBusy = true
    api.createSession(project.id, project.name, project.path, useWorktree = useWorktree) { res ->
      sessionActionBusy = false
      res.onSuccess { created ->
        val pIdx = projects.indexOfFirst { it.id == project.id }
        if (pIdx >= 0) {
          val current = projects[pIdx]
          projects[pIdx] = current.copy(sessions = listOf(created) + current.sessions)
        }
        selectSession(created)
        scope.launch { drawerState.close() }
      }.onFailure { err ->
        errorText = err.message ?: "Failed to create session."
      }
    }
  }

  // Image picker launcher
  val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
    val sid = activeSessionId ?: return@rememberLauncherForActivityResult
    val api = clientRef ?: return@rememberLauncherForActivityResult
    if (uris.isEmpty()) return@rememberLauncherForActivityResult
    uploadingImages = true
    api.uploadImages(context, uris) { res ->
      uploadingImages = false
      res.onSuccess { uploaded ->
        pendingImagesBySession[sid] = (pendingImagesBySession[sid] ?: emptyList()) + uploaded
      }.onFailure { err ->
        errorText = err.message ?: "Failed to upload image."
      }
    }
  }

  // Android native speech recognizer launcher
  val voiceLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    if (result.resultCode == Activity.RESULT_OK) {
      val spoken = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
      if (!spoken.isNullOrBlank()) {
        draft = if (draft.isBlank()) spoken else "$draft $spoken"
      }
    }
  }

  DisposableEffect(savedServer.origin, savedServer.certificate) {
    val api = GajaeApiClient(savedServer, userAgent) { event ->
      when (event) {
        GajaeWsEvent.Connected -> {
          connected = true
          serverDraining = false
          errorText = null
          if (tabs.isNotEmpty()) {
            clientRef?.subscribe(tabs.map { it.id })
          }
          clientRef?.fetchRunningSessions { res ->
            res.onSuccess { active ->
              runningSessions.clear()
              active.forEach { runningSessions[it] = true }
            }
          }
        }
        is GajaeWsEvent.Disconnected -> {
          connected = false
        }
        GajaeWsEvent.ServerDraining -> {
          serverDraining = true
          connected = false
        }
        is GajaeWsEvent.UiPreferencesChanged -> {
          uiPrefs = event.preferences
        }
        is GajaeWsEvent.StreamDelta -> {
          runningSessions[event.sessionId] = true
          streamingBySession[event.sessionId] = (streamingBySession[event.sessionId] ?: "") + event.delta
        }
        is GajaeWsEvent.ThinkingDelta -> {
          thinkingBySession[event.sessionId] = (thinkingBySession[event.sessionId] ?: "") + event.delta
        }
        is GajaeWsEvent.Message -> {
          val sid = event.message.sessionId
          val existing = messagesBySession[sid] ?: emptyList()
          if (event.message.kind == "text" && event.message.role == "assistant") {
            streamingBySession[sid] = ""
          }
          val withoutDup = if (event.message.role == "user") {
            existing.filterNot {
              it.id.startsWith("local-") && it.content == event.message.content
            }
          } else existing
          messagesBySession[sid] = withoutDup + event.message
        }
        is GajaeWsEvent.Complete -> {
          val sid = event.sessionId
          runningSessions[sid] = false
          streamingBySession.remove(sid)
          thinkingBySession.remove(sid)
          statusBySession.remove(sid)
          pendingPermissionsBySession.remove(sid)
          loadMessages(sid, force = true)
          val queue = queuedBySession[sid].orEmpty()
          if (!event.aborted && queue.isNotEmpty()) {
            val next = queue.first()
            queuedBySession[sid] = queue.drop(1)
            sendMessageNow(sid, next)
          }
        }
        is GajaeWsEvent.PermissionRequest -> {
          val req = event.request
          val existing = pendingPermissionsBySession[req.sessionId] ?: emptyList()
          if (existing.none { it.requestId == req.requestId }) {
            pendingPermissionsBySession[req.sessionId] = existing + req
          }
        }
        is GajaeWsEvent.PermissionCancelled -> {
          val sid = event.sessionId
          if (sid != null) {
            pendingPermissionsBySession[sid] = (pendingPermissionsBySession[sid] ?: emptyList())
              .filterNot { it.requestId == event.requestId }
          } else {
            pendingPermissionsBySession.keys.toList().forEach { key ->
              pendingPermissionsBySession[key] = (pendingPermissionsBySession[key] ?: emptyList())
                .filterNot { it.requestId == event.requestId }
            }
          }
        }
        is GajaeWsEvent.ProtocolError -> {
          errorText = event.message
          event.sessionId?.let { runningSessions[it] = false }
        }
        is GajaeWsEvent.Status -> {
          val sid = event.sessionId ?: activeSessionId
          if (sid != null) statusBySession[sid] = event.text
        }
      }
    }
    clientRef = api
    api.connectWebSocket()
    refreshProjectsAndRunning(api)
    api.fetchCurrentUser { res -> res.onSuccess { userInfo = it } }
    api.fetchUiPreferences { res -> res.onSuccess { uiPrefs = it } }
    api.fetchModels { res -> res.onSuccess { availableModels.clear(); availableModels.addAll(it) } }
    api.fetchCommands { res ->
      res.onSuccess { serverCmds ->
        val merged = (BUILTIN_SLASH_COMMANDS + serverCmds).distinctBy { it.name.lowercase() }
        slashCommands.clear()
        slashCommands.addAll(merged)
      }
    }
    onDispose {
      api.close()
      clientRef = null
    }
  }

  LaunchedEffect(incomingSessionId, projects.size) {
    val sid = incomingSessionId ?: return@LaunchedEffect
    findSession(sid)?.let {
      selectSession(it)
      onConsumeIncomingSession()
    }
  }

  val activeMessages = activeSessionId?.let { messagesBySession[it] }.orEmpty()
  val activeStream = activeSessionId?.let { streamingBySession[it] }.orEmpty()
  val activeThinking = activeSessionId?.let { thinkingBySession[it] }.orEmpty()
  val activeStatus = activeSessionId?.let { statusBySession[it] }
  val isRunning = activeSessionId?.let { runningSessions[it] == true } ?: false
  val activeQueued = activeSessionId?.let { queuedBySession[it] }.orEmpty()
  val activePendingImages = activeSessionId?.let { pendingImagesBySession[it] }.orEmpty()
  val activePermissions = activeSessionId?.let { pendingPermissionsBySession[it] }.orEmpty()
  val listState = rememberLazyListState()
  val nearBottom by remember {
    derivedStateOf {
      val info = listState.layoutInfo
      val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: 0
      lastVisible >= info.totalItemsCount - 3
    }
  }

  LaunchedEffect(activeSessionId, activeMessages.size, activeStream.length) {
    val total = listState.layoutInfo.totalItemsCount
    if (total > 0 && (nearBottom || activeMessages.size <= 2)) {
      listState.scrollToItem((total - 1).coerceAtLeast(0))
    }
  }

  Box(modifier = Modifier.fillMaxSize()) {
    ModalNavigationDrawer(
      drawerState = drawerState,
      drawerContent = {
        GajaeSessionDrawer(
          serverOrigin = savedServer.origin,
          projects = projects,
          loadingProjects = loadingProjects,
          activeSessionId = activeSessionId,
          runningSessions = runningSessions,
          defaultUseWorktree = uiPrefs.defaultUseWorktree,
          onSelectSession = { s ->
            selectSession(s)
            scope.launch { drawerState.close() }
          },
          onCreateSession = { p, wt -> handleCreateSession(p, wt) },
          onManageSession = { s ->
            managingSession = s
            renameDraft = s.title
            sessionActionError = null
          },
          onRefresh = { clientRef?.let(::refreshProjectsAndRunning) },
          onOpenGit = {
            scope.launch { drawerState.close() }
            showGit = true
          },
          onOpenJobs = {
            scope.launch { drawerState.close() }
            showJobs = true
          },
          onOpenSettings = {
            scope.launch { drawerState.close() }
            showSettings = true
          },
        )
      },
    ) {
      Column(
        modifier = Modifier
          .fillMaxSize()
          .background(palette.background),
      ) {
        // Top header bar
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(palette.sidebar)
            .statusBarsPadding()
            .padding(horizontal = 8.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          TextButton(onClick = { scope.launch { drawerState.open() } }) {
            Text("Menu", color = palette.foreground, fontSize = 13.sp, fontWeight = FontWeight.Medium)
          }
          Box(
            modifier = Modifier
              .size(8.dp)
              .clip(CircleShape)
              .background(if (connected) palette.success else palette.destructive),
          )
          Text(
            text = tabs.firstOrNull { it.id == activeSessionId }?.title ?: "Gajae",
            color = palette.foreground,
            fontSize = 15.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          TextButton(onClick = { showSettings = true }) {
            Text("Settings", color = palette.primary, fontSize = 12.sp)
          }
        }
        HorizontalDivider(color = palette.border)

        if (tabs.isNotEmpty()) {
          SessionTabBar(
            tabs = tabs,
            activeId = activeSessionId,
            running = runningSessions,
            onSelect = ::selectSession,
            onClose = ::closeTab,
            onReorder = { from, to ->
              if (from != to && from in tabs.indices && to in tabs.indices) {
                val moved = tabs.removeAt(from)
                tabs.add(to, moved)
                persistTabs()
              }
            },
          )
          HorizontalDivider(color = palette.border)
        }

        if (!errorText.isNullOrBlank()) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .background(palette.destructive.copy(alpha = 0.12f))
              .padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(errorText!!, color = palette.destructive, fontSize = 12.sp, modifier = Modifier.weight(1f))
            Text(
              "×",
              color = palette.destructive,
              fontSize = 16.sp,
              modifier = Modifier
                .clickable { errorText = null }
                .padding(horizontal = 6.dp),
            )
          }
        }

        // Message list
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
          when {
            activeSessionId == null -> {
              Column(
                modifier = Modifier.fillMaxSize().padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
              ) {
                Text("Select or create a session", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                Spacer(Modifier.height(12.dp))
                Button(
                  onClick = { scope.launch { drawerState.open() } },
                  colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
                ) {
                  Text("Browse sessions")
                }
              }
            }
            loadingSession[activeSessionId] == true && activeMessages.isEmpty() -> {
              Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = palette.primary)
              }
            }
            else -> {
              LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                items(activeMessages, key = { it.id }) { msg ->
                  MessageRow(
                    message = msg,
                    serverOrigin = savedServer.origin,
                    api = clientRef,
                    showImagePreviews = uiPrefs.showImagePreviews,
                    onImageClick = { lightboxBitmap = it },
                  )
                }
                if (isRunning || activeStream.isNotBlank() || activeThinking.isNotBlank()) {
                  item(key = "live-assistant") {
                    LiveAssistantBubble(
                      text = activeStream,
                      thinking = activeThinking,
                      status = activeStatus,
                    )
                  }
                }
                items(activePermissions, key = { "perm-${it.requestId}" }) { req ->
                  PermissionApprovalCard(
                    request = req,
                    onRespond = { allow, always ->
                      clientRef?.respondPermission(req.requestId, allow, always)
                      val sid = req.sessionId
                      pendingPermissionsBySession[sid] = (pendingPermissionsBySession[sid] ?: emptyList())
                        .filterNot { it.requestId == req.requestId }
                    },
                  )
                }
              }
            }
          }
        }

        // Composer
        val activeModelValue = activeSessionId?.let { modelBySession[it] }
        val activeModelLabel = availableModels.firstOrNull { it.value == activeModelValue }?.label
          ?: activeModelValue?.substringAfterLast('/')
          ?: "Model"
        val activeEffort = activeSessionId?.let { effortBySession[it] }
        val modelChipLabel = if (!activeEffort.isNullOrBlank()) "$activeModelLabel · $activeEffort" else activeModelLabel

        ChatComposer(
          draft = draft,
          onDraftChange = { draft = it },
          activeSessionId = activeSessionId,
          isRunning = isRunning,
          queuedMessages = activeQueued,
          onRemoveQueued = { idx ->
            val sid = activeSessionId ?: return@ChatComposer
            val list = queuedBySession[sid].orEmpty().toMutableList()
            if (idx in list.indices) {
              list.removeAt(idx)
              queuedBySession[sid] = list
            }
          },
          pendingImages = activePendingImages,
          uploadingImages = uploadingImages,
          onPickImages = { imagePicker.launch(arrayOf("image/*")) },
          onRemoveImage = { idx ->
            val sid = activeSessionId ?: return@ChatComposer
            val list = pendingImagesBySession[sid].orEmpty().toMutableList()
            if (idx in list.indices) {
              list.removeAt(idx)
              pendingImagesBySession[sid] = list
            }
          },
          voiceEnabled = uiPrefs.voiceEnabled,
          voiceRecording = false,
          onToggleVoice = {
            runCatching {
              val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak your message…")
              }
              voiceLauncher.launch(intent)
            }.onFailure {
              Toast.makeText(context, "Speech recognition unavailable on this device.", Toast.LENGTH_SHORT).show()
            }
          },
          slashCommands = slashCommands,
          onPickCommand = { cmd -> draft = "$cmd " },
          modelLabel = modelChipLabel,
          onOpenModelPicker = {
            showModelDialog = true
            if (availableModels.isEmpty() && !loadingModels) {
              loadingModels = true
              clientRef?.fetchModels { res ->
                loadingModels = false
                res.onSuccess {
                  availableModels.clear()
                  availableModels.addAll(it)
                }
              }
            }
          },
          onSend = {
            val sid = activeSessionId ?: return@ChatComposer
            val text = draft
            val images = pendingImagesBySession[sid].orEmpty()
            if (text.trim() == "/new") {
              draft = ""
              activeProject()?.let { handleCreateSession(it, uiPrefs.defaultUseWorktree) }
              return@ChatComposer
            }
            draft = ""
            pendingImagesBySession.remove(sid)
            if (isRunning && images.isEmpty()) {
              queuedBySession[sid] = (queuedBySession[sid] ?: emptyList()) + text.trim()
            } else {
              sendMessageNow(sid, text, images)
            }
          },
          onAbort = {
            activeSessionId?.let { clientRef?.abortSession(it) }
          },
        )
      }
    }

    if (serverDraining) {
      ServerDrainingOverlay(onRetry = {
        clientRef?.connectWebSocket()
        clientRef?.let(::refreshProjectsAndRunning)
      })
    }
  }

  // Full-screen lightbox
  lightboxBitmap?.let { bmp ->
    ImageLightboxDialog(bitmap = bmp, onDismiss = { lightboxBitmap = null })
  }

  // Settings full-screen dialog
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
        uiPrefs = when (key) {
          "defaultUseWorktree" -> uiPrefs.copy(defaultUseWorktree = value)
          "showImagePreviews" -> uiPrefs.copy(showImagePreviews = value)
          "voiceEnabled" -> uiPrefs.copy(voiceEnabled = value)
          "voiceStreaming" -> uiPrefs.copy(voiceStreaming = value)
          else -> uiPrefs
        }
        clientRef?.updateUiPreferences(mapOf(key to value)) { res ->
          res.onSuccess { uiPrefs = it }.onFailure { errorText = it.message }
        }
      },
      onSwitchServer = {
        showSettings = false
        ServerConnectionStore.clear(context)
        onSwitchServer()
      },
      onSignOut = {
        showSettings = false
        clientRef?.logout { onRequireAuth() }
      },
      onOpenWebView = {
        showSettings = false
        onOpenWebView()
      },
      onDismiss = { showSettings = false },
    )
  }

  // Git full-screen dialog
  if (showGit) {
    val proj = activeProject()
    val api = clientRef
    if (proj != null && api != null) {
      GitStatusFullScreenDialog(project = proj, api = api, onDismiss = { showGit = false })
    } else {
      showGit = false
    }
  }

  // Jobs full-screen dialog
  if (showJobs) {
    val api = clientRef
    if (api != null) {
      JobsFullScreenDialog(
        projects = projects,
        activeProject = activeProject(),
        api = api,
        onDismiss = { showJobs = false },
      )
    } else {
      showJobs = false
    }
  }

  // Model & effort picker dialog
  if (showModelDialog && activeSessionId != null) {
    val sid = activeSessionId!!
    val currentModelValue = modelBySession[sid]
    val selectedOption = availableModels.firstOrNull { it.value == currentModelValue }
    val currentEffort = effortBySession[sid]
    AlertDialog(
      onDismissRequest = { showModelDialog = false },
      containerColor = palette.card,
      title = { Text("Model & Effort", color = palette.foreground, fontWeight = FontWeight.SemiBold) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          if (selectedOption != null && selectedOption.effortValues.isNotEmpty()) {
            Text("Effort", color = palette.mutedForeground, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
            LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
              items(selectedOption.effortValues, key = { it }) { eff ->
                val active = (currentEffort ?: selectedOption.effortDefault) == eff
                Surface(
                  color = if (active) palette.primary else palette.muted,
                  shape = RoundedCornerShape(999.dp),
                  modifier = Modifier.clickable { effortBySession[sid] = eff },
                ) {
                  Text(
                    eff,
                    color = if (active) palette.primaryForeground else palette.foreground,
                    fontSize = 11.sp,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                  )
                }
              }
            }
            HorizontalDivider(color = palette.border)
          }
          if (loadingModels && availableModels.isEmpty()) {
            Box(modifier = Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
              CircularProgressIndicator(color = palette.primary)
            }
          } else {
            LazyColumn(modifier = Modifier.fillMaxWidth().height(260.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
              items(availableModels, key = { it.value }) { option ->
                val active = option.value == currentModelValue
                Surface(
                  color = if (active) palette.primary.copy(alpha = 0.14f) else palette.card,
                  shape = RoundedCornerShape(8.dp),
                  modifier = Modifier
                    .fillMaxWidth()
                    .clickable {
                      modelBySession[sid] = option.value
                      effortBySession[sid] = option.effortDefault.orEmpty()
                      clientRef?.changeActiveModel(sid, option.value) { res ->
                        res.onFailure { errorText = it.message }
                      }
                      showModelDialog = false
                    },
                ) {
                  Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                    Text(
                      option.label,
                      color = if (active) palette.primary else palette.foreground,
                      fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                      fontSize = 13.sp,
                    )
                    option.group?.let { g ->
                      Text(g, color = palette.mutedForeground, fontSize = 10.sp)
                    }
                  }
                }
              }
            }
          }
        }
      },
      confirmButton = {
        TextButton(onClick = { showModelDialog = false }) { Text("Close", color = palette.primary) }
      },
    )
  }

  // Session manage dialog (rename / archive / delete)
  managingSession?.let { target ->
    AlertDialog(
      onDismissRequest = { if (!sessionActionBusy) managingSession = null },
      containerColor = palette.card,
      title = { Text("Manage session", color = palette.foreground, fontWeight = FontWeight.SemiBold) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          OutlinedTextField(
            value = renameDraft,
            onValueChange = { renameDraft = it },
            label = { Text("Session title") },
            singleLine = true,
            enabled = !sessionActionBusy,
            modifier = Modifier.fillMaxWidth(),
          )
          sessionActionError?.let {
            Text(it, color = palette.destructive, fontSize = 12.sp)
          }
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            OutlinedButton(
              onClick = {
                sessionActionBusy = true
                clientRef?.archiveSession(target.id) { res ->
                  sessionActionBusy = false
                  res.onSuccess {
                    closeTab(target.id)
                    managingSession = null
                    clientRef?.let(::refreshProjectsAndRunning)
                  }.onFailure { sessionActionError = it.message }
                }
              },
              enabled = !sessionActionBusy,
              modifier = Modifier.weight(1f),
            ) {
              Text("Archive", color = palette.foreground, fontSize = 12.sp)
            }
            OutlinedButton(
              onClick = {
                sessionActionBusy = true
                clientRef?.deleteSession(target.id) { res ->
                  sessionActionBusy = false
                  res.onSuccess {
                    closeTab(target.id)
                    managingSession = null
                    clientRef?.let(::refreshProjectsAndRunning)
                  }.onFailure { sessionActionError = it.message }
                }
              },
              enabled = !sessionActionBusy,
              modifier = Modifier.weight(1f),
            ) {
              Text("Delete", color = palette.destructive, fontSize = 12.sp)
            }
          }
        }
      },
      confirmButton = {
        Button(
          onClick = {
            sessionActionBusy = true
            clientRef?.renameSession(target.id, renameDraft) { res ->
              sessionActionBusy = false
              res.onSuccess {
                val updated = renameDraft.trim()
                val tIdx = tabs.indexOfFirst { it.id == target.id }
                if (tIdx >= 0) tabs[tIdx] = tabs[tIdx].copy(title = updated)
                managingSession = null
                clientRef?.let(::refreshProjectsAndRunning)
              }.onFailure { sessionActionError = it.message }
            }
          },
          enabled = !sessionActionBusy && renameDraft.isNotBlank(),
          colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
        ) {
          Text("Save")
        }
      },
      dismissButton = {
        TextButton(onClick = { managingSession = null }, enabled = !sessionActionBusy) {
          Text("Cancel", color = palette.mutedForeground)
        }
      },
    )
  }
}

@Composable
private fun SessionTabBar(
  tabs: List<GajaeSessionSummary>,
  activeId: String?,
  running: Map<String, Boolean>,
  onSelect: (GajaeSessionSummary) -> Unit,
  onClose: (String) -> Unit,
  onReorder: (Int, Int) -> Unit,
) {
  val palette = GajaeTheme.palette
  val density = LocalDensity.current
  val dragStepPx = with(density) { 120.dp.toPx() }
  var draggedIndex by remember { mutableIntStateOf(-1) }
  var dragOffsetX by remember { mutableFloatStateOf(0f) }

  LazyRow(
    modifier = Modifier
      .fillMaxWidth()
      .background(palette.sidebar)
      .padding(horizontal = 8.dp, vertical = 6.dp),
    horizontalArrangement = Arrangement.spacedBy(6.dp),
    userScrollEnabled = draggedIndex == -1,
  ) {
    itemsIndexed(tabs, key = { _, item -> item.id }) { index, tab ->
      val isSelected = tab.id == activeId
      val isRunning = running[tab.id] == true
      val isDragging = draggedIndex == index

      Surface(
        color = if (isSelected) palette.card else palette.muted,
        shape = RoundedCornerShape(999.dp),
        modifier = Modifier
          .zIndex(if (isDragging) 1f else 0f)
          .offset { IntOffset(if (isDragging) dragOffsetX.roundToInt() else 0, 0) }
          .then(if (isDragging) Modifier.shadow(4.dp, RoundedCornerShape(999.dp)) else Modifier)
          .border(1.dp, if (isSelected) palette.primary else palette.border, RoundedCornerShape(999.dp))
          .pointerInput(tabs.size, index) {
            detectDragGesturesAfterLongPress(
              onDragStart = {
                draggedIndex = index
                dragOffsetX = 0f
              },
              onDrag = { change, dragAmount ->
                change.consume()
                dragOffsetX += dragAmount.x
                if (dragOffsetX > dragStepPx && draggedIndex < tabs.lastIndex) {
                  onReorder(draggedIndex, draggedIndex + 1)
                  draggedIndex += 1
                  dragOffsetX -= dragStepPx
                } else if (dragOffsetX < -dragStepPx && draggedIndex > 0) {
                  onReorder(draggedIndex, draggedIndex - 1)
                  draggedIndex -= 1
                  dragOffsetX += dragStepPx
                }
              },
              onDragEnd = {
                draggedIndex = -1
                dragOffsetX = 0f
              },
              onDragCancel = {
                draggedIndex = -1
                dragOffsetX = 0f
              },
            )
          }
          .clickable { onSelect(tab) },
      ) {
        Row(
          modifier = Modifier.padding(start = 10.dp, end = 6.dp, top = 5.dp, bottom = 5.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
          if (isRunning) {
            Box(
              modifier = Modifier
                .size(6.dp)
                .clip(CircleShape)
                .background(palette.success),
            )
          }
          Text(
            text = tab.title,
            color = palette.foreground,
            fontSize = 12.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 140.dp),
          )
          Text(
            text = "×",
            color = palette.mutedForeground,
            fontSize = 14.sp,
            modifier = Modifier
              .clickable { onClose(tab.id) }
              .padding(horizontal = 3.dp),
          )
        }
      }
    }
  }
}
