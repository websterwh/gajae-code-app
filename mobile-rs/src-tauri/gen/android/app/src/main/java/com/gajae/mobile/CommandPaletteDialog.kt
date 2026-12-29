package com.gajae.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

/**
 * Full-screen Command Palette matching the web CommandPalette:
 * searches sessions, live SSE full-text messages, git branches, git commits,
 * git actions, and quick navigation actions.
 */
@Composable
internal fun CommandPaletteDialog(
  api: GajaeApiClient,
  projects: List<GajaeProject>,
  activeProject: GajaeProject?,
  onSelectSession: (GajaeSessionSummary) -> Unit,
  onSelectSearchHit: (GajaeSearchHit) -> Unit,
  onQuickAction: (String) -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var query by remember { mutableStateOf("") }
  var scope by remember { mutableStateOf(0) } // 0=All, 1=Sessions, 2=Messages, 3=Git
  var branches by remember { mutableStateOf<List<String>>(emptyList()) }
  var commits by remember { mutableStateOf<List<GajaeGitCommit>>(emptyList()) }
  var searching by remember { mutableStateOf(false) }
  var searchError by remember { mutableStateOf<String?>(null) }
  var gitError by remember { mutableStateOf<String?>(null) }
  val messageHits = remember { mutableStateListOf<GajaeSearchHit>() }

  LaunchedEffect(activeProject?.id) {
    val pid = activeProject?.id ?: return@LaunchedEffect
    api.fetchGitBranches(pid) { res -> res.onSuccess { branches = it }.onFailure { gitError = it.message } }
    api.fetchGitCommits(pid, limit = 15) { res -> res.onSuccess { commits = it }.onFailure { gitError = it.message } }
  }

  LaunchedEffect(query, scope) {
    val q = query.trim()
    searchError = null
    if ((scope == 0 || scope == 2) && q.length >= 2) {
      messageHits.clear()
      searching = true
      api.searchSessionsFullText(
        query = q,
        onHit = { hit -> if (messageHits.size < 40) messageHits.add(hit) },
        onDone = { res ->
          searching = false
          res.onFailure { searchError = it.message }
        },
      )
    } else {
      searching = false
      if (q.length < 2) messageHits.clear()
    }
  }

  val q = query.trim().lowercase()
  val allSessions = remember(projects) { projects.flatMap { it.sessions } }
  val filteredSessions = allSessions.filter {
    q.isEmpty() || it.title.lowercase().contains(q) || it.projectName.lowercase().contains(q)
  }.take(25)

  val quickActions = listOf(
    "new_session" to "New session",
    "quick_chat" to "Start quick chat",
    "new_project" to "New / clone project",
    "scratch" to "Open scratch workspace",
    "git" to "Open Git panel",
    "jobs" to "Open Jobs / Agent sidebar",
    "stats" to "Open Usage Stats",
    "acp" to "Open ACP Agents",
    "btw" to "Ask /btw side question",
    "settings" to "Open Settings",
  ).filter { q.isEmpty() || it.second.lowercase().contains(q) }

  val filteredBranches = branches.filter { q.isEmpty() || it.lowercase().contains(q) }.take(15)
  val filteredCommits = commits.filter {
    q.isEmpty() || it.message.lowercase().contains(q) || it.shortHash.contains(q)
  }.take(10)

  Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
    Surface(modifier = Modifier.fillMaxSize(), color = palette.background) {
      Column(
        modifier = Modifier
          .fillMaxSize()
          .statusBarsPadding()
          .navigationBarsPadding(),
      ) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(palette.sidebar)
            .padding(horizontal = 12.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            placeholder = { Text("Search sessions, messages, git, actions…", fontSize = 13.sp) },
            singleLine = true,
            modifier = Modifier.weight(1f),
          )
          TextButton(onClick = onDismiss) { Text("Close", color = palette.mutedForeground) }
        }
        GajaePillTabs(listOf("All", "Sessions", "Messages", "Git"), scope) { scope = it }
        HorizontalDivider(color = palette.border)

        LazyColumn(modifier = Modifier.weight(1f).padding(horizontal = 12.dp)) {
          if (scope == 0 && quickActions.isNotEmpty()) {
            item { PaletteSectionHeader("Quick Actions") }
            items(quickActions, key = { it.first }) { (id, label) ->
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable { onQuickAction(id); onDismiss() }
                  .padding(vertical = 10.dp, horizontal = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
              ) {
                Text(label, color = palette.foreground, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                Text("→", color = palette.primary, fontSize = 13.sp)
              }
              HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
            }
          }

          if (scope == 0 || scope == 1) {
            item { PaletteSectionHeader("Sessions (${filteredSessions.size})") }
            items(filteredSessions, key = { "s-${it.id}" }) { s ->
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable { onSelectSession(s); onDismiss() }
                  .padding(vertical = 9.dp, horizontal = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                ProviderLogo(s.provider, size = 18.dp)
                Column(modifier = Modifier.weight(1f)) {
                  Text(s.title, color = palette.foreground, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                  Text(s.projectName, color = palette.mutedForeground, fontSize = 11.sp)
                }
                if (s.isStarred) Text("★", color = palette.primary, fontSize = 12.sp)
              }
              HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
            }
          }

          if (scope == 0 || scope == 2) {
            item {
              PaletteSectionHeader(if (searching) "Full-text matches (searching…)" else "Full-text matches (${messageHits.size})")
            }
            searchError?.let { item { GajaeErrorBanner(it) { searchError = null } } }
            if (messageHits.isEmpty() && q.length < 2) {
              item {
                Text(
                  "Type at least 2 characters to search conversation transcripts.",
                  color = palette.mutedForeground,
                  fontSize = 12.sp,
                  modifier = Modifier.padding(8.dp),
                )
              }
            }
            items(messageHits, key = { "hit-${it.sessionId}-${it.snippet.hashCode()}" }) { hit ->
              Column(
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable { onSelectSearchHit(hit); onDismiss() }
                  .padding(vertical = 9.dp, horizontal = 4.dp),
              ) {
                Text(hit.title, color = palette.foreground, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(hit.snippet, color = palette.mutedForeground, fontSize = 11.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
              }
              HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
            }
          }

          if ((scope == 0 || scope == 3) && activeProject != null) {
            item { PaletteSectionHeader("Git branches (${filteredBranches.size})") }
            gitError?.let { item { GajaeErrorBanner(it) { gitError = null } } }
            items(filteredBranches, key = { "br-$it" }) { br ->
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable {
                    api.checkoutBranch(activeProject.id, br) { res ->
                      res.onSuccess { onDismiss() }.onFailure { gitError = it.message }
                    }
                  }
                  .padding(vertical = 9.dp, horizontal = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
              ) {
                Text(br, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 12.sp)
                Text("Checkout", color = palette.primary, fontSize = 11.sp)
              }
              HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
            }
            item { PaletteSectionHeader("Recent commits (${filteredCommits.size})") }
            items(filteredCommits, key = { "c-${it.hash}" }) { c ->
              Column(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp, horizontal = 4.dp)) {
                Text("${c.shortHash}  ${c.message}", color = palette.foreground, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("${c.author} · ${c.date}", color = palette.mutedForeground, fontSize = 10.sp)
              }
              HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
            }
          }
        }
      }
    }
  }
}

@Composable
private fun PaletteSectionHeader(title: String) {
  val palette = GajaeTheme.palette
  Text(
    text = title.uppercase(),
    color = palette.mutedForeground,
    fontSize = 10.sp,
    fontWeight = FontWeight.SemiBold,
    modifier = Modifier.padding(top = 12.dp, bottom = 4.dp, start = 4.dp),
  )
}
