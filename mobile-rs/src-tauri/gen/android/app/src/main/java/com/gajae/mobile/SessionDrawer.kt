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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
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

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun GajaeSessionDrawer(
  serverOrigin: String,
  projects: List<GajaeProject>,
  loadingProjects: Boolean,
  activeSessionId: String?,
  runningSessions: Map<String, Boolean>,
  defaultUseWorktree: Boolean,
  onSelectSession: (GajaeSessionSummary) -> Unit,
  onCreateSession: (GajaeProject, Boolean) -> Unit,
  onManageSession: (GajaeSessionSummary) -> Unit,
  onRefresh: () -> Unit,
  onOpenGit: () -> Unit,
  onOpenJobs: () -> Unit,
  onOpenSettings: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var query by remember { mutableStateOf("") }
  var showArchived by remember { mutableStateOf(false) }

  val filteredProjects = remember(projects, query, showArchived) {
    val q = query.trim().lowercase()
    projects.mapNotNull { proj ->
      val sessions = proj.sessions.filter { s ->
        val archiveMatch = if (showArchived) true else !s.archived
        val queryMatch = q.isEmpty() ||
          s.title.lowercase().contains(q) ||
          proj.name.lowercase().contains(q)
        archiveMatch && queryMatch
      }
      if (q.isEmpty() || sessions.isNotEmpty() || proj.name.lowercase().contains(q)) {
        proj.copy(sessions = sessions)
      } else null
    }
  }

  ModalDrawerSheet(
    drawerContainerColor = palette.sidebar,
    drawerContentColor = palette.foreground,
    modifier = Modifier.width(310.dp),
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
          .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Column(modifier = Modifier.weight(1f)) {
          Text("Gajae", color = palette.primary, fontWeight = FontWeight.Bold, fontSize = 19.sp)
          Text(
            serverOrigin.removePrefix("https://").removePrefix("http://"),
            color = palette.mutedForeground,
            fontSize = 11.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        TextButton(onClick = onRefresh) {
          Text("Refresh", color = palette.primary, fontSize = 12.sp)
        }
      }

      // Search & archive toggle
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        OutlinedTextField(
          value = query,
          onValueChange = { query = it },
          placeholder = { Text("Filter sessions…", fontSize = 12.sp, color = palette.mutedForeground) },
          singleLine = true,
          colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = palette.primary,
            unfocusedBorderColor = palette.border,
            focusedContainerColor = palette.card,
            unfocusedContainerColor = palette.card,
            focusedTextColor = palette.foreground,
            unfocusedTextColor = palette.foreground,
          ),
          shape = RoundedCornerShape(10.dp),
          modifier = Modifier.weight(1f),
        )
        Surface(
          color = if (showArchived) palette.primary else palette.card,
          shape = RoundedCornerShape(8.dp),
          modifier = Modifier
            .border(1.dp, if (showArchived) palette.primary else palette.border, RoundedCornerShape(8.dp))
            .clickable { showArchived = !showArchived },
        ) {
          Text(
            text = if (showArchived) "All" else "Active",
            color = if (showArchived) palette.primaryForeground else palette.mutedForeground,
            fontSize = 11.sp,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 10.dp),
          )
        }
      }

      Spacer(Modifier.height(8.dp))
      HorizontalDivider(color = palette.border)

      if (loadingProjects && projects.isEmpty()) {
        Box(modifier = Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
          CircularProgressIndicator(modifier = Modifier.size(24.dp), color = palette.primary)
        }
      } else {
        LazyColumn(modifier = Modifier.weight(1f)) {
          filteredProjects.forEach { proj ->
            item(key = "header-${proj.id}") {
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(
                  text = proj.name,
                  color = palette.mutedForeground,
                  fontSize = 11.sp,
                  fontWeight = FontWeight.SemiBold,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f),
                )
                Text(
                  text = "+ New",
                  color = palette.primary,
                  fontSize = 11.sp,
                  fontWeight = FontWeight.Medium,
                  modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { onCreateSession(proj, defaultUseWorktree) }
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                )
              }
            }
            items(proj.sessions, key = { it.id }) { session ->
              val selected = session.id == activeSessionId
              val isRunning = runningSessions[session.id] == true
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(horizontal = 8.dp, vertical = 1.dp)
                  .clip(RoundedCornerShape(8.dp))
                  .background(if (selected) palette.card else palette.sidebar)
                  .combinedClickable(
                    onClick = { onSelectSession(session) },
                    onLongClick = { onManageSession(session) },
                  )
                  .padding(horizontal = 10.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                if (isRunning) {
                  Box(
                    modifier = Modifier
                      .size(7.dp)
                      .clip(CircleShape)
                      .background(palette.success),
                  )
                }
                Text(
                  text = session.title,
                  color = if (selected) palette.foreground else palette.foreground.copy(alpha = 0.85f),
                  fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                  fontSize = 13.sp,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f),
                )
                if (session.archived) {
                  Text("Arch", color = palette.mutedForeground, fontSize = 9.sp)
                }
                Text(
                  text = "⋮",
                  color = palette.mutedForeground,
                  fontSize = 16.sp,
                  modifier = Modifier
                    .clickable { onManageSession(session) }
                    .padding(horizontal = 4.dp),
                )
              }
            }
          }
        }
      }

      HorizontalDivider(color = palette.border)
      // Bottom navigation bar inside drawer
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 8.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceEvenly,
      ) {
        DrawerFooterButton("Git", onClick = onOpenGit)
        DrawerFooterButton("Jobs", onClick = onOpenJobs)
        DrawerFooterButton("Settings", onClick = onOpenSettings)
      }
    }
  }
}

@Composable
private fun DrawerFooterButton(label: String, onClick: () -> Unit) {
  val palette = GajaeTheme.palette
  Surface(
    color = palette.card,
    shape = RoundedCornerShape(8.dp),
    modifier = Modifier
      .border(1.dp, palette.border, RoundedCornerShape(8.dp))
      .clickable(onClick = onClick),
  ) {
    Text(
      text = label,
      color = palette.foreground,
      fontSize = 12.sp,
      fontWeight = FontWeight.Medium,
      modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
    )
  }
}
