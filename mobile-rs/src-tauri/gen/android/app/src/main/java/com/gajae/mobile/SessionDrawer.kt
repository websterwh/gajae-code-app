package com.gajae.mobile

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

// Mirrors src/constants/branding.ts.
private const val BRAND_NAME = "Gajae Code App"
private const val REPOSITORY_URL = "https://github.com/websterwh/gajae-code-app"
private const val ISSUES_URL = "$REPOSITORY_URL/issues/new"

// Mirrors CHAT_WORKSPACE_DIRECTORY in shared/conversationMode.ts.
private const val CHAT_WORKSPACE_DIRECTORY = "gajae-conversations-v1"

private enum class DrawerMode(val label: String) { Chat("Chat"), Code("Code") }

/** `isChatProject` in shared/conversationMode.ts: the app-owned conversation project. */
private fun isChatProject(project: GajaeProject): Boolean =
  project.fullPath.ifBlank { project.path }.trimEnd('/', '\\').split('/', '\\').last() == CHAT_WORKSPACE_DIRECTORY

private fun modeOf(project: GajaeProject?) =
  if (project != null && isChatProject(project)) DrawerMode.Chat else DrawerMode.Code

private fun parseInstant(raw: String?): Instant? {
  if (raw.isNullOrBlank()) return null
  return runCatching { raw.toLongOrNull()?.let(Instant::ofEpochMilli) ?: Instant.parse(raw) }.getOrNull()
}

private fun lastActivity(session: GajaeSessionSummary): Instant = parseInstant(session.updatedAt) ?: Instant.EPOCH

private fun compactAge(session: GajaeSessionSummary): String {
  val updated = parseInstant(session.updatedAt) ?: return ""
  val minutes = ((System.currentTimeMillis() - updated.toEpochMilli()) / 60_000).coerceAtLeast(0)
  return when {
    minutes < 1 -> "<1m"
    minutes < 60 -> "${minutes}m"
    minutes < 24 * 60 -> "${minutes / 60}h"
    else -> "${minutes / (24 * 60)}d"
  }
}

/**
 * The web sidebar's mobile layout (src/components/sidebar/view).
 *
 * [onStartChat] opens a new chat, preparing the chat workspace when the server has none. Without
 * it, chats can only start once that workspace exists. [onSelectProject] shows a workspace with no
 * conversation open, or nothing when null. [onScheduleAction] receives `pause`, `resume` or
 * `cancel`; without it the schedules are listed read-only. [signedInWithSso] is null while unknown.
 */
@Composable
internal fun GajaeSessionDrawer(
  serverOrigin: String,
  projects: List<GajaeProject>,
  archivedProjects: List<GajaeProject>,
  archivedSessions: List<GajaeSessionSummary>,
  quotas: List<GajaeProviderQuota>,
  schedules: List<GajaeScheduleItem>,
  loadingProjects: Boolean,
  activeSessionId: String?,
  runningSessions: Map<String, Boolean>,
  attentionSessions: Set<String>,
  defaultUseWorktree: Boolean,
  userLabel: String?,
  onSelectSession: (GajaeSessionSummary) -> Unit,
  onCreateSession: (GajaeProject, Boolean) -> Unit,
  onQuickChat: () -> Unit,
  onNewProject: () -> Unit,
  onScratchWorkspace: () -> Unit,
  onLoadMoreSessions: (GajaeProject) -> Unit,
  onProjectAction: (GajaeProject, String) -> Unit,
  onSessionAction: (GajaeSessionSummary, String) -> Unit,
  onArchiveIdle: (Int) -> Unit,
  onRefresh: () -> Unit,
  onOpenGit: () -> Unit,
  onOpenJobs: () -> Unit,
  onOpenStats: () -> Unit,
  onOpenAcp: () -> Unit,
  onOpenSchedules: () -> Unit,
  onOpenCommandPalette: () -> Unit,
  onOpenSettings: () -> Unit,
  onStartChat: (() -> Unit)? = null,
  onSelectProject: (GajaeProject?) -> Unit = {},
  onRefreshSchedules: () -> Unit = {},
  onScheduleAction: ((GajaeScheduleItem, String) -> Unit)? = null,
  signedInWithSso: Boolean? = null,
  sessionTabsVisible: Boolean = false,
) {
  val palette = GajaeTheme.palette
  val screenWidth = LocalConfiguration.current.screenWidthDp
  // The host passes one mutable list; a copy is what makes `remember` notice its changes.
  val allProjects = projects.toList()
  val selectedProject = allProjects.firstOrNull { project ->
    !project.isArchived && project.sessions.any { it.id == activeSessionId }
  }

  var mode by rememberSaveable { mutableStateOf(modeOf(selectedProject)) }
  var archiveOpen by remember { mutableStateOf(false) }
  var flatView by rememberSaveable { mutableStateOf(false) }
  var choosingWorkspace by remember { mutableStateOf(false) }
  var activeOpen by remember { mutableStateOf(true) }
  var selectedFromActive by remember { mutableStateOf<String?>(null) }
  var query by remember { mutableStateOf("") }
  var expandedProjects by remember { mutableStateOf(setOf<String>()) }
  val lastSelection = remember { mutableMapOf<DrawerMode, Pair<String, String?>>() }

  LaunchedEffect(selectedProject?.id) {
    if (selectedProject != null) expandedProjects = expandedProjects + selectedProject.id
  }
  LaunchedEffect(selectedProject?.id, activeSessionId) {
    if (selectedProject != null) {
      mode = modeOf(selectedProject)
      lastSelection[mode] = selectedProject.id to activeSessionId
    }
  }

  // Projects the server recorded on its own (origin `auto` or `legacy`) stay out of the sidebar.
  val visibleProjects = remember(allProjects) {
    allProjects
      .filter { !it.isArchived && (it.origin == "explicit" || isChatProject(it)) }
      .map { project ->
        project.copy(sessions = project.sessions.filterNot { it.archived }.sortedByDescending(::lastActivity))
      }
      .sortedWith(compareByDescending<GajaeProject> { it.isStarred }
        .thenByDescending { project -> project.sessions.maxOfOrNull(::lastActivity) ?: Instant.EPOCH })
  }
  val modeProjects = visibleProjects.filter { modeOf(it) == mode }
  val q = query.trim()
  val shownProjects = if (q.isEmpty()) modeProjects else modeProjects.mapNotNull { project ->
    if (project.name.contains(q, ignoreCase = true)) return@mapNotNull project
    val matching = project.sessions.filter { it.title.contains(q, ignoreCase = true) }
    if (matching.isEmpty()) null else project.copy(sessions = matching)
  }
  val sessions = shownProjects.flatMap { it.sessions }
  val initialLoad = loadingProjects && allProjects.isEmpty()
  val hasProjects = modeProjects.isNotEmpty() || initialLoad
  val flatList = mode == DrawerMode.Chat || flatView

  fun isRunning(session: GajaeSessionSummary) = runningSessions[session.id] == true
  fun isWork(session: GajaeSessionSummary) =
    session.id in attentionSessions || (isRunning(session) && !sessionTabsVisible)
  // Counts describe the whole mode, not the filtered view.
  val allWork = modeProjects.flatMap { it.sessions }.filter(::isWork)
  val workSessions = sessions.filter(::isWork)
    .sortedWith(compareByDescending<GajaeSessionSummary> { it.id in attentionSessions }
      .thenByDescending { it.isStarred }.thenByDescending(::lastActivity))
  val highlightActive = !flatList && activeOpen && selectedFromActive == activeSessionId &&
    workSessions.any { it.id == activeSessionId }

  val chatProject = visibleProjects.firstOrNull(::isChatProject)
  val canStartChat = onStartChat != null || chatProject != null
  fun startChat() {
    if (onStartChat != null) onStartChat() else chatProject?.let { onCreateSession(it, false) }
  }
  fun switchMode(next: DrawerMode) {
    if (next == mode) return
    mode = next
    choosingWorkspace = false
    val candidates = visibleProjects.filter { modeOf(it) == next }
    val previous = lastSelection[next]
    val project = candidates.firstOrNull { it.id == previous?.first } ?: candidates.firstOrNull()
    val target = project?.sessions?.let { list -> list.firstOrNull { it.id == previous?.second } ?: list.firstOrNull() }
    when {
      target != null -> onSelectSession(target)
      next == DrawerMode.Chat -> startChat()
      else -> onSelectProject(project)
    }
  }
  fun createConversation() {
    when {
      mode == DrawerMode.Chat -> startChat()
      flatView -> choosingWorkspace = !choosingWorkspace
      else -> (modeProjects.firstOrNull { it.id == selectedProject?.id } ?: modeProjects.firstOrNull())
        ?.let { onCreateSession(it, defaultUseWorktree) }
    }
  }

  ModalDrawerSheet(
    drawerContainerColor = palette.sidebar,
    drawerContentColor = palette.foreground,
    drawerShape = RectangleShape,
    modifier = Modifier.width(if (screenWidth >= 640) 320.dp else (screenWidth * 0.85f).dp.coerceAtMost(320.dp)),
  ) {
    Column(Modifier.fillMaxHeight().statusBarsPadding().navigationBarsPadding()) {
      Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Row(
          Modifier.weight(1f).clickable(role = Role.Button, onClickLabel = "Usage and stats", onClick = onOpenStats),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Image(painterResource(R.drawable.phone_mark), null, Modifier.size(28.dp))
          Text(BRAND_NAME, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.02).em,
            color = palette.foreground, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        DrawerIconButton(GajaeGlyph.Search, "Search", onOpenCommandPalette)
      }

      if (!archiveOpen) {
        SegmentedControl(DrawerMode.entries.map { it.label }, mode.ordinal) { switchMode(DrawerMode.entries[it]) }
        if (if (mode == DrawerMode.Chat) canStartChat else modeProjects.isNotEmpty()) {
          Row(Modifier.padding(horizontal = 8.dp).padding(bottom = 8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(
              Modifier.weight(1f).height(40.dp).clip(RoundedCornerShape(8.dp))
                .clickable(role = Role.Button) { createConversation() }.padding(horizontal = 10.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
              GajaeIcon(GajaeGlyph.SquarePen, 18.dp, palette.foreground)
              Text(if (mode == DrawerMode.Chat) "New chat" else "New conversation", color = palette.foreground,
                fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (mode == DrawerMode.Code) {
              DrawerIconButton(GajaeGlyph.Zap, "Quick chat", onQuickChat, iconSize = 18, targetSize = 40)
            }
          }
        }
        ScheduledTasks(schedules, onRefreshSchedules, onScheduleAction)
        if (mode == DrawerMode.Code && hasProjects) {
          SegmentedControl(listOf("Workspaces", "Sessions"), if (flatView) 1 else 0) {
            choosingWorkspace = false
            flatView = it == 1
          }
          if (flatView && choosingWorkspace) {
            WorkspacePicker(modeProjects,
              onSelect = { choosingWorkspace = false; onCreateSession(it, defaultUseWorktree) },
              onCreateProject = { choosingWorkspace = false; onNewProject() })
          }
        }
        if (hasProjects) {
          Row(Modifier.padding(horizontal = 8.dp).padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            DrawerSearchField(query, { query = it }, "Filter conversations", Modifier.weight(1f))
            if (!flatView) DrawerIconButton(GajaeGlyph.Plus, "Add a workspace", onNewProject)
          }
        }
      }

      val conversationList = rememberLazyListState()
      val archiveList = rememberLazyListState()
      LazyColumn(
        state = if (archiveOpen) archiveList else conversationList,
        modifier = Modifier.weight(1f).fillMaxWidth(),
        contentPadding = PaddingValues(start = 6.dp, end = 6.dp, bottom = 8.dp),
      ) {
        if (archiveOpen) {
          item(key = "archive-header") { ArchiveHeader(onArchiveIdle) { archiveOpen = false } }
          if (archivedProjects.isEmpty() && archivedSessions.isEmpty()) {
            item {
              GajaeEmptyState("No archived items",
                "Archived workspaces and sessions will appear here when you hide them from the active list.")
            }
          }
          items(archivedProjects, key = { "ap-${it.id}" }) { project ->
            ArchiveGroupRow(project.name, project.fullPath) {
              DrawerIconButton(GajaeGlyph.RotateCcw, "Restore workspace", { onProjectAction(project, "restore") },
                iconSize = 14, tint = palette.primary)
            }
          }
          archivedSessions.groupBy { it.projectId.ifBlank { it.projectName } }.forEach { (key, group) ->
            item(key = "ag-$key") {
              ArchiveGroupRow(group.first().projectName, null) {
                Text(group.size.toString(), color = palette.mutedForeground, fontSize = 11.sp,
                  modifier = Modifier.padding(end = 8.dp))
              }
            }
            items(group, key = { "as-${it.id}" }) { session ->
              DrawerSessionRow(session, session.id == activeSessionId, isRunning = false, needsAttention = false,
                showProject = false, inTree = true, canMove = true,
                onClick = { onSelectSession(session) }, onAction = { onSessionAction(session, it) })
            }
          }
        } else if (initialLoad) {
          item { GajaeLoadingRow("Retrieving workspaces…") }
        } else {
          if (q.isNotEmpty() && sessions.isEmpty() && modeProjects.isNotEmpty()) {
            item(key = "no-matches") { DrawerNote("No conversations match “$q”") }
          }
          if (mode == DrawerMode.Code && modeProjects.isEmpty()) {
            item(key = "no-projects") { EmptyWorkspaces(onNewProject) }
          } else if (flatList) {
            if (sessions.isEmpty() && q.isEmpty()) item(key = "no-sessions") { DrawerNote("No conversations yet") }
            items(
              sessions.sortedWith(compareByDescending<GajaeSessionSummary> { it.isStarred }.thenByDescending(::lastActivity)),
              key = { "sess-${it.projectId}-${it.id}" },
            ) { session ->
              DrawerSessionRow(session, session.id == activeSessionId, isRunning(session), session.id in attentionSessions,
                showProject = true, inTree = false, canMove = mode == DrawerMode.Code,
                onClick = { selectedFromActive = null; onSelectSession(session) },
                onAction = { onSessionAction(session, it) })
            }
            val pending = shownProjects.filter { it.hasMoreSessions }
            if (pending.isNotEmpty()) {
              // The rows are a filtered copy, and paging continues from what is really loaded.
              item(key = "more") { ShowMore { pending.forEach { shown -> loaded(allProjects, shown)?.let(onLoadMoreSessions) } } }
            }
          } else {
            if (allWork.isNotEmpty()) {
              item(key = "work-heading") {
                WorkHeading(activeOpen, allWork.count { it.id in attentionSessions },
                  allWork.count { it.id !in attentionSessions }) { activeOpen = !activeOpen }
              }
              if (activeOpen) {
                items(workSessions, key = { "work-${it.id}" }) { session ->
                  DrawerSessionRow(session, highlightActive && session.id == activeSessionId, isRunning(session),
                    session.id in attentionSessions, showProject = true, inTree = false, canMove = true,
                    onClick = { selectedFromActive = session.id; onSelectSession(session) },
                    onAction = { onSessionAction(session, it) })
                }
              }
            }
            if (shownProjects.firstOrNull()?.isStarred == true) {
              item(key = "pinned") {
                Text("PINNED", color = palette.mutedForeground, fontSize = 10.sp, fontWeight = FontWeight.SemiBold,
                  letterSpacing = 0.05.em, modifier = Modifier.padding(start = 8.dp, end = 8.dp, top = 4.dp, bottom = 4.dp))
              }
            }
            shownProjects.forEachIndexed { index, project ->
              if (!project.isStarred && index > 0 && shownProjects[index - 1].isStarred) {
                item(key = "pinned-end") {
                  Box(Modifier.padding(horizontal = 8.dp, vertical = 6.dp).fillMaxWidth().height(2.dp)
                    .background(palette.border, CircleShape))
                }
              }
              val expanded = q.isNotEmpty() || project.id in expandedProjects
              item(key = "proj-${project.id}") {
                WorkspaceRow(project, expanded, project.sessions.count { it.id in attentionSessions },
                  // One workspace open at a time, as on the web.
                  onToggle = { expandedProjects = if (project.id in expandedProjects) emptySet() else setOf(project.id) },
                  onCreate = { onCreateSession(project, it) }, onAction = { onProjectAction(project, it) })
              }
              if (expanded) {
                if (project.sessions.isEmpty()) {
                  item(key = "empty-${project.id}") {
                    Box(Modifier.treeGuide(palette.border)) { DrawerNote("No conversations yet") }
                  }
                }
                items(project.sessions.sortedByDescending { it.isStarred }, key = { "sess-${project.id}-${it.id}" }) { session ->
                  DrawerSessionRow(session, !highlightActive && session.id == activeSessionId, isRunning(session),
                    session.id in attentionSessions, showProject = false, inTree = true, canMove = true,
                    onClick = { selectedFromActive = null; onSelectSession(session) },
                    onAction = { onSessionAction(session, it) })
                }
                if (project.hasMoreSessions) {
                  item(key = "more-${project.id}") {
                    Box(Modifier.treeGuide(palette.border)) {
                      ShowMore { loaded(allProjects, project)?.let(onLoadMoreSessions) }
                    }
                  }
                }
              }
            }
          }
        }
      }

      DrawerFooter(
        serverOrigin = serverOrigin,
        quotas = quotas,
        refreshing = loadingProjects,
        userLabel = userLabel,
        signedInWithSso = signedInWithSso,
        onOpenArchive = { archiveOpen = true },
        onRefresh = onRefresh,
        onOpenSettings = onOpenSettings,
        menu = listOf(
          Triple("Quick chat", GajaeGlyph.Zap, onQuickChat),
          Triple("Scratch workspace", GajaeGlyph.Folder, onScratchWorkspace),
          Triple("Schedule a message", GajaeGlyph.CalendarClock, onOpenSchedules),
          Triple("Git", GajaeGlyph.GitBranch, onOpenGit),
          Triple("Jobs", GajaeGlyph.Bot, onOpenJobs),
          Triple("Usage and stats", GajaeGlyph.Rows3, onOpenStats),
          Triple("ACP", GajaeGlyph.Terminal, onOpenAcp),
        ),
      )
    }
  }
}

private fun loaded(projects: List<GajaeProject>, shown: GajaeProject) = projects.firstOrNull { it.id == shown.id }

/** The hairline that ties a workspace's conversations to its row. */
private fun Modifier.treeGuide(color: Color): Modifier = padding(start = 8.dp)
  .drawBehind { drawLine(color.copy(alpha = color.alpha * 0.7f), Offset.Zero, Offset(0f, size.height), 1.dp.toPx()) }
  .padding(start = 5.dp)

@Composable
private fun SegmentedControl(labels: List<String>, selectedIndex: Int, onSelect: (Int) -> Unit) {
  val palette = GajaeTheme.palette
  val shape = RoundedCornerShape(6.dp)
  Row(
    Modifier.fillMaxWidth().padding(horizontal = 8.dp).padding(bottom = 8.dp)
      .background(palette.muted.copy(alpha = 0.5f), RoundedCornerShape(8.dp)).padding(4.dp).selectableGroup(),
    horizontalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    labels.forEachIndexed { index, label ->
      val current = index == selectedIndex
      Box(
        Modifier.weight(1f).height(28.dp)
          .then(if (current) Modifier.shadow(1.dp, shape).background(palette.background, shape) else Modifier)
          .clip(shape).selectable(current, role = Role.Tab) { onSelect(index) },
        contentAlignment = Alignment.Center,
      ) {
        Text(label, color = if (current) palette.foreground else palette.mutedForeground, fontSize = 12.sp,
          fontWeight = if (current) FontWeight.Medium else FontWeight.Normal, maxLines = 1,
          overflow = TextOverflow.Ellipsis)
      }
    }
  }
}

@Composable
private fun DrawerSearchField(value: String, onChange: (String) -> Unit, placeholder: String, modifier: Modifier = Modifier) {
  val palette = GajaeTheme.palette
  BasicTextField(
    value = value, onValueChange = onChange, singleLine = true,
    modifier = modifier.semantics { contentDescription = placeholder },
    textStyle = TextStyle(fontSize = 14.sp, color = palette.foreground),
    cursorBrush = SolidColor(palette.primary),
    decorationBox = { input ->
      Row(
        Modifier.height(32.dp).background(palette.muted.copy(alpha = 0.6f), RoundedCornerShape(6.dp)).padding(start = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        GajaeIcon(GajaeGlyph.Search, 14.dp)
        Box(Modifier.weight(1f)) {
          if (value.isEmpty()) Text(placeholder, fontSize = 14.sp, color = palette.mutedForeground,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
          input()
        }
        if (value.isNotEmpty()) DrawerIconButton(GajaeGlyph.X, "Clear filter", { onChange("") }, iconSize = 14)
      }
    },
  )
}

@Composable
private fun WorkspacePicker(projects: List<GajaeProject>, onSelect: (GajaeProject) -> Unit, onCreateProject: () -> Unit) {
  val palette = GajaeTheme.palette
  val shape = RoundedCornerShape(12.dp)
  var query by remember { mutableStateOf("") }
  val q = query.trim()
  val matches = projects.filter { it.name.contains(q, ignoreCase = true) || it.fullPath.contains(q, ignoreCase = true) }
  Column(
    Modifier.fillMaxWidth().padding(horizontal = 8.dp).padding(bottom = 8.dp)
      .clip(shape).background(palette.card).border(1.dp, palette.border, shape),
  ) {
    DrawerSearchField(query, { query = it }, "Search workspaces", Modifier.fillMaxWidth().padding(4.dp))
    Column(Modifier.heightIn(max = 240.dp).verticalScroll(rememberScrollState()).padding(4.dp)) {
      if (matches.isEmpty()) DrawerNote("No matching workspaces")
      matches.forEach { project ->
        Row(
          Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).clickable(role = Role.Button) { onSelect(project) }.padding(8.dp),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          GajaeIcon(GajaeGlyph.Folder)
          Column(Modifier.weight(1f)) {
            Text(project.name, color = palette.foreground, fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium,
              maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(project.fullPath, color = palette.mutedForeground, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1,
              overflow = TextOverflow.Ellipsis)
          }
        }
      }
    }
    HorizontalDivider(color = palette.border)
    Row(
      Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onCreateProject).padding(horizontal = 12.dp, vertical = 8.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      GajaeIcon(GajaeGlyph.Plus)
      Text("Add a workspace", color = palette.mutedForeground, fontSize = 12.sp)
    }
  }
}

@Composable
private fun ScheduledTasks(
  schedules: List<GajaeScheduleItem>,
  onRefresh: () -> Unit,
  onAction: ((GajaeScheduleItem, String) -> Unit)?,
) {
  val palette = GajaeTheme.palette
  var open by remember { mutableStateOf(false) }
  var confirmResume by remember { mutableStateOf<GajaeScheduleItem?>(null) }
  val visibleSchedules = remember(schedules) { schedules.filter { it.mode != "idle" } }
  val tint = if (open) palette.foreground else palette.mutedForeground
  Column(Modifier.padding(horizontal = 8.dp).padding(bottom = 8.dp)) {
    Row(
      Modifier.fillMaxWidth().height(32.dp).clip(RoundedCornerShape(8.dp))
        .background(if (open) palette.muted.copy(alpha = 0.5f) else Color.Transparent)
        .semantics { stateDescription = if (open) "Expanded" else "Collapsed" }
        .clickable(role = Role.Button) { open = !open; if (open) onRefresh() }
        .padding(horizontal = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      GajaeIcon(GajaeGlyph.CalendarClock, 16.dp, tint)
      Text("Scheduled tasks", color = tint, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1,
        overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(start = 8.dp))
      if (visibleSchedules.isNotEmpty()) DrawerPill(visibleSchedules.size.toString(), palette.mutedForeground, palette.muted)
      GajaeIcon(GajaeGlyph.ChevronDown, 14.dp, tint, modifier = Modifier.padding(start = 6.dp).rotate(if (open) 180f else 0f))
    }
    if (open) {
      val shape = RoundedCornerShape(12.dp)
      Column(
        Modifier.padding(top = 6.dp).fillMaxWidth().heightIn(max = 288.dp).shadow(1.dp, shape)
          .background(palette.card, shape).border(1.dp, palette.border, shape)
          .verticalScroll(rememberScrollState()).padding(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        if (visibleSchedules.isEmpty()) {
          Text("No scheduled tasks.", color = palette.mutedForeground, fontSize = 12.sp, lineHeight = 16.sp, textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp))
        }
        visibleSchedules.forEach { task ->
          ScheduleCard(task, onAction?.let { act ->
            { action -> if (action == "resume" && task.status == "uncertain") confirmResume = task else act(task, action) }
          })
        }
      }
    }
  }
  confirmResume?.let { task ->
    GajaeConfirmDialog(title = "Resume this task?",
      body = "This message may already have been sent. Resume only after checking the session.", confirmLabel = "Resume",
      onConfirm = { confirmResume = null; onAction?.invoke(task, "resume") }, onDismiss = { confirmResume = null })
  }
}

private fun formatScheduleInterval(intervalMs: Long): String {
  val hours = intervalMs / 3_600_000.0
  if (hours == 1.0) return "Repeats every hour"
  if (hours < 1.0) return "Repeats every ${maxOf(1L, Math.round(intervalMs / 60_000.0))} min"
  val label = if (hours % 1.0 == 0.0) hours.toLong().toString() else String.format(java.util.Locale.US, "%.2f", hours).trimEnd('0').trimEnd('.')
  return "Repeats every $label hours"
}

@Composable
private fun ScheduleCard(task: GajaeScheduleItem, onAction: ((String) -> Unit)?) {
  val palette = GajaeTheme.palette
  val shape = RoundedCornerShape(8.dp)
  val stateColor = when (task.status) {
    "scheduled" -> palette.primary
    "paused", "uncertain" -> Color(0xFFE17100)
    "failed" -> palette.destructive
    else -> palette.mutedForeground
  }
  Column(
    Modifier.fillMaxWidth().background(palette.background.copy(alpha = 0.6f), shape)
      .border(1.dp, palette.border.copy(alpha = 0.7f), shape).padding(10.dp),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      Text(task.prompt, color = palette.foreground, fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium,
        maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
      DrawerPill(task.status.replaceFirstChar(Char::uppercase), stateColor, stateColor.copy(alpha = 0.1f))
    }
    val due = if (task.mode == "quota") "When model quota resets" else task.runAt?.let { raw ->
      parseInstant(raw)?.atZone(ZoneId.systemDefault())
        ?.format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT, FormatStyle.MEDIUM)) ?: raw
    }
    val repeat = task.intervalMs?.let(::formatScheduleInterval) ?: task.cron?.let { "Repeats: $it" }
    listOfNotNull(due, repeat, task.lastError?.let { "Last: $it" }).forEach {
      Text(it, color = palette.mutedForeground, fontSize = 11.sp, lineHeight = 16.sp)
    }
    if (onAction != null && task.status != "running") {
      HorizontalDivider(color = palette.border.copy(alpha = 0.5f))
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        if (task.status == "scheduled") ScheduleButton("Pause", palette.foreground, palette.muted) { onAction("pause") }
        else if (task.status in setOf("paused", "failed", "uncertain")) ScheduleButton("Resume", palette.foreground, palette.muted) { onAction("resume") }
        if (task.status in setOf("scheduled", "paused", "failed", "uncertain")) {
          ScheduleButton("Cancel", palette.mutedForeground, Color.Transparent) { onAction("cancel") }
        }
        Spacer(Modifier.weight(1f))
        ScheduleButton("Delete", palette.destructive, Color.Transparent) { onAction("delete") }
      }
    }
  }
}

@Composable
private fun ScheduleButton(label: String, color: Color, background: Color, onClick: () -> Unit) {
  Text(label, color = color, fontSize = 11.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium,
    modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(background)
      .clickable(role = Role.Button, onClick = onClick).padding(horizontal = 8.dp, vertical = 4.dp))
}

@Composable
private fun DrawerPill(label: String, color: Color, background: Color) {
  Text(label, color = color, fontSize = 10.sp, lineHeight = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1,
    modifier = Modifier.background(background, CircleShape).padding(horizontal = 6.dp, vertical = 1.dp))
}

@Composable
private fun DrawerIconButton(
  glyph: GajaeGlyph,
  label: String,
  onClick: () -> Unit,
  iconSize: Int = 16,
  targetSize: Int = 32,
  targetWidth: Int = targetSize,
  tint: Color = GajaeTheme.palette.mutedForeground,
  enabled: Boolean = true,
  iconModifier: Modifier = Modifier,
) {
  Box(
    Modifier.size(targetWidth.dp, targetSize.dp).clip(RoundedCornerShape(8.dp))
      .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
    contentAlignment = Alignment.Center,
  ) {
    GajaeIcon(glyph, iconSize.dp, tint, label, iconModifier)
  }
}

@Composable
private fun DrawerNote(text: String) {
  Text(text, color = GajaeTheme.palette.mutedForeground, fontSize = 12.sp, lineHeight = 16.sp,
    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
}

@Composable
private fun EmptyWorkspaces(onNewProject: () -> Unit) {
  val palette = GajaeTheme.palette
  Row(
    Modifier.fillMaxWidth().height(36.dp).clip(RoundedCornerShape(6.dp))
      .clickable(role = Role.Button, onClick = onNewProject).padding(horizontal = 10.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    GajaeIcon(GajaeGlyph.Folder)
    Text("No workspaces yet", color = palette.mutedForeground, fontSize = 14.sp, maxLines = 1,
      overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
    Text("Add one", color = palette.primary, fontSize = 12.sp)
  }
}

@Composable
private fun ShowMore(onClick: () -> Unit) {
  Box(
    Modifier.fillMaxWidth().height(32.dp).clip(RoundedCornerShape(6.dp)).clickable(role = Role.Button, onClick = onClick),
    contentAlignment = Alignment.Center,
  ) {
    Text("Show more conversations", color = GajaeTheme.palette.mutedForeground, fontSize = 12.sp)
  }
}

@Composable
private fun WorkHeading(open: Boolean, attention: Int, running: Int, onToggle: () -> Unit) {
  val palette = GajaeTheme.palette
  Row(
    Modifier.fillMaxWidth().height(36.dp).clip(RoundedCornerShape(6.dp))
      .semantics { stateDescription = if (open) "Expanded" else "Collapsed" }
      .clickable(role = Role.Button, onClick = onToggle).padding(horizontal = 12.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Text("Active", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = palette.mutedForeground)
    GajaeIcon(GajaeGlyph.ChevronRight, 14.dp, modifier = Modifier.rotate(if (open) 90f else 0f))
    Spacer(Modifier.weight(1f))
    listOf(Triple(attention, palette.primary, "need attention"), Triple(running, palette.mutedForeground, "running"))
      .filter { it.first > 0 }
      .forEach { (count, color, label) ->
        Row(Modifier.semantics(mergeDescendants = true) { contentDescription = "$count $label" },
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
          StatusDot(color, 6.dp)
          Text(count.toString(), fontSize = 11.sp, color = palette.mutedForeground)
        }
      }
  }
}

@Composable
private fun ArchiveGroupRow(name: String, path: String?, trailing: @Composable () -> Unit) {
  val palette = GajaeTheme.palette
  Row(Modifier.fillMaxWidth().heightIn(min = 36.dp).padding(start = 10.dp),
    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    GajaeIcon(GajaeGlyph.Folder, 14.dp)
    Column(Modifier.weight(1f)) {
      Text(name, color = palette.foreground, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
      if (path != null) Text(path, color = palette.mutedForeground.copy(alpha = 0.7f), fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1,
        overflow = TextOverflow.Ellipsis)
    }
    trailing()
  }
}

@Composable
private fun ArchiveHeader(onArchiveIdle: (Int) -> Unit, onBack: () -> Unit) {
  val palette = GajaeTheme.palette
  var menuOpen by remember { mutableStateOf(false) }
  var window by remember { mutableStateOf<Int?>(null) }
  Column(Modifier.padding(horizontal = 8.dp).padding(bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(Modifier.clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button, onClick = onBack).padding(8.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      GajaeIcon(GajaeGlyph.ArrowLeft, 14.dp)
      Text("Back to projects", color = palette.mutedForeground, fontSize = 12.sp)
    }
    Box {
      Row(Modifier.fillMaxWidth().heightIn(min = 40.dp).clip(RoundedCornerShape(8.dp))
        .background(palette.card.copy(alpha = 0.6f))
        .clickable(role = Role.Button) { menuOpen = true }.padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("Archive sessions idle for…", color = palette.foreground, fontSize = 12.sp, modifier = Modifier.weight(1f))
        GajaeIcon(GajaeGlyph.ChevronDown, 14.dp)
      }
      DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
        listOf(7, 30, 60, 90).forEach { days ->
          DropdownMenuItem(text = { Text("$days days") }, onClick = { menuOpen = false; window = days })
        }
      }
    }
  }
  window?.let { days ->
    GajaeConfirmDialog(title = "Archive idle conversations?",
      body = "Archive conversations idle for at least $days days across all workspaces.", confirmLabel = "Archive",
      onConfirm = { window = null; onArchiveIdle(days) }, onDismiss = { window = null })
  }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun WorkspaceRow(
  project: GajaeProject,
  expanded: Boolean,
  attentionCount: Int,
  onToggle: () -> Unit,
  onCreate: (Boolean) -> Unit,
  onAction: (String) -> Unit,
) {
  val palette = GajaeTheme.palette
  var menuOpen by remember { mutableStateOf(false) }
  Row(
    Modifier.fillMaxWidth().height(36.dp).clip(RoundedCornerShape(8.dp))
      .semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }
      .combinedClickable(onClick = onToggle, onLongClick = { menuOpen = true }, role = Role.Button)
      .padding(start = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    GajaeIcon(GajaeGlyph.Folder)
    Text(project.name, color = palette.foreground, fontSize = 14.sp,
      maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
    if (attentionCount > 0) DrawerPill(attentionCount.toString(), palette.primary, palette.primary.copy(alpha = 0.1f))
    GajaeIcon(GajaeGlyph.ChevronRight, 14.dp, modifier = Modifier.rotate(if (expanded) 90f else 0f))
    Box {
      DrawerIconButton(GajaeGlyph.Ellipsis, "Workspace actions", { menuOpen = true }, iconSize = 14, targetWidth = 28)
      DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
        DropdownMenuItem(text = { Text("New conversation") }, onClick = { menuOpen = false; onCreate(false) })
        DropdownMenuItem(text = { Text("New worktree conversation") }, onClick = { menuOpen = false; onCreate(true) })
        DropdownMenuItem(text = { Text(if (project.isStarred) "Unstar workspace" else "Star workspace") },
          onClick = { menuOpen = false; onAction("star") })
        DropdownMenuItem(text = { Text("Rename workspace") }, onClick = { menuOpen = false; onAction("rename") })
        DropdownMenuItem(text = { Text("Permissions") }, onClick = { menuOpen = false; onAction("permissions") })
        DropdownMenuItem(text = { Text("Archive workspace") }, onClick = { menuOpen = false; onAction("archive") })
        DropdownMenuItem(text = { Text("Delete workspace", color = palette.destructive) },
          onClick = { menuOpen = false; onAction("delete") })
      }
    }
  }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DrawerSessionRow(
  session: GajaeSessionSummary,
  isActive: Boolean,
  isRunning: Boolean,
  needsAttention: Boolean,
  showProject: Boolean,
  inTree: Boolean,
  /** The server refuses to move chats into or out of code workspaces. */
  canMove: Boolean,
  onClick: () -> Unit,
  onAction: (String) -> Unit,
) {
  val palette = GajaeTheme.palette
  val shape = RoundedCornerShape(6.dp)
  var menuOpen by remember { mutableStateOf(false) }
  Box(if (inTree) Modifier.treeGuide(palette.border) else Modifier) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp).height(32.dp).clip(shape)
        .background(when {
          isActive -> palette.muted
          session.isStarred -> palette.primary.copy(alpha = 0.05f)
          isRunning -> palette.muted.copy(alpha = 0.3f)
          else -> Color.Transparent
        })
        .border(1.dp, if (session.isStarred) palette.primary.copy(alpha = 0.4f) else Color.Transparent, shape)
        .semantics { selected = isActive }
        .combinedClickable(onClick = onClick, onLongClick = { menuOpen = true }, role = Role.Button)
        .drawBehind {
          if (needsAttention) drawCircle(palette.primary, 3.dp.toPx(), Offset(5.dp.toPx(), size.height / 2))
        }
        .padding(start = 10.dp, end = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      if (session.provider == "acp") GajaeIcon(GajaeGlyph.Bot, 14.dp, contentDescription = "ACP agent")
      Text(session.title, color = palette.foreground, fontSize = 14.sp, maxLines = 1,
        overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f)
          .semantics { if (needsAttention) stateDescription = "Needs attention" })
      if (showProject) Text(session.projectName, fontSize = 11.sp, color = palette.mutedForeground,
        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 110.dp))
      Row {
        if (session.archived) {
          DrawerIconButton(GajaeGlyph.RotateCcw, "Restore session", { onAction("restore") }, iconSize = 14,
            targetWidth = 24, tint = palette.primary)
        } else {
          DrawerIconButton(if (session.isStarred) GajaeGlyph.PinFilled else GajaeGlyph.Pin,
            if (session.isStarred) "Unpin" else "Pin", { onAction("star") }, iconSize = 14, targetWidth = 24,
            tint = if (session.isStarred) palette.primary else palette.mutedForeground)
          // Archiving a live run would drop it out of the sidebar mid-turn.
          if (!isRunning) DrawerIconButton(GajaeGlyph.Archive, "Archive conversation", { onAction("archive") },
            iconSize = 14, targetWidth = 24)
        }
        Box {
          DrawerIconButton(GajaeGlyph.Ellipsis, "Conversation actions", { menuOpen = true }, iconSize = 14, targetWidth = 24)
          DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
            DropdownMenuItem(text = { Text(if (session.isStarred) "Unpin" else "Pin") },
              onClick = { menuOpen = false; onAction("star") })
            DropdownMenuItem(text = { Text("Rename conversation") }, onClick = { menuOpen = false; onAction("rename") })
            DropdownMenuItem(text = { Text("Regenerate title") }, onClick = { menuOpen = false; onAction("regen_title") })
            DropdownMenuItem(text = { Text("Fork conversation") }, onClick = { menuOpen = false; onAction("fork") })
            if (canMove) {
              DropdownMenuItem(text = { Text("Move to folder…") }, onClick = { menuOpen = false; onAction("move") })
            }
            DropdownMenuItem(text = { Text("Export transcript") }, onClick = { menuOpen = false; onAction("export") })
            if (!isRunning) {
              DropdownMenuItem(text = { Text(if (session.archived) "Restore conversation" else "Archive conversation") },
                onClick = { menuOpen = false; onAction(if (session.archived) "restore" else "archive") })
              DropdownMenuItem(text = { Text("Delete conversation", color = palette.destructive) },
                onClick = { menuOpen = false; onAction("delete") })
            }
          }
        }
      }
      if (isRunning) CircularProgressIndicator(
        modifier = Modifier.padding(horizontal = 4.dp).size(12.dp).semantics { contentDescription = "Running" },
        strokeWidth = 1.5.dp, color = palette.mutedForeground)
      else Text(compactAge(session), fontSize = 11.sp, color = palette.mutedForeground, maxLines = 1)
    }
  }
}

@Composable
private fun DrawerFooter(
  serverOrigin: String,
  quotas: List<GajaeProviderQuota>,
  refreshing: Boolean,
  userLabel: String?,
  signedInWithSso: Boolean?,
  onOpenArchive: () -> Unit,
  onRefresh: () -> Unit,
  onOpenSettings: () -> Unit,
  menu: List<Triple<String, GajaeGlyph, () -> Unit>>,
) {
  val palette = GajaeTheme.palette
  val uriHandler = LocalUriHandler.current
  // openUri throws on a phone with no browser.
  fun openLink(url: String) { runCatching { uriHandler.openUri(url) } }
  Column(Modifier.padding(horizontal = 8.dp).padding(bottom = 8.dp)) {
    HorizontalDivider(color = palette.border.copy(alpha = 0.5f), modifier = Modifier.padding(bottom = 4.dp))
    val reporting = quotas.filter { it.status != "unsupported" }
    if (reporting.isNotEmpty()) {
      Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 10.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        reporting.forEach { QuotaRing(it) }
      }
    }
    Row(
      Modifier.fillMaxWidth().height(36.dp).clip(RoundedCornerShape(8.dp))
        .clickable(role = Role.Button, onClick = onOpenSettings).padding(horizontal = 10.dp),
      verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      GajaeIcon(GajaeGlyph.Settings)
      Text("Settings", color = palette.mutedForeground, fontSize = 14.sp)
    }
    Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, top = 2.dp), verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(2.dp)) {
      if (signedInWithSso == false) {
        DrawerIconButton(GajaeGlyph.ShieldCheck, "Local access", onOpenSettings,
          tint = palette.mutedForeground.copy(alpha = 0.7f))
      } else {
        DrawerIconButton(GajaeGlyph.CircleUser, userLabel ?: "Account", onOpenSettings,
          tint = if (signedInWithSso == true) palette.primary else palette.mutedForeground)
      }
      DrawerIconButton(GajaeGlyph.Archive, "Open archive", onOpenArchive)
      DrawerIconButton(GajaeGlyph.RefreshCw, "Reload workspaces and conversations", onRefresh, enabled = !refreshing,
        iconModifier = if (refreshing) Modifier.rotate(spin()) else Modifier)
      DrawerIconButton(GajaeGlyph.Bug, "File an issue", { openLink(ISSUES_URL) })
      Box {
        var open by remember { mutableStateOf(false) }
        DrawerIconButton(GajaeGlyph.Ellipsis, "More actions", { open = true })
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
          Text(serverOrigin.removePrefix("https://").removePrefix("http://"), color = palette.mutedForeground,
            fontSize = 11.sp, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
          menu.forEach { (label, glyph, action) ->
            DropdownMenuItem(text = { Text(label) }, leadingIcon = { GajaeIcon(glyph) }, onClick = { open = false; action() })
          }
        }
      }
      Text("v${BuildConfig.VERSION_NAME}", color = palette.mutedForeground.copy(alpha = 0.5f), fontSize = 10.sp,
        maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.End,
        modifier = Modifier.weight(1f).clickable(role = Role.Button) { openLink(REPOSITORY_URL) }.padding(4.dp))
    }
  }
}

@Composable
private fun spin(): Float {
  val angle by rememberInfiniteTransition(label = "refresh")
    .animateFloat(0f, 360f, infiniteRepeatable(tween(1000, easing = LinearEasing)), label = "refresh")
  return angle
}

/** The web's ambient ring: its arc is what is left, and a dashed track means there is no reading. */
@Composable
private fun QuotaRing(quota: GajaeProviderQuota) {
  val palette = GajaeTheme.palette
  var open by remember { mutableStateOf(false) }
  val remaining = if (quota.status == "ok") (100 - quota.usedPercent).coerceIn(0.0, 100.0) else null
  val summary = if (remaining == null) quota.label else "${quota.label}: ${Math.round(remaining)}% left"
  val color = when {
    remaining == null || remaining > 50 -> Color(0xFF00C950)
    remaining > 10 -> Color(0xFFF0B100)
    else -> Color(0xFFFB2C36)
  }
  Box(
    Modifier.size(22.dp).clip(CircleShape).clickable(role = Role.Button) { open = true }
      .semantics { contentDescription = summary },
    contentAlignment = Alignment.Center,
  ) {
    Canvas(Modifier.size(22.dp)) {
      val width = 2.dp.toPx()
      val origin = Offset(width / 2, width / 2)
      val arc = Size(size.width - width, size.height - width)
      val dash = (Math.PI * arc.width / 16).toFloat()
      drawArc(palette.border, 0f, 360f, false, origin, arc,
        style = Stroke(width, pathEffect = if (remaining == null) PathEffect.dashPathEffect(floatArrayOf(dash, dash)) else null))
      if (remaining != null && remaining > 0) {
        drawArc(color, -90f, (3.6 * remaining).toFloat(), false, origin, arc, style = Stroke(width, cap = StrokeCap.Round))
      }
    }
    if (canonicalLogoProvider(quota.provider) != null) {
      ProviderLogo(quota.provider, size = 12.dp)
    } else {
      Text(quota.label.take(1).uppercase(), color = palette.mutedForeground, fontSize = 10.sp, lineHeight = 10.sp,
        fontWeight = FontWeight.SemiBold)
    }
    if (quota.status == "reauth") {
      Box(
        Modifier.align(Alignment.BottomEnd).size(6.dp)
          .background(palette.destructive, CircleShape)
          .border(1.dp, palette.sidebar, CircleShape),
      )
    }
    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
      Column(Modifier.padding(horizontal = 12.dp, vertical = 4.dp)) {
        Text(summary, color = palette.foreground, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
        val note = when (quota.status) {
          "ok" -> null
          "reauth" -> "Sign in again to read usage"
          "loading" -> "Loading usage…"
          else -> "Usage could not be refreshed"
        }
        val resets = parseInstant(quota.resetAt)?.atZone(ZoneId.systemDefault())
          ?.format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT))?.let { "Resets $it" }
        listOfNotNull(quota.summary.ifBlank { null }, resets, note).forEach {
          Text(it, color = palette.mutedForeground, fontSize = 12.sp)
        }
      }
    }
  }
}
