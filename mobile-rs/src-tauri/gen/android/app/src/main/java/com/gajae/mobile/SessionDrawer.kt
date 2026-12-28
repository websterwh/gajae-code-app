package com.gajae.mobile

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Full 1:1 sidebar drawer mirroring src/components/sidebar/:
 * - Nav tabs: Projects, Work, Archive
 * - Provider quota rings
 * - Search + Quick Chat + New Project + Scratch Workspace
 * - Scheduled tasks summary strip
 * - Project CRUD menu (Star, Rename, Permissions, Archive/Restore, Delete)
 * - Session pagination (Load more) + Worktree toggle
 * - Session context menu (Star, Rename, Regenerate Title, Move, Fork, Export, Archive/Restore, Delete)
 * - Footer: Stats, ACP, Account, Settings
 */
@OptIn(ExperimentalFoundationApi::class)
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
  onArchiveIdle: () -> Unit,
  onRefresh: () -> Unit,
  onOpenGit: () -> Unit,
  onOpenJobs: () -> Unit,
  onOpenStats: () -> Unit,
  onOpenAcp: () -> Unit,
  onOpenSchedules: () -> Unit,
  onOpenCommandPalette: () -> Unit,
  onOpenSettings: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var navTab by remember { mutableStateOf(0) } // 0=Projects, 1=Work, 2=Archive
  var query by remember { mutableStateOf("") }
  var collapsedProjects by remember { mutableStateOf(setOf<String>()) }

  val q = query.trim().lowercase()
  val sortedProjects = remember(projects, q) {
    projects
      .filter { !it.isArchived }
      .sortedWith(compareByDescending<GajaeProject> { it.isStarred }.thenBy { it.name.lowercase() })
      .mapNotNull { proj ->
        val sessions = proj.sessions
          .filter { s ->
            !s.archived && (q.isEmpty() || s.title.lowercase().contains(q) || proj.name.lowercase().contains(q))
          }
          .sortedWith(compareByDescending<GajaeSessionSummary> { it.isStarred })
        if (q.isEmpty() || sessions.isNotEmpty() || proj.name.lowercase().contains(q)) {
          proj.copy(sessions = sessions)
        } else null
      }
  }

  val workSessions = remember(projects, runningSessions, attentionSessions, q) {
    projects.flatMap { it.sessions }
      .filter { s ->
        !s.archived && (runningSessions[s.id] == true || s.id in attentionSessions || s.isStarred) &&
          (q.isEmpty() || s.title.lowercase().contains(q) || s.projectName.lowercase().contains(q))
      }
      .sortedWith(
        compareByDescending<GajaeSessionSummary> { it.id in attentionSessions }
          .thenByDescending { runningSessions[it.id] == true }
          .thenByDescending { it.isStarred }
      )
  }

  ModalDrawerSheet(
    drawerContainerColor = palette.sidebar,
    drawerContentColor = palette.foreground,
    modifier = Modifier.width(326.dp),
  ) {
    Column(
      modifier = Modifier
        .fillMaxHeight()
        .statusBarsPadding()
        .navigationBarsPadding(),
    ) {
      // Header
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Column(modifier = Modifier.weight(1f)) {
          Text("Gajae", color = palette.primary, fontWeight = FontWeight.Bold, fontSize = 19.sp)
          Text(
            serverOrigin.removePrefix("https://").removePrefix("http://"),
            color = palette.mutedForeground,
            fontSize = 10.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
          TextButton(onClick = onOpenCommandPalette) {
            Text("Search", color = palette.foreground, fontSize = 11.sp)
          }
          TextButton(onClick = onRefresh) {
            Text("Refresh", color = palette.primary, fontSize = 11.sp)
          }
        }
      }

      // Provider Quota Rings
      if (quotas.isNotEmpty()) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 2.dp),
          horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          quotas.take(3).forEach { qItem ->
            GajaeProgressRing(
              percent = qItem.usedPercent,
              size = 18.dp,
              strokeWidth = 2.5.dp,
              label = "${qItem.label} ${qItem.usedPercent.toInt()}%",
            )
          }
        }
      }

      // Quick actions row
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        GajaeFilterChip("+ Project", selected = false, onClick = onNewProject)
        GajaeFilterChip("Quick chat", selected = false, onClick = onQuickChat)
        GajaeFilterChip("Scratch", selected = false, onClick = onScratchWorkspace)
      }

      // Filter input
      OutlinedTextField(
        value = query,
        onValueChange = { query = it },
        placeholder = { Text("Filter projects or sessions…", fontSize = 12.sp, color = palette.mutedForeground) },
        singleLine = true,
        shape = RoundedCornerShape(10.dp),
        colors = OutlinedTextFieldDefaults.colors(
          focusedBorderColor = palette.primary,
          unfocusedBorderColor = palette.border,
          focusedContainerColor = palette.card,
          unfocusedContainerColor = palette.card,
          focusedTextColor = palette.foreground,
          unfocusedTextColor = palette.foreground,
        ),
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp),
      )

      // Navigation tabs
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        val runningCount = runningSessions.count { it.value }
        GajaeFilterChip("Projects (${sortedProjects.size})", navTab == 0) { navTab = 0 }
        GajaeFilterChip(
          if (runningCount > 0) "Work ($runningCount)" else "Work",
          navTab == 1,
        ) { navTab = 1 }
        GajaeFilterChip(
          "Archive (${archivedSessions.size + archivedProjects.size})",
          navTab == 2,
        ) { navTab = 2 }
      }

      // Scheduled tasks banner
      if (schedules.isNotEmpty()) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onOpenSchedules)
            .background(palette.primary.copy(alpha = 0.08f))
            .padding(horizontal = 14.dp, vertical = 6.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text("Scheduled tasks (${schedules.size})", color = palette.primary, fontSize = 11.sp, fontWeight = FontWeight.Medium)
          Text("Manage →", color = palette.primary, fontSize = 11.sp)
        }
      }

      HorizontalDivider(color = palette.border)

      // Content
      if (loadingProjects && projects.isEmpty()) {
        GajaeLoadingRow("Loading workspaces…")
        Spacer(Modifier.weight(1f))
      } else {
        LazyColumn(modifier = Modifier.weight(1f)) {
          when (navTab) {
            0 -> {
              if (sortedProjects.isEmpty()) {
                item {
                  GajaeEmptyState(
                    title = if (q.isNotEmpty()) "No matching projects" else "No projects yet",
                    subtitle = "Tap + Project or Scratch to start.",
                  )
                }
              }
              sortedProjects.forEach { proj ->
                val isCollapsed = proj.id in collapsedProjects && q.isEmpty()
                item(key = "proj-${proj.id}") {
                  var projMenu by remember { mutableStateOf(false) }
                  Row(
                    modifier = Modifier
                      .fillMaxWidth()
                      .background(palette.muted.copy(alpha = 0.4f))
                      .clickable {
                        collapsedProjects = if (isCollapsed) collapsedProjects - proj.id else collapsedProjects + proj.id
                      }
                      .padding(start = 12.dp, end = 6.dp, top = 7.dp, bottom = 7.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Row(
                      modifier = Modifier.weight(1f),
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                      Text(if (isCollapsed) "▸" else "▾", color = palette.mutedForeground, fontSize = 11.sp)
                      if (proj.isStarred) Text("★", color = palette.primary, fontSize = 11.sp)
                      Text(
                        proj.name,
                        color = palette.foreground,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                      )
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                      Text(
                        text = if (defaultUseWorktree) "+ WT" else "+",
                        color = palette.primary,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                          .clip(RoundedCornerShape(6.dp))
                          .clickable { onCreateSession(proj, defaultUseWorktree) }
                          .padding(horizontal = 6.dp, vertical = 3.dp),
                      )
                      Box {
                        Text(
                          "⋮",
                          color = palette.mutedForeground,
                          fontSize = 14.sp,
                          modifier = Modifier
                            .clickable { projMenu = true }
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                        )
                        DropdownMenu(expanded = projMenu, onDismissRequest = { projMenu = false }) {
                          DropdownMenuItem(
                            text = { Text("New session") },
                            onClick = { projMenu = false; onCreateSession(proj, false) },
                          )
                          DropdownMenuItem(
                            text = { Text("New worktree session") },
                            onClick = { projMenu = false; onCreateSession(proj, true) },
                          )
                          DropdownMenuItem(
                            text = { Text(if (proj.isStarred) "Unstar project" else "Star project") },
                            onClick = { projMenu = false; onProjectAction(proj, "star") },
                          )
                          DropdownMenuItem(
                            text = { Text("Rename project") },
                            onClick = { projMenu = false; onProjectAction(proj, "rename") },
                          )
                          DropdownMenuItem(
                            text = { Text("Permissions") },
                            onClick = { projMenu = false; onProjectAction(proj, "permissions") },
                          )
                          DropdownMenuItem(
                            text = { Text("Archive project") },
                            onClick = { projMenu = false; onProjectAction(proj, "archive") },
                          )
                          DropdownMenuItem(
                            text = { Text("Delete project", color = palette.destructive) },
                            onClick = { projMenu = false; onProjectAction(proj, "delete") },
                          )
                        }
                      }
                    }
                  }
                }
                if (!isCollapsed) {
                  items(proj.sessions, key = { "sess-${it.id}" }) { session ->
                    DrawerSessionRow(
                      session = session,
                      isActive = session.id == activeSessionId,
                      isRunning = runningSessions[session.id] == true,
                      needsAttention = session.id in attentionSessions,
                      onClick = { onSelectSession(session) },
                      onAction = { action -> onSessionAction(session, action) },
                    )
                  }
                  if (proj.hasMoreSessions && q.isEmpty()) {
                    item(key = "more-${proj.id}") {
                      Text(
                        "Load more sessions (${proj.sessions.size}/${proj.totalSessions})",
                        color = palette.primary,
                        fontSize = 11.sp,
                        modifier = Modifier
                          .fillMaxWidth()
                          .clickable { onLoadMoreSessions(proj) }
                          .padding(horizontal = 24.dp, vertical = 8.dp),
                      )
                    }
                  }
                }
              }
            }
            1 -> {
              if (workSessions.isEmpty()) {
                item {
                  GajaeEmptyState(
                    title = "No active or starred sessions",
                    subtitle = "Running, attention-needed, and starred chats appear here.",
                  )
                }
              }
              items(workSessions, key = { "work-${it.id}" }) { session ->
                DrawerSessionRow(
                  session = session,
                  isActive = session.id == activeSessionId,
                  isRunning = runningSessions[session.id] == true,
                  needsAttention = session.id in attentionSessions,
                  showProject = true,
                  onClick = { onSelectSession(session) },
                  onAction = { action -> onSessionAction(session, action) },
                )
              }
            }
            2 -> {
              item {
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                  horizontalArrangement = Arrangement.SpaceBetween,
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Text("Archived items", color = palette.mutedForeground, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                  Text(
                    "Archive idle",
                    color = palette.primary,
                    fontSize = 11.sp,
                    modifier = Modifier.clickable(onClick = onArchiveIdle),
                  )
                }
              }
              if (archivedProjects.isNotEmpty()) {
                item {
                  Text(
                    "PROJECTS (${archivedProjects.size})",
                    color = palette.mutedForeground,
                    fontSize = 10.sp,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                  )
                }
                items(archivedProjects, key = { "ap-${it.id}" }) { proj ->
                  Row(
                    modifier = Modifier
                      .fillMaxWidth()
                      .padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Text(proj.name, color = palette.mutedForeground, fontSize = 13.sp, modifier = Modifier.weight(1f))
                    Text(
                      "Restore",
                      color = palette.primary,
                      fontSize = 11.sp,
                      modifier = Modifier.clickable { onProjectAction(proj, "restore") },
                    )
                  }
                }
              }
              if (archivedSessions.isEmpty() && archivedProjects.isEmpty()) {
                item { GajaeEmptyState("Archive is empty") }
              } else {
                items(archivedSessions, key = { "as-${it.id}" }) { session ->
                  DrawerSessionRow(
                    session = session,
                    isActive = session.id == activeSessionId,
                    isRunning = false,
                    needsAttention = false,
                    showProject = true,
                    onClick = { onSelectSession(session) },
                    onAction = { action -> onSessionAction(session, action) },
                  )
                }
              }
            }
          }
        }
      }

      HorizontalDivider(color = palette.border)

      // Footer navigation
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 6.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceEvenly,
      ) {
        TextButton(onClick = onOpenGit) { Text("Git", color = palette.foreground, fontSize = 12.sp) }
        TextButton(onClick = onOpenJobs) { Text("Jobs", color = palette.foreground, fontSize = 12.sp) }
        TextButton(onClick = onOpenStats) { Text("Stats", color = palette.foreground, fontSize = 12.sp) }
        TextButton(onClick = onOpenAcp) { Text("ACP", color = palette.foreground, fontSize = 12.sp) }
      }
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .background(palette.muted.copy(alpha = 0.35f))
          .clickable(onClick = onOpenSettings)
          .padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Box(
            modifier = Modifier
              .size(22.dp)
              .clip(CircleShape)
              .background(palette.primary),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              (userLabel?.firstOrNull() ?: 'G').uppercase(),
              color = palette.primaryForeground,
              fontSize = 11.sp,
              fontWeight = FontWeight.Bold,
            )
          }
          Text(
            userLabel ?: "Account",
            color = palette.foreground,
            fontSize = 12.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        Text("Settings", color = palette.primary, fontSize = 12.sp, fontWeight = FontWeight.Medium)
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
  showProject: Boolean = false,
  onClick: () -> Unit,
  onAction: (String) -> Unit,
) {
  val palette = GajaeTheme.palette
  var menuOpen by remember { mutableStateOf(false) }

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .background(if (isActive) palette.primary.copy(alpha = 0.14f) else palette.sidebar)
      .combinedClickable(
        onClick = onClick,
        onLongClick = { menuOpen = true },
      )
      .padding(start = 16.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(7.dp),
  ) {
    ProviderBadge(session.provider, size = 18.dp)
    Column(modifier = Modifier.weight(1f)) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        if (session.isStarred) Text("★", color = palette.primary, fontSize = 10.sp)
        Text(
          text = session.title,
          color = if (isActive) palette.primary else palette.foreground,
          fontSize = 12.sp,
          fontWeight = if (isActive) FontWeight.SemiBold else FontWeight.Normal,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      if (showProject || !session.worktreePath.isNullOrBlank()) {
        Text(
          text = buildString {
            if (showProject) append(session.projectName)
            if (!session.worktreePath.isNullOrBlank()) {
              if (isNotEmpty()) append(" · ")
              append("worktree")
            }
          },
          color = palette.mutedForeground,
          fontSize = 10.sp,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    when {
      needsAttention -> StatusDot(palette.destructive, 7.dp)
      isRunning -> CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.5.dp, color = palette.primary)
    }
    Box {
      Text(
        "⋮",
        color = palette.mutedForeground,
        fontSize = 14.sp,
        modifier = Modifier
          .clickable { menuOpen = true }
          .padding(horizontal = 6.dp, vertical = 2.dp),
      )
      DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
        DropdownMenuItem(
          text = { Text(if (session.isStarred) "Unstar" else "Star") },
          onClick = { menuOpen = false; onAction("star") },
        )
        DropdownMenuItem(
          text = { Text("Rename") },
          onClick = { menuOpen = false; onAction("rename") },
        )
        DropdownMenuItem(
          text = { Text("Regenerate title") },
          onClick = { menuOpen = false; onAction("regen_title") },
        )
        DropdownMenuItem(
          text = { Text("Fork session") },
          onClick = { menuOpen = false; onAction("fork") },
        )
        DropdownMenuItem(
          text = { Text("Move to folder…") },
          onClick = { menuOpen = false; onAction("move") },
        )
        DropdownMenuItem(
          text = { Text("Export transcript") },
          onClick = { menuOpen = false; onAction("export") },
        )
        DropdownMenuItem(
          text = { Text(if (session.archived) "Restore session" else "Archive session") },
          onClick = { menuOpen = false; onAction(if (session.archived) "restore" else "archive") },
        )
        DropdownMenuItem(
          text = { Text("Delete permanently", color = palette.destructive) },
          onClick = { menuOpen = false; onAction("delete") },
        )
      }
    }
  }
}
