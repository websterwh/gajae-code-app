package com.gajae.mobile

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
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
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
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
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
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
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

/**
 * Native Jetpack Compose chat shell wired to the real Gajae server REST + WebSocket APIs.
 * Runs alongside the WebView app so users can switch between both at any time.
 */
class NativeChatActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val initialSessionId = validSessionId(intent?.getStringExtra(EXTRA_SESSION_ID))
    setContent {
      GajaeComposeTheme {
        NativeChatRoot(
          initialSessionId = initialSessionId,
          onOpenWebView = {
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
            finish()
          },
        )
      }
    }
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
private fun NativeChatRoot(
  initialSessionId: String?,
  onOpenWebView: () -> Unit,
) {
  val context = LocalContext.current
  val palette = GajaeTheme.palette
  val savedServer = remember { ServerConnectionStore.load(context) }

  if (savedServer == null) {
    Surface(modifier = Modifier.fillMaxSize(), color = palette.background) {
      Column(
        modifier = Modifier
          .fillMaxSize()
          .statusBarsPadding()
          .padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        Text("No server connected yet", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 18.sp)
        Spacer(Modifier.height(8.dp))
        Text(
          "Connect and sign in once in the main app, then open Native Chat again.",
          color = palette.mutedForeground,
          fontSize = 14.sp,
        )
        Spacer(Modifier.height(20.dp))
        Button(
          onClick = onOpenWebView,
          colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
        ) {
          Text("Open Gajae")
        }
      }
    }
    return
  }

  var connected by remember { mutableStateOf(false) }
  var loadingProjects by remember { mutableStateOf(true) }
  var errorText by remember { mutableStateOf<String?>(null) }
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
  var draft by remember { mutableStateOf("") }
  var showAdbDialog by remember { mutableStateOf(false) }
  var adbStatus by remember { mutableStateOf<GajaeAdbTunnelStatus?>(null) }
  var adbBusy by remember { mutableStateOf(false) }
  var adbError by remember { mutableStateOf<String?>(null) }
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

  fun loadMessages(sessionId: String, force: Boolean = false) {
    val api = clientRef ?: return
    if (!force && messagesBySession.containsKey(sessionId)) return
    loadingSession[sessionId] = true
    api.fetchMessages(sessionId) { res ->
      loadingSession[sessionId] = false
      res.onSuccess { list ->
        messagesBySession[sessionId] = list
      }.onFailure { err ->
        errorText = err.message ?: "Failed to load messages."
      }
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

  fun sendMessageNow(sessionId: String, text: String) {
    val api = clientRef ?: return
    val clean = text.trim()
    if (clean.isEmpty()) return
    val optimistic = GajaeChatMessage(
      id = "local-${System.nanoTime()}",
      sessionId = sessionId,
      kind = "text",
      role = "user",
      content = clean,
    )
    messagesBySession[sessionId] = (messagesBySession[sessionId] ?: emptyList()) + optimistic
    runningSessions[sessionId] = true
    streamingBySession[sessionId] = ""
    thinkingBySession[sessionId] = ""
    errorText = null
    if (!api.sendChat(sessionId, clean, modelBySession[sessionId], effortBySession[sessionId])) {
      errorText = "Not connected to server yet. Message kept in queue."
      runningSessions[sessionId] = false
      queuedBySession[sessionId] = listOf(clean) + (queuedBySession[sessionId] ?: emptyList())
    }
  }

  fun refreshProjects(api: GajaeApiClient) {
    loadingProjects = true
    errorText = null
    api.fetchProjects { res ->
      loadingProjects = false
      res.onSuccess { fetched ->
        projects.clear()
        projects.addAll(fetched)

        if (tabs.isEmpty()) {
          val savedIds = ServerConnectionStore.loadOpenTabs(context, savedServer.origin)
          val restored = savedIds.mapNotNull(::findSession)
          if (restored.isNotEmpty()) {
            tabs.addAll(restored)
          } else {
            val first = initialSessionId?.let(::findSession)
              ?: fetched.firstOrNull { it.sessions.isNotEmpty() }?.sessions?.firstOrNull()
            if (first != null) tabs.add(first)
          }
          persistTabs()
        } else {
          // Refresh titles for open tabs.
          for (i in tabs.indices) {
            findSession(tabs[i].id)?.let { updated -> tabs[i] = updated }
          }
        }

        val target = initialSessionId?.takeIf { findSession(it) != null }
          ?: activeSessionId?.takeIf { id -> tabs.any { it.id == id } }
          ?: tabs.firstOrNull()?.id
        if (target != null) {
          findSession(target)?.let { summary ->
            if (tabs.none { it.id == summary.id }) tabs.add(summary)
          }
          activeSessionId = target
          api.subscribe(tabs.map { it.id })
          loadMessages(target)
          if (!modelBySession.containsKey(target)) {
            api.fetchActiveModel(target) { mRes ->
              mRes.getOrNull()?.let { modelBySession[target] = it }
            }
          }
        }
      }.onFailure { err ->
        errorText = err.message ?: "Failed to load projects."
      }
    }
    if (availableModels.isEmpty() && !loadingModels) {
      loadingModels = true
      api.fetchModels { res ->
        loadingModels = false
        res.onSuccess { list ->
          availableModels.clear()
          availableModels.addAll(list)
        }
      }
    }
    api.fetchRunningSessions { res ->
      res.onSuccess { ids ->
        ids.forEach { runningSessions[it] = true }
        runningSessions.keys.toList().forEach { id ->
          if (id !in ids && streamingBySession[id].isNullOrEmpty()) {
            runningSessions[id] = false
          }
        }
      }
    }
  }

  DisposableEffect(savedServer.origin, savedServer.certificate) {
    val api = GajaeApiClient(
      server = savedServer,
      userAgent = "GajaeMobile/${BuildConfig.VERSION_NAME}",
      onEvent = { event ->
        when (event) {
          is GajaeWsEvent.Connected -> {
            connected = true
            errorText = null
          }
          is GajaeWsEvent.Disconnected -> {
            connected = false
          }
          is GajaeWsEvent.StreamDelta -> {
            runningSessions[event.sessionId] = true
            streamingBySession[event.sessionId] = (streamingBySession[event.sessionId] ?: "") + event.delta
          }
          is GajaeWsEvent.ThinkingDelta -> {
            runningSessions[event.sessionId] = true
            thinkingBySession[event.sessionId] = (thinkingBySession[event.sessionId] ?: "") + event.delta
          }
          is GajaeWsEvent.Message -> {
            val msg = event.message
            val list = messagesBySession[msg.sessionId] ?: emptyList()
            if (list.none { it.id == msg.id }) {
              messagesBySession[msg.sessionId] = list + msg
            }
            if (msg.kind == "text" && msg.role == "assistant") {
              streamingBySession[msg.sessionId] = ""
            }
          }
          is GajaeWsEvent.Complete -> {
            val sid = event.sessionId
            val streamed = streamingBySession.remove(sid).orEmpty()
            thinkingBySession.remove(sid)
            statusBySession.remove(sid)
            if (streamed.isNotBlank()) {
              val existing = messagesBySession[sid] ?: emptyList()
              if (existing.lastOrNull()?.role != "assistant" || existing.lastOrNull()?.content != streamed) {
                messagesBySession[sid] = existing + GajaeChatMessage(
                  id = "stream-final-${System.nanoTime()}",
                  sessionId = sid,
                  kind = "text",
                  role = "assistant",
                  content = streamed,
                )
              }
            }
            runningSessions[sid] = false
            val nextQueue = queuedBySession[sid].orEmpty()
            if (!event.aborted && nextQueue.isNotEmpty()) {
              val first = nextQueue.first()
              queuedBySession[sid] = nextQueue.drop(1)
              sendMessageNow(sid, first)
            } else {
              loadMessages(sid, force = true)
            }
          }
          is GajaeWsEvent.ProtocolError -> {
            errorText = event.message
            event.sessionId?.let { runningSessions[it] = false }
          }
          is GajaeWsEvent.Status -> {
            event.sessionId?.let { statusBySession[it] = event.text }
          }
          is GajaeWsEvent.PermissionRequest -> {
            val req = event.request
            val current = pendingPermissionsBySession[req.sessionId].orEmpty()
            if (current.none { it.requestId == req.requestId }) {
              pendingPermissionsBySession[req.sessionId] = current + req
            }
            runningSessions[req.sessionId] = true
          }
          is GajaeWsEvent.PermissionCancelled -> {
            val sid = event.sessionId
            if (sid != null) {
              pendingPermissionsBySession[sid] = pendingPermissionsBySession[sid]
                .orEmpty()
                .filterNot { it.requestId == event.requestId }
            } else {
              pendingPermissionsBySession.keys.toList().forEach { key ->
                pendingPermissionsBySession[key] = pendingPermissionsBySession[key]
                  .orEmpty()
                  .filterNot { it.requestId == event.requestId }
              }
            }
          }
        }
      },
    )
    clientRef = api
    api.connectWebSocket()
    refreshProjects(api)
    onDispose {
      api.close()
      clientRef = null
    }
  }

  val drawerState = rememberDrawerState(DrawerValue.Closed)
  val scope = rememberCoroutineScope()
  val activeId = activeSessionId
  val activeTab = tabs.firstOrNull { it.id == activeId }
  val activeMessages = activeId?.let { messagesBySession[it] }.orEmpty()
  val activeStream = activeId?.let { streamingBySession[it] }.orEmpty()
  val activeThinking = activeId?.let { thinkingBySession[it] }.orEmpty()
  val activeRunning = activeId?.let { runningSessions[it] == true } == true
  val activeQueue = activeId?.let { queuedBySession[it] }.orEmpty()
  val activeStatus = activeId?.let { statusBySession[it] }
  val activePermissions = activeId?.let { pendingPermissionsBySession[it] }.orEmpty()
  val activeModelId = activeId?.let { modelBySession[it] }
  val activeModelOption = availableModels.firstOrNull { it.value == activeModelId }
  val activeEffort = activeId?.let { effortBySession[it] } ?: activeModelOption?.effortDefault ?: "default"
  val listState = rememberLazyListState()

  val isNearBottom by remember {
    derivedStateOf {
      val info = listState.layoutInfo
      val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: 0
      info.totalItemsCount <= 1 || lastVisible >= info.totalItemsCount - 3
    }
  }

  LaunchedEffect(activeId, activeMessages.size, activeStream.length / 40) {
    val total = activeMessages.size + (if (activeStream.isNotEmpty() || activeRunning) 1 else 0)
    if (total > 0 && isNearBottom) {
      listState.animateScrollToItem(total - 1)
    }
  }

  ModalNavigationDrawer(
    drawerState = drawerState,
    drawerContent = {
      ModalDrawerSheet(
        drawerContainerColor = palette.sidebar,
        drawerContentColor = palette.foreground,
        modifier = Modifier.width(300.dp),
      ) {
        Column(modifier = Modifier.fillMaxHeight().statusBarsPadding()) {
          Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
          ) {
            Text("Sessions", fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = palette.foreground)
            TextButton(onClick = { clientRef?.let(::refreshProjects) }) {
              Text("Refresh", color = palette.primary, fontSize = 13.sp)
            }
          }
          HorizontalDivider(color = palette.border)
          if (loadingProjects && projects.isEmpty()) {
            Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
              CircularProgressIndicator(color = palette.primary, modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
            }
          } else {
            LazyColumn(
              modifier = Modifier.weight(1f),
              contentPadding = PaddingValues(vertical = 8.dp),
            ) {
              projects.forEach { project ->
                item(key = "header-${project.id}") {
                  Row(
                    modifier = Modifier
                      .fillMaxWidth()
                      .padding(start = 16.dp, end = 6.dp, top = 6.dp, bottom = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Text(
                      project.name,
                      fontSize = 12.sp,
                      fontWeight = FontWeight.SemiBold,
                      color = palette.mutedForeground,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                      modifier = Modifier.weight(1f),
                    )
                    TextButton(
                      onClick = {
                        val api = clientRef ?: return@TextButton
                        api.createSession(
                          projectId = project.id,
                          projectName = project.name,
                          projectPath = project.path,
                        ) { res ->
                          res.onSuccess { created ->
                            val idx = projects.indexOfFirst { it.id == project.id }
                            if (idx >= 0) {
                              val existing = projects[idx]
                              projects[idx] = existing.copy(sessions = listOf(created) + existing.sessions)
                            }
                            selectSession(created)
                            scope.launch { drawerState.close() }
                          }.onFailure { err ->
                            errorText = err.message ?: "Failed to create session."
                          }
                        }
                      },
                      contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    ) {
                      Text("+", color = palette.primary, fontSize = 16.sp, fontWeight = FontWeight.Medium)
                    }
                  }
                }
                items(project.sessions, key = { "s-${it.id}" }) { session ->
                  val selected = session.id == activeId
                  val running = runningSessions[session.id] == true
                  Row(
                    modifier = Modifier
                      .fillMaxWidth()
                      .padding(horizontal = 8.dp, vertical = 2.dp)
                      .clip(RoundedCornerShape(8.dp))
                      .background(if (selected) palette.muted else palette.sidebar)
                      .clickable {
                        selectSession(session)
                        scope.launch { drawerState.close() }
                      }
                      .padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    if (running) {
                      Box(
                        modifier = Modifier
                          .size(7.dp)
                          .clip(CircleShape)
                          .background(palette.primary)
                      )
                      Spacer(Modifier.width(8.dp))
                    }
                    Text(
                      session.title,
                      color = if (selected) palette.foreground else palette.foreground.copy(alpha = 0.85f),
                      fontSize = 14.sp,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                      modifier = Modifier.weight(1f),
                    )
                    TextButton(
                      onClick = {
                        managingSession = session
                        renameDraft = session.title
                        sessionActionError = null
                      },
                      contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                    ) {
                      Text("⋯", color = palette.mutedForeground, fontSize = 15.sp)
                    }
                  }
                }
              }
            }
          }
          HorizontalDivider(color = palette.border)
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .navigationBarsPadding()
              .padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              savedServer.origin.removePrefix("https://").removePrefix("http://"),
              color = palette.mutedForeground,
              fontSize = 11.sp,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
            TextButton(onClick = {
              showAdbDialog = true
              adbError = null
              clientRef?.fetchAdbTunnelStatus { res ->
                res.onSuccess { adbStatus = it }.onFailure { adbError = it.message }
              }
            }) {
              Text("ADB", color = palette.foreground, fontSize = 13.sp)
            }
            TextButton(onClick = onOpenWebView) {
              Text("WebView", color = palette.primary, fontSize = 13.sp)
            }
          }
        }
      }
    },
  ) {
    Scaffold(
      containerColor = palette.background,
      topBar = {
        Surface(color = palette.sidebar, shadowElevation = 0.dp) {
          Column(modifier = Modifier.fillMaxWidth().statusBarsPadding()) {
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .height(48.dp)
                .padding(horizontal = 8.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              TextButton(onClick = { scope.launch { drawerState.open() } }) {
                Text("≡", color = palette.foreground, fontSize = 20.sp, fontWeight = FontWeight.Medium)
              }
              Box(
                modifier = Modifier
                  .size(8.dp)
                  .clip(CircleShape)
                  .background(if (connected) palette.success else palette.destructive)
              )
              Spacer(Modifier.width(8.dp))
              Text(
                activeTab?.title ?: "Gajae",
                color = palette.foreground,
                fontWeight = FontWeight.SemiBold,
                fontSize = 15.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
              )
              TextButton(
                onClick = {
                  activeId?.let { loadMessages(it, force = true) }
                  clientRef?.let(::refreshProjects)
                },
              ) {
                Text("↻", color = palette.mutedForeground, fontSize = 18.sp)
              }
              TextButton(onClick = onOpenWebView) {
                Text("Web", color = palette.primary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
              }
            }
            if (tabs.isNotEmpty()) {
              SessionTabBar(
                tabs = tabs,
                activeId = activeId,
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
            }
            HorizontalDivider(color = palette.border)
          }
        }
      },
      bottomBar = {
        Surface(
          color = palette.sidebar,
          modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .imePadding(),
        ) {
          Column(modifier = Modifier.fillMaxWidth()) {
            HorizontalDivider(color = palette.border)
            if (activePermissions.isNotEmpty() && activeId != null) {
              val req = activePermissions.first()
              Surface(
                shape = RoundedCornerShape(10.dp),
                color = palette.card,
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(start = 12.dp, end = 12.dp, top = 8.dp)
                  .border(1.dp, palette.primary, RoundedCornerShape(10.dp)),
              ) {
                Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)) {
                  Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                      "Approval needed · ${req.toolName}",
                      color = palette.primary,
                      fontSize = 12.sp,
                      fontWeight = FontWeight.SemiBold,
                      modifier = Modifier.weight(1f),
                    )
                    if (activePermissions.size > 1) {
                      Text(
                        "+${activePermissions.size - 1} more",
                        color = palette.mutedForeground,
                        fontSize = 11.sp,
                      )
                    }
                  }
                  if (!req.context.isNullOrBlank()) {
                    Spacer(Modifier.height(4.dp))
                    Text(req.context, color = palette.mutedForeground, fontSize = 12.sp)
                  }
                  if (req.inputSummary.isNotBlank()) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                      req.inputSummary,
                      color = palette.foreground.copy(alpha = 0.9f),
                      fontFamily = FontFamily.Monospace,
                      fontSize = 11.sp,
                      maxLines = 4,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                  Spacer(Modifier.height(8.dp))
                  Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                  ) {
                    TextButton(
                      onClick = {
                        clientRef?.respondPermission(req.requestId, allow = false, always = false)
                        pendingPermissionsBySession[activeId] = activePermissions.filterNot { it.requestId == req.requestId }
                      },
                      contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    ) {
                      Text("Deny", color = palette.destructive, fontSize = 12.sp)
                    }
                    OutlinedButton(
                      onClick = {
                        clientRef?.respondPermission(req.requestId, allow = true, always = true)
                        pendingPermissionsBySession[activeId] = activePermissions.filterNot { it.requestId == req.requestId }
                      },
                      contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                      shape = RoundedCornerShape(8.dp),
                    ) {
                      Text("Always", color = palette.foreground, fontSize = 12.sp)
                    }
                    Button(
                      onClick = {
                        clientRef?.respondPermission(req.requestId, allow = true, always = false)
                        pendingPermissionsBySession[activeId] = activePermissions.filterNot { it.requestId == req.requestId }
                      },
                      contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                      shape = RoundedCornerShape(8.dp),
                      colors = ButtonDefaults.buttonColors(
                        containerColor = palette.primary,
                        contentColor = palette.primaryForeground,
                      ),
                    ) {
                      Text("Allow", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                  }
                }
              }
            }
            if (activeId != null) {
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(start = 12.dp, end = 12.dp, top = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Surface(
                  shape = RoundedCornerShape(999.dp),
                  color = palette.card,
                  modifier = Modifier
                    .border(1.dp, palette.border, RoundedCornerShape(999.dp))
                    .clickable {
                      showModelDialog = true
                      if (availableModels.isEmpty() && !loadingModels) {
                        loadingModels = true
                        clientRef?.fetchModels { res ->
                          loadingModels = false
                          res.onSuccess { list ->
                            availableModels.clear()
                            availableModels.addAll(list)
                          }
                        }
                      }
                    },
                ) {
                  val modelLabel = activeModelOption?.label
                    ?: activeModelId?.substringAfterLast('/')
                    ?: "Default model"
                  val effortLabel = if (activeEffort != "default") " · $activeEffort" else ""
                  Text(
                    "$modelLabel$effortLabel ▾",
                    color = palette.mutedForeground,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                      .widthIn(max = 260.dp)
                      .padding(horizontal = 10.dp, vertical = 5.dp),
                  )
                }
              }
            }
            if (activeQueue.isNotEmpty() && activeId != null) {
              Surface(
                shape = RoundedCornerShape(10.dp),
                color = palette.card,
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(start = 12.dp, end = 12.dp, top = 8.dp)
                  .border(1.dp, palette.border, RoundedCornerShape(10.dp)),
              ) {
                Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                  Text(
                    "Queued (${activeQueue.size})",
                    color = palette.mutedForeground,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                  )
                  Spacer(Modifier.height(4.dp))
                  activeQueue.forEachIndexed { idx, item ->
                    Row(
                      modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                      verticalAlignment = Alignment.CenterVertically,
                    ) {
                      Text(
                        item,
                        color = palette.foreground,
                        fontSize = 13.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                      )
                      TextButton(
                        onClick = {
                          val next = queuedBySession[activeId].orEmpty().toMutableList()
                          if (idx in next.indices) {
                            val value = next.removeAt(idx)
                            queuedBySession[activeId] = next
                            sendMessageNow(activeId, value)
                          }
                        },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                      ) {
                        Text("Send", color = palette.primary, fontSize = 12.sp)
                      }
                      TextButton(
                        onClick = {
                          val next = queuedBySession[activeId].orEmpty().toMutableList()
                          if (idx in next.indices) {
                            next.removeAt(idx)
                            queuedBySession[activeId] = next
                          }
                        },
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                      ) {
                        Text("×", color = palette.mutedForeground, fontSize = 15.sp)
                      }
                    }
                  }
                }
              }
            }
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 8.dp),
              verticalAlignment = Alignment.Bottom,
              horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                placeholder = { Text(if (activeRunning) "Queue a message..." else "Message Gajae...", color = palette.mutedForeground) },
                maxLines = 5,
                shape = RoundedCornerShape(12.dp),
                colors = OutlinedTextFieldDefaults.colors(
                  focusedContainerColor = palette.card,
                  unfocusedContainerColor = palette.card,
                  focusedBorderColor = palette.primary,
                  unfocusedBorderColor = palette.border,
                  focusedTextColor = palette.foreground,
                  unfocusedTextColor = palette.foreground,
                  cursorColor = palette.primary,
                ),
                modifier = Modifier.weight(1f),
              )
              if (activeRunning && draft.isBlank() && activeId != null) {
                OutlinedButton(
                  onClick = { clientRef?.abortSession(activeId) },
                  contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                  shape = RoundedCornerShape(12.dp),
                ) {
                  Text("Stop", color = palette.destructive, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
              } else {
                Button(
                  onClick = {
                    val sid = activeId ?: return@Button
                    val text = draft.trim()
                    if (text.isEmpty()) return@Button
                    draft = ""
                    if (activeRunning) {
                      queuedBySession[sid] = (queuedBySession[sid] ?: emptyList()) + text
                    } else {
                      sendMessageNow(sid, text)
                    }
                  },
                  enabled = activeId != null && draft.isNotBlank(),
                  contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                  shape = RoundedCornerShape(12.dp),
                  colors = ButtonDefaults.buttonColors(
                    containerColor = palette.primary,
                    contentColor = palette.primaryForeground,
                  ),
                ) {
                  Text(if (activeRunning) "Queue" else "Send", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
              }
            }
          }
        }
      },
    ) { padding ->
      Column(
        modifier = Modifier
          .fillMaxSize()
          .padding(padding),
      ) {
        if (errorText != null) {
          Surface(
            color = palette.destructive.copy(alpha = 0.14f),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
            shape = RoundedCornerShape(8.dp),
          ) {
            Row(
              modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                errorText.orEmpty(),
                color = palette.destructive,
                fontSize = 12.sp,
                modifier = Modifier.weight(1f),
              )
              TextButton(onClick = { errorText = null }, contentPadding = PaddingValues(horizontal = 6.dp)) {
                Text("Dismiss", color = palette.destructive, fontSize = 12.sp)
              }
            }
          }
        }

        if (activeId == null) {
          Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            if (loadingProjects) {
              CircularProgressIndicator(color = palette.primary)
            } else {
              Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text("Select a session", color = palette.foreground, fontWeight = FontWeight.Medium)
                Spacer(Modifier.height(8.dp))
                TextButton(onClick = { scope.launch { drawerState.open() } }) {
                  Text("Open sessions", color = palette.primary)
                }
              }
            }
          }
        } else if (loadingSession[activeId] == true && activeMessages.isEmpty()) {
          Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = palette.primary)
          }
        } else {
          LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            items(activeMessages, key = { it.id }) { message ->
              MessageRow(message)
            }
            if (activeStream.isNotEmpty() || activeRunning) {
              item(key = "live-stream") {
                LiveAssistantBubble(
                  text = activeStream,
                  thinking = activeThinking,
                  status = activeStatus,
                )
              }
            }
          }
        }
      }
    }
  }

  if (showAdbDialog) {
    val clipboard = LocalClipboardManager.current
    val status = adbStatus
    val shellState = PhoneShell.state(context)
    AlertDialog(
      onDismissRequest = { if (!adbBusy) showAdbDialog = false },
      containerColor = palette.card,
      titleContentColor = palette.foreground,
      textContentColor = palette.foreground,
      title = { Text("Phone ADB Tunnel", fontSize = 17.sp, fontWeight = FontWeight.SemiBold) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(
            "Forwards a loopback port on your server over /phone WebSocket to local adbd (127.0.0.1:5555) without a VPN.",
            color = palette.mutedForeground,
            fontSize = 13.sp,
          )
          Text(
            "Phone control: ${if (PhoneLink.active) "enabled" else "off"} · Shizuku: $shellState",
            fontSize = 12.sp,
            color = palette.foreground,
          )
          if (status != null) {
            Text(
              if (status.running && status.listenPort != null) {
                "Tunnel running: ${status.host}:${status.listenPort} → 127.0.0.1:${status.targetPort}\nStreams: ${status.activeStreams} · Phone connected: ${status.phoneConnected}"
              } else {
                "Tunnel stopped · Phone connected: ${status.phoneConnected}"
              },
              fontFamily = FontFamily.Monospace,
              fontSize = 12.sp,
              color = if (status.running) palette.primary else palette.mutedForeground,
            )
            if (status.running && status.listenPort != null) {
              OutlinedButton(
                onClick = { clipboard.setText(AnnotatedString("adb connect ${status.host}:${status.listenPort}")) },
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
              ) {
                Text("Copy adb connect", fontSize = 12.sp)
              }
            }
          }
          if (adbError != null) {
            Text(adbError!!, color = palette.destructive, fontSize = 12.sp)
          }
        }
      },
      confirmButton = {
        val running = status?.running == true
        Button(
          enabled = !adbBusy && clientRef != null,
          onClick = {
            adbBusy = true
            adbError = null
            if (running) {
              clientRef?.stopAdbTunnel { res ->
                adbBusy = false
                res.onSuccess { adbStatus = it }.onFailure { adbError = it.message }
              }
            } else {
              clientRef?.startAdbTunnel(listenPort = 0, targetPort = 5555) { res ->
                adbBusy = false
                res.onSuccess { adbStatus = it }.onFailure { adbError = it.message }
              }
            }
          },
          colors = ButtonDefaults.buttonColors(
            containerColor = if (running) palette.destructive else palette.primary,
            contentColor = palette.primaryForeground,
          ),
        ) {
          Text(if (adbBusy) "Working…" else if (running) "Stop Tunnel" else "Start Tunnel")
        }
      },
      dismissButton = {
        TextButton(onClick = { showAdbDialog = false }, enabled = !adbBusy) {
          Text("Close", color = palette.mutedForeground)
        }
      },
    )
  }

  val targetSession = managingSession
  if (targetSession != null) {
    AlertDialog(
      onDismissRequest = { if (!sessionActionBusy) managingSession = null },
      containerColor = palette.card,
      titleContentColor = palette.foreground,
      textContentColor = palette.foreground,
      title = { Text("Manage Session", fontSize = 17.sp, fontWeight = FontWeight.SemiBold) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          OutlinedTextField(
            value = renameDraft,
            onValueChange = { renameDraft = it },
            singleLine = true,
            label = { Text("Title", color = palette.mutedForeground) },
            colors = OutlinedTextFieldDefaults.colors(
              focusedContainerColor = palette.background,
              unfocusedContainerColor = palette.background,
              focusedBorderColor = palette.primary,
              unfocusedBorderColor = palette.border,
              focusedTextColor = palette.foreground,
              unfocusedTextColor = palette.foreground,
              cursorColor = palette.primary,
            ),
            modifier = Modifier.fillMaxWidth(),
          )
          if (sessionActionError != null) {
            Text(sessionActionError!!, color = palette.destructive, fontSize = 12.sp)
          }
          OutlinedButton(
            enabled = !sessionActionBusy && clientRef != null,
            onClick = {
              sessionActionBusy = true
              sessionActionError = null
              clientRef?.archiveSession(targetSession.id) { res ->
                sessionActionBusy = false
                res.onSuccess {
                  val pIdx = projects.indexOfFirst { it.id == targetSession.projectId }
                  if (pIdx >= 0) {
                    val p = projects[pIdx]
                    projects[pIdx] = p.copy(sessions = p.sessions.filterNot { it.id == targetSession.id })
                  }
                  closeTab(targetSession.id)
                  managingSession = null
                }.onFailure { err ->
                  sessionActionError = err.message ?: "Failed to archive session."
                }
              }
            },
            modifier = Modifier.fillMaxWidth(),
          ) {
            Text("Archive Session", color = palette.destructive)
          }
        }
      },
      confirmButton = {
        Button(
          enabled = !sessionActionBusy && renameDraft.isNotBlank() && clientRef != null,
          onClick = {
            val nextTitle = renameDraft.trim()
            sessionActionBusy = true
            sessionActionError = null
            clientRef?.renameSession(targetSession.id, nextTitle) { res ->
              sessionActionBusy = false
              res.onSuccess {
                val pIdx = projects.indexOfFirst { it.id == targetSession.projectId }
                if (pIdx >= 0) {
                  val p = projects[pIdx]
                  projects[pIdx] = p.copy(
                    sessions = p.sessions.map { if (it.id == targetSession.id) it.copy(title = nextTitle) else it }
                  )
                }
                val tIdx = tabs.indexOfFirst { it.id == targetSession.id }
                if (tIdx >= 0) tabs[tIdx] = tabs[tIdx].copy(title = nextTitle)
                managingSession = null
              }.onFailure { err ->
                sessionActionError = err.message ?: "Failed to rename session."
              }
            }
          },
          colors = ButtonDefaults.buttonColors(
            containerColor = palette.primary,
            contentColor = palette.primaryForeground,
          ),
        ) {
          Text(if (sessionActionBusy) "Saving…" else "Save")
        }
      },
      dismissButton = {
        TextButton(onClick = { managingSession = null }, enabled = !sessionActionBusy) {
          Text("Cancel", color = palette.mutedForeground)
        }
      },
    )
  }

  if (showModelDialog && activeId != null) {
    val effortChoices = activeModelOption?.effortValues?.takeIf { it.isNotEmpty() }
      ?: listOf("default", "low", "medium", "high")
    AlertDialog(
      onDismissRequest = { showModelDialog = false },
      containerColor = palette.card,
      title = { Text("Model & Effort", color = palette.foreground, fontWeight = FontWeight.SemiBold) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Text("Thinking effort", color = palette.mutedForeground, fontSize = 12.sp, fontWeight = FontWeight.Medium)
          LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            items(effortChoices, key = { "eff-$it" }) { effort ->
              val selected = activeEffort == effort
              Surface(
                shape = RoundedCornerShape(999.dp),
                color = if (selected) palette.primary else palette.background,
                modifier = Modifier
                  .border(1.dp, if (selected) palette.primary else palette.border, RoundedCornerShape(999.dp))
                  .clickable { effortBySession[activeId] = effort },
              ) {
                Text(
                  effort.replaceFirstChar { it.uppercase() },
                  color = if (selected) palette.primaryForeground else palette.foreground,
                  fontSize = 12.sp,
                  modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                )
              }
            }
          }
          HorizontalDivider(color = palette.border)
          Text("Model", color = palette.mutedForeground, fontSize = 12.sp, fontWeight = FontWeight.Medium)
          if (loadingModels && availableModels.isEmpty()) {
            Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
              CircularProgressIndicator(color = palette.primary, modifier = Modifier.size(22.dp), strokeWidth = 2.dp)
            }
          } else if (availableModels.isEmpty()) {
            Text("No models returned by server.", color = palette.mutedForeground, fontSize = 13.sp)
          } else {
            LazyColumn(
              modifier = Modifier
                .fillMaxWidth()
                .height(260.dp),
              verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              items(availableModels, key = { it.value }) { option ->
                val selected = activeModelId == option.value
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (selected) palette.muted else palette.card)
                    .clickable {
                      modelBySession[activeId] = option.value
                      if (option.effortDefault != null) {
                        effortBySession[activeId] = option.effortDefault
                      }
                      clientRef?.changeActiveModel(activeId, option.value) { res ->
                        res.onFailure { err ->
                          errorText = err.message ?: "Failed to update session model."
                        }
                      }
                      showModelDialog = false
                    }
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Column(modifier = Modifier.weight(1f)) {
                    Text(
                      option.label,
                      color = if (selected) palette.primary else palette.foreground,
                      fontSize = 13.sp,
                      fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                    if (!option.group.isNullOrBlank()) {
                      Text(
                        option.group,
                        color = palette.mutedForeground,
                        fontSize = 11.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                      )
                    }
                  }
                  if (selected) {
                    Text("✓", color = palette.primary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                  }
                }
              }
            }
          }
        }
      },
      confirmButton = {
        TextButton(onClick = { showModelDialog = false }) {
          Text("Done", color = palette.primary)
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
  var draggingIndex by remember { mutableIntStateOf(-1) }
  var dragOffsetX by remember { mutableFloatStateOf(0f) }
  val density = LocalDensity.current
  val swapThresholdPx = with(density) { 88.dp.toPx() }

  LazyRow(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 8.dp, vertical = 6.dp),
    horizontalArrangement = Arrangement.spacedBy(6.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    itemsIndexed(tabs, key = { _, tab -> tab.id }) { index, tab ->
      val selected = tab.id == activeId
      val isDragging = draggingIndex == index
      Surface(
        shape = RoundedCornerShape(8.dp),
        color = if (selected) palette.card else palette.muted,
        modifier = Modifier
          .zIndex(if (isDragging) 1f else 0f)
          .offset { IntOffset(if (isDragging) dragOffsetX.roundToInt() else 0, 0) }
          .shadow(if (isDragging) 6.dp else 0.dp, RoundedCornerShape(8.dp))
          .border(
            width = 1.dp,
            color = if (selected || isDragging) palette.primary else palette.border,
            shape = RoundedCornerShape(8.dp),
          )
          .pointerInput(tabs.size) {
            detectDragGesturesAfterLongPress(
              onDragStart = {
                draggingIndex = tabs.indexOfFirst { it.id == tab.id }
                dragOffsetX = 0f
              },
              onDrag = { change, dragAmount ->
                change.consume()
                dragOffsetX += dragAmount.x
                val cur = draggingIndex
                if (cur >= 0 && dragOffsetX > swapThresholdPx && cur < tabs.lastIndex) {
                  onReorder(cur, cur + 1)
                  draggingIndex = cur + 1
                  dragOffsetX -= swapThresholdPx
                } else if (cur > 0 && dragOffsetX < -swapThresholdPx) {
                  onReorder(cur, cur - 1)
                  draggingIndex = cur - 1
                  dragOffsetX += swapThresholdPx
                }
              },
              onDragEnd = {
                draggingIndex = -1
                dragOffsetX = 0f
              },
              onDragCancel = {
                draggingIndex = -1
                dragOffsetX = 0f
              },
            )
          }
          .clickable { onSelect(tab) },
      ) {
        Row(
          modifier = Modifier.padding(start = 10.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          if (running[tab.id] == true) {
            Box(
              modifier = Modifier
                .size(6.dp)
                .clip(CircleShape)
                .background(palette.primary)
            )
            Spacer(Modifier.width(6.dp))
          }
          Text(
            tab.title,
            color = if (selected) palette.foreground else palette.mutedForeground,
            fontSize = 12.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 132.dp),
          )
          Spacer(Modifier.width(4.dp))
          Text(
            "×",
            color = palette.mutedForeground,
            fontSize = 15.sp,
            modifier = Modifier
              .clip(CircleShape)
              .clickable { onClose(tab.id) }
              .padding(horizontal = 4.dp),
          )
        }
      }
    }
  }
}

@Composable
private fun MessageRow(message: GajaeChatMessage) {
  val palette = GajaeTheme.palette
  when (message.kind) {
    "thinking" -> {
      var expanded by remember { mutableStateOf(false) }
      Surface(
        shape = RoundedCornerShape(8.dp),
        color = palette.muted.copy(alpha = 0.6f),
        modifier = Modifier
          .fillMaxWidth()
          .clickable { expanded = !expanded },
      ) {
        Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
          Text(
            if (expanded) "Thinking (tap to collapse)" else "Thought…",
            color = palette.mutedForeground,
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
          )
          if (expanded && message.content.isNotBlank()) {
            Spacer(Modifier.height(4.dp))
            SelectionContainer {
              Text(message.content, color = palette.mutedForeground, fontSize = 12.sp)
            }
          }
        }
      }
    }
    "tool_use", "tool_result" -> {
      var expanded by remember { mutableStateOf(false) }
      val isResult = message.kind == "tool_result"
      Surface(
        shape = RoundedCornerShape(8.dp),
        color = palette.card,
        modifier = Modifier
          .fillMaxWidth()
          .border(1.dp, if (message.isError) palette.destructive else palette.border, RoundedCornerShape(8.dp))
          .clickable { expanded = !expanded },
      ) {
        Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
              if (isResult) (if (message.isError) "✕ Result" else "✓ Result") else "▸ ${message.toolName ?: "Tool"}",
              color = if (message.isError) palette.destructive else palette.mutedForeground,
              fontSize = 12.sp,
              fontWeight = FontWeight.Medium,
            )
            if (message.content.isNotBlank() && !expanded) {
              Spacer(Modifier.width(8.dp))
              Text(
                message.content.replace('\n', ' '),
                color = palette.mutedForeground.copy(alpha = 0.75f),
                fontSize = 11.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
              )
            }
          }
          if (expanded && message.content.isNotBlank()) {
            Spacer(Modifier.height(6.dp))
            SelectionContainer {
              Text(
                message.content,
                color = palette.foreground.copy(alpha = 0.9f),
                fontFamily = FontFamily.Monospace,
                fontSize = 11.sp,
                lineHeight = 15.sp,
              )
            }
          }
        }
      }
    }
    "error" -> {
      Surface(
        shape = RoundedCornerShape(8.dp),
        color = palette.destructive.copy(alpha = 0.14f),
        modifier = Modifier.fillMaxWidth(),
      ) {
        SelectionContainer {
          Text(
            message.content,
            color = palette.destructive,
            fontSize = 13.sp,
            modifier = Modifier.padding(10.dp),
          )
        }
      }
    }
    else -> {
      val isUser = message.role == "user"
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
      ) {
        if (isUser) {
          Surface(
            shape = RoundedCornerShape(14.dp),
            color = palette.chatBubble,
            modifier = Modifier.widthIn(max = 310.dp),
          ) {
            SelectionContainer {
              Text(
                message.content,
                color = palette.chatBubbleForeground,
                fontSize = 14.sp,
                lineHeight = 20.sp,
                modifier = Modifier.padding(horizontal = 13.dp, vertical = 9.dp),
              )
            }
          }
        } else {
          Surface(
            shape = RoundedCornerShape(12.dp),
            color = palette.card,
            modifier = Modifier
              .fillMaxWidth(0.96f)
              .border(1.dp, palette.border, RoundedCornerShape(12.dp)),
          ) {
            FormattedAssistantText(
              text = message.content,
              modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            )
          }
        }
      }
    }
  }
}

@Composable
private fun LiveAssistantBubble(
  text: String,
  thinking: String,
  status: String?,
) {
  val palette = GajaeTheme.palette
  Surface(
    shape = RoundedCornerShape(12.dp),
    color = palette.card,
    modifier = Modifier
      .fillMaxWidth(0.96f)
      .border(1.dp, palette.primary.copy(alpha = 0.55f), RoundedCornerShape(12.dp)),
  ) {
    Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)) {
      if (text.isNotEmpty()) {
        FormattedAssistantText(text = text)
      } else {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          CircularProgressIndicator(
            color = palette.primary,
            modifier = Modifier.size(14.dp),
            strokeWidth = 2.dp,
          )
          Text(
            status ?: if (thinking.isNotEmpty()) "Thinking…" else "Working…",
            color = palette.mutedForeground,
            fontSize = 13.sp,
          )
        }
      }
    }
  }
}

@Composable
private fun FormattedAssistantText(
  text: String,
  modifier: Modifier = Modifier,
) {
  val palette = GajaeTheme.palette
  val clipboard = LocalClipboardManager.current
  val parts = remember(text) { splitCodeFences(text) }
  SelectionContainer {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
      parts.forEach { (isCode, body) ->
        if (isCode) {
          Surface(
            shape = RoundedCornerShape(8.dp),
            color = palette.muted,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Column(modifier = Modifier.fillMaxWidth()) {
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(start = 10.dp, end = 4.dp, top = 2.dp),
                horizontalArrangement = Arrangement.End,
              ) {
                TextButton(
                  onClick = { clipboard.setText(AnnotatedString(body)) },
                  contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                ) {
                  Text("Copy", color = palette.mutedForeground, fontSize = 11.sp)
                }
              }
              Text(
                body,
                color = palette.foreground,
                fontFamily = FontFamily.Monospace,
                fontSize = 12.sp,
                lineHeight = 16.sp,
                modifier = Modifier.padding(start = 10.dp, end = 10.dp, bottom = 10.dp),
              )
            }
          }
        } else if (body.isNotBlank()) {
          body.trim().split('\n').forEach { line ->
            val trimmed = line.trimStart()
            when {
              trimmed.startsWith("### ") -> Text(
                renderInlineMarkdown(trimmed.removePrefix("### "), palette.muted),
                color = palette.foreground,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                lineHeight = 20.sp,
              )
              trimmed.startsWith("## ") -> Text(
                renderInlineMarkdown(trimmed.removePrefix("## "), palette.muted),
                color = palette.foreground,
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                lineHeight = 21.sp,
              )
              trimmed.startsWith("# ") -> Text(
                renderInlineMarkdown(trimmed.removePrefix("# "), palette.muted),
                color = palette.foreground,
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
                lineHeight = 22.sp,
              )
              trimmed.startsWith("- ") || trimmed.startsWith("* ") -> Text(
                renderInlineMarkdown("• ${trimmed.substring(2)}", palette.muted),
                color = palette.foreground,
                fontSize = 14.sp,
                lineHeight = 20.sp,
                modifier = Modifier.padding(start = 6.dp),
              )
              trimmed.isEmpty() -> Spacer(Modifier.height(2.dp))
              else -> Text(
                renderInlineMarkdown(line, palette.muted),
                color = palette.foreground,
                fontSize = 14.sp,
                lineHeight = 20.sp,
              )
            }
          }
        }
      }
    }
  }
}

private fun renderInlineMarkdown(
  input: String,
  codeBg: androidx.compose.ui.graphics.Color,
): AnnotatedString = buildAnnotatedString {
  var i = 0
  while (i < input.length) {
    when {
      input.startsWith("`", i) -> {
        val end = input.indexOf('`', i + 1)
        if (end > i + 1) {
          pushStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBg))
          append(input.substring(i + 1, end))
          pop()
          i = end + 1
        } else {
          append(input[i])
          i++
        }
      }
      input.startsWith("**", i) -> {
        val end = input.indexOf("**", i + 2)
        if (end > i + 2) {
          pushStyle(SpanStyle(fontWeight = FontWeight.Bold))
          append(input.substring(i + 2, end))
          pop()
          i = end + 2
        } else {
          append("**")
          i += 2
        }
      }
      input.startsWith("*", i) && !input.startsWith("* ", i) -> {
        val end = input.indexOf('*', i + 1)
        if (end > i + 1) {
          pushStyle(SpanStyle(fontStyle = FontStyle.Italic))
          append(input.substring(i + 1, end))
          pop()
          i = end + 1
        } else {
          append(input[i])
          i++
        }
      }
      else -> {
        append(input[i])
        i++
      }
    }
  }
}

private fun splitCodeFences(raw: String): List<Pair<Boolean, String>> {
  val result = mutableListOf<Pair<Boolean, String>>()
  val lines = raw.split('\n')
  var inCode = false
  val buf = StringBuilder()
  for (line in lines) {
    if (line.trimStart().startsWith("```")) {
      if (buf.isNotEmpty()) {
        result.add(inCode to buf.toString().trimEnd('\n'))
        buf.clear()
      }
      inCode = !inCode
    } else {
      buf.append(line).append('\n')
    }
  }
  if (buf.isNotEmpty()) {
    result.add(inCode to buf.toString().trimEnd('\n'))
  }
  return result
}
