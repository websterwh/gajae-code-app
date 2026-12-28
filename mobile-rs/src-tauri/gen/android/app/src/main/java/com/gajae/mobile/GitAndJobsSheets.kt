package com.gajae.mobile

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import org.json.JSONObject

/**
 * Unified 6-tab Agent Sidebar matching src/components/agent-sidebar/:
 * Git, Jobs, Exports, Environment, Stats, Browser.
 */
@Composable
internal fun AgentSidebarFullScreenDialog(
  initialTab: Int = 0,
  project: GajaeProject?,
  activeSession: GajaeSessionSummary?,
  activeModel: String?,
  serverOrigin: String,
  api: GajaeApiClient,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var tab by remember { mutableStateOf(initialTab.coerceIn(0, 5)) }
  val tabs = listOf("Git", "Jobs", "Exports", "Env", "Stats", "Browser")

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
            .padding(horizontal = 14.dp, vertical = 10.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Column(modifier = Modifier.weight(1f)) {
            Text(
              "Agent Panel${project?.let { " · ${it.name}" } ?: ""}",
              color = palette.foreground,
              fontWeight = FontWeight.SemiBold,
              fontSize = 15.sp,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            activeSession?.let {
              Text(it.title, color = palette.mutedForeground, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
          }
          TextButton(onClick = onDismiss) { Text("Done", color = palette.primary) }
        }
        GajaePillTabs(tabs, tab) { tab = it }
        HorizontalDivider(color = palette.border)

        Box(modifier = Modifier.weight(1f)) {
          when (tab) {
            0 -> if (project != null) GitPanelContent(project, activeSession, api) else GajaeEmptyState("No project selected")
            1 -> JobsPanelContent(project, api)
            2 -> ExportsPanelContent(activeSession, api)
            3 -> EnvironmentPanelContent(project, activeSession, activeModel, serverOrigin, api)
            4 -> SessionStatsPanelContent(activeSession, api)
            5 -> BrowserPanelContent(api)
          }
        }
      }
    }
  }
}

@Composable
internal fun GitStatusFullScreenDialog(
  project: GajaeProject,
  api: GajaeApiClient,
  onDismiss: () -> Unit,
) = AgentSidebarFullScreenDialog(0, project, null, null, "", api, onDismiss)

@Composable
internal fun JobsFullScreenDialog(
  defaultProjectPath: String,
  api: GajaeApiClient,
  onDismiss: () -> Unit,
) = AgentSidebarFullScreenDialog(
  initialTab = 1,
  project = if (defaultProjectPath.isNotBlank()) GajaeProject(defaultProjectPath, defaultProjectPath.substringAfterLast('/'), defaultProjectPath, emptyList()) else null,
  activeSession = null,
  activeModel = null,
  serverOrigin = "",
  api = api,
  onDismiss = onDismiss,
)

@Composable
private fun GitPanelContent(project: GajaeProject, session: GajaeSessionSummary?, api: GajaeApiClient) {
  // The server refuses a session of another project, and ACP sessions have no worktree.
  val sessionId = session?.takeIf { it.projectId == project.id && !isAcpSession(it.id) }?.id
  val palette = GajaeTheme.palette
  var status by remember { mutableStateOf<GajaeGitStatus?>(null) }
  var branches by remember { mutableStateOf<List<String>>(emptyList()) }
  var commits by remember { mutableStateOf<List<GajaeGitCommit>>(emptyList()) }
  var diffText by remember { mutableStateOf<String?>(null) }
  var diffTitle by remember { mutableStateOf("Diff") }
  var showBranches by remember { mutableStateOf(false) }
  var commitMsg by remember { mutableStateOf("") }
  var loading by remember { mutableStateOf(true) }
  var busy by remember { mutableStateOf(false) }
  var notice by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    loading = true
    error = null
    api.fetchGitStatus(project.id, sessionId) { res ->
      loading = false
      res.onSuccess { st ->
        status = st
        // Both fail in a folder that has nothing to list yet.
        if (st.isRepository) {
          api.fetchGitBranches(project.id) { r -> r.onSuccess { branches = it }.onFailure { error = it.message } }
        }
        if (st.hasCommits) {
          api.fetchGitCommits(project.id, limit = 20) { r -> r.onSuccess { commits = it }.onFailure { error = it.message } }
        }
      }.onFailure { error = it.message ?: "Failed to load git status." }
    }
  }

  LaunchedEffect(project.id, sessionId) { refresh() }

  Column(modifier = Modifier.fillMaxSize()) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .horizontalScroll(rememberScrollState())
        .padding(horizontal = 12.dp, vertical = 8.dp),
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      GajaeFilterChip(status?.branch ?: "Branch", selected = false) { showBranches = true }
      GajaeFilterChip("Refresh", selected = false) { refresh() }
      GajaeFilterChip("Fetch", selected = false) {
        busy = true
        api.gitAction(project.id, "fetch", sessionId) { res ->
          busy = false
          res.onSuccess { notice = "Fetched."; refresh() }.onFailure { error = it.message }
        }
      }
      GajaeFilterChip("Pull", selected = false) {
        busy = true
        api.gitAction(project.id, "pull", sessionId) { res ->
          busy = false
          res.onSuccess { notice = "Pulled."; refresh() }.onFailure { error = it.message }
        }
      }
      GajaeFilterChip("Push", selected = false) {
        busy = true
        api.gitAction(project.id, "push", sessionId) { res ->
          busy = false
          res.onSuccess { notice = "Pushed."; refresh() }.onFailure { error = it.message }
        }
      }
      GajaeFilterChip("Full diff", selected = false) {
        diffTitle = "All changes"
        api.fetchGitDiff(project.id, sessionId = sessionId) { res -> res.onSuccess { diffText = it }.onFailure { error = it.message } }
      }
    }

    LazyColumn(
      modifier = Modifier.weight(1f).padding(horizontal = 12.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      notice?.let { item { GajaeNoticeBanner(it) } }
      error?.let { item { GajaeErrorBanner(it) { error = null } } }
      if (loading && status == null) {
        item { GajaeLoadingRow("Loading git status…") }
      }
      status?.let { st ->
        item {
          GajaeSectionCard(title = "Working tree (${st.files.size})") {
            if (!st.isRepository) {
              Text("Not a git repository.", color = palette.mutedForeground, fontSize = 12.sp)
            } else if (st.files.isEmpty()) {
              Text("Clean working tree on ${st.branch}.", color = palette.mutedForeground, fontSize = 12.sp)
            } else {
              st.files.forEach { file ->
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .clickable {
                      diffTitle = file.path
                      api.fetchGitDiff(project.id, file.path, sessionId) { res ->
                        res.onSuccess { diffText = it }.onFailure { error = it.message }
                      }
                    }
                    .padding(vertical = 5.dp),
                  horizontalArrangement = Arrangement.SpaceBetween,
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Text(
                    "${file.status}  ${file.path}",
                    color = palette.foreground,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                  )
                  Text(
                    if (file.staged) "staged" else "diff",
                    color = if (file.staged) palette.success else palette.primary,
                    fontSize = 10.sp,
                  )
                }
                HorizontalDivider(color = palette.border.copy(alpha = 0.35f))
              }
            }
            if (st.isRepository) {
              Spacer(Modifier.height(4.dp))
              OutlinedTextField(
                value = commitMsg,
                onValueChange = { commitMsg = it },
                placeholder = { Text("Commit message…", fontSize = 12.sp) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
              )
              Button(
                onClick = {
                  if (commitMsg.isBlank()) return@Button
                  busy = true
                  api.gitCommit(project.id, commitMsg, sessionId) { res ->
                    busy = false
                    res.onSuccess {
                      commitMsg = ""
                      notice = "Committed."
                      refresh()
                    }.onFailure { error = it.message }
                  }
                },
                enabled = !busy && commitMsg.isNotBlank(),
                colors = ButtonDefaults.buttonColors(containerColor = palette.primary),
                modifier = Modifier.fillMaxWidth(),
              ) { Text("Commit staged changes") }
            }
          }
        }
      }

      if (commits.isNotEmpty()) {
        item {
          GajaeSectionCard(title = "Recent commits (${commits.size})") {
            commits.forEach { c ->
              Column(modifier = Modifier.padding(vertical = 4.dp)) {
                Text(
                  "${c.shortHash}  ${c.message}",
                  color = palette.foreground,
                  fontSize = 12.sp,
                  maxLines = 2,
                  overflow = TextOverflow.Ellipsis,
                )
                Text(
                  buildString {
                    append(c.author)
                    if (c.date.isNotBlank()) append(" · ").append(c.date)
                    if (c.stats.isNotBlank()) append(" · ").append(c.stats)
                  },
                  color = palette.mutedForeground,
                  fontSize = 10.sp,
                )
              }
              HorizontalDivider(color = palette.border.copy(alpha = 0.35f))
            }
          }
        }
      }
      item { Spacer(Modifier.height(12.dp)) }
    }
  }

  if (showBranches) {
    AlertDialog(
      onDismissRequest = { showBranches = false },
      containerColor = palette.card,
      title = { Text("Checkout branch", color = palette.foreground, fontWeight = FontWeight.SemiBold) },
      text = {
        LazyColumn(modifier = Modifier.heightIn(max = 300.dp)) {
          items(branches) { b ->
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .clickable {
                  showBranches = false
                  busy = true
                  api.checkoutBranch(project.id, b) { res ->
                    busy = false
                    res.onSuccess { notice = "Switched to $b"; refresh() }.onFailure { error = it.message }
                  }
                }
                .padding(vertical = 10.dp),
              horizontalArrangement = Arrangement.SpaceBetween,
            ) {
              Text(b, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 12.sp)
              if (b == status?.branch) Text("current", color = palette.primary, fontSize = 10.sp)
            }
          }
        }
      },
      confirmButton = { TextButton(onClick = { showBranches = false }) { Text("Close") } },
    )
  }

  diffText?.let { diff ->
    Dialog(onDismissRequest = { diffText = null }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
      Surface(modifier = Modifier.fillMaxSize(), color = palette.background) {
        Column(modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
          Row(
            modifier = Modifier.fillMaxWidth().background(palette.sidebar).padding(horizontal = 14.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(diffTitle, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            TextButton(onClick = { diffText = null }) { Text("Close", color = palette.primary) }
          }
          HorizontalDivider(color = palette.border)
          LazyColumn(modifier = Modifier.weight(1f).padding(8.dp)) {
            item { SelectionContainer { UnifiedDiffText(diff) } }
          }
        }
      }
    }
  }
}

@Composable
private fun JobsPanelContent(project: GajaeProject?, api: GajaeApiClient) {
  val palette = GajaeTheme.palette
  var jobs by remember { mutableStateOf<List<GajaeJob>>(emptyList()) }
  var showArchived by remember { mutableStateOf(false) }
  var newPrompt by remember { mutableStateOf("") }
  var selectedJob by remember { mutableStateOf<GajaeJob?>(null) }
  var jobEvents by remember { mutableStateOf<List<GajaeJobEvent>>(emptyList()) }
  var jobDiff by remember { mutableStateOf<String?>(null) }
  var turnMsg by remember { mutableStateOf("") }
  var loading by remember { mutableStateOf(true) }
  var notice by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    loading = true
    api.fetchJobs { res ->
      loading = false
      res.onSuccess { jobs = it }.onFailure { error = it.message }
    }
  }
  fun act(job: GajaeJob, action: String) {
    api.jobAction(job.id, action) { res ->
      res.onFailure { error = it.message }
      refresh()
    }
  }
  LaunchedEffect(Unit) { refresh() }

  val visible = jobs.filter { if (showArchived) true else !it.archived }

  LazyColumn(
    modifier = Modifier.fillMaxSize().padding(12.dp),
    verticalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    notice?.let { item { GajaeNoticeBanner(it) } }
    error?.let { item { GajaeErrorBanner(it) { error = null } } }
    item {
      GajaeSectionCard(title = "New background job") {
        OutlinedTextField(
          value = newPrompt,
          onValueChange = { newPrompt = it },
          placeholder = { Text("Describe the task for the job…", fontSize = 12.sp) },
          maxLines = 3,
          modifier = Modifier.fillMaxWidth(),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Button(
            onClick = {
              val path = project?.fullPath.orEmpty()
              if (path.isBlank() || newPrompt.isBlank()) { error = "Select a project and enter a prompt."; return@Button }
              api.createJob(path, newPrompt) { res ->
                res.onSuccess { newPrompt = ""; notice = "Job created."; refresh() }.onFailure { error = it.message }
              }
            },
            colors = ButtonDefaults.buttonColors(containerColor = palette.primary),
            modifier = Modifier.weight(1f),
          ) { Text("Start job") }
          OutlinedButton(onClick = { showArchived = !showArchived }) {
            Text(if (showArchived) "Hide archived" else "Show archived", fontSize = 11.sp)
          }
          OutlinedButton(onClick = { refresh() }) { Text("Refresh", fontSize = 11.sp) }
        }
      }
    }
    if (loading && jobs.isEmpty()) item { GajaeLoadingRow("Loading jobs…") }
    if (!loading && visible.isEmpty()) item { GajaeEmptyState("No jobs yet") }
    items(visible, key = { it.id }) { job ->
      GajaeSectionCard(
        title = job.status.uppercase(),
        trailing = {
          Text(job.id.take(8), color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
        },
      ) {
        Text(job.message, color = palette.foreground, fontSize = 13.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
        Text(job.projectPath, color = palette.mutedForeground, fontSize = 10.sp, fontFamily = FontFamily.Monospace, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Row(
          modifier = Modifier.horizontalScroll(rememberScrollState()),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          GajaeFilterChip("Details", selected = false) {
            selectedJob = job
            jobDiff = null
            jobEvents = emptyList()
            api.fetchJobEvents(job.id) { res ->
              if (selectedJob?.id == job.id) res.onSuccess { jobEvents = it }.onFailure { error = it.message }
            }
          }
          GajaeFilterChip("Diff", selected = false) {
            api.fetchJobGitDiff(job.id) { res ->
              res.onSuccess { selectedJob = job; jobDiff = it }.onFailure { error = it.message }
            }
          }
          if (job.status == "running") {
            GajaeFilterChip("Abort", selected = false) { act(job, "abort") }
          }
          if (job.archived) {
            GajaeFilterChip("Unarchive", selected = false) { act(job, "unarchive") }
          } else {
            GajaeFilterChip("Archive", selected = false) { act(job, "archive") }
          }
          GajaeFilterChip("Publish branch", selected = false) {
            api.publishJobBranch(job.id) { res -> res.onSuccess { notice = "Published." }.onFailure { error = it.message } }
          }
          GajaeFilterChip("Open PR", selected = false) {
            api.openJobPullRequest(job.id) { res -> res.onSuccess { notice = "Pull request opened: $it" }.onFailure { error = it.message } }
          }
        }
      }
    }
  }

  selectedJob?.let { job ->
    AlertDialog(
      onDismissRequest = { selectedJob = null },
      containerColor = palette.card,
      title = { Text("Job ${job.id.take(8)} · ${job.status}", color = palette.foreground, fontSize = 15.sp, fontWeight = FontWeight.SemiBold) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          val diff = jobDiff
          if (diff != null) {
            LazyColumn(modifier = Modifier.heightIn(max = 280.dp)) {
              item { SelectionContainer { UnifiedDiffText(diff) } }
            }
          } else {
            LazyColumn(modifier = Modifier.heightIn(max = 220.dp)) {
              if (jobEvents.isEmpty()) item { Text("No events yet.", color = palette.mutedForeground, fontSize = 12.sp) }
              items(jobEvents, key = { it.seq }) { ev ->
                Text("[${ev.type}] ${ev.summary}", color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
              }
            }
          }
          error?.let { GajaeErrorBanner(it) { error = null } }
          // Only the job's own session may continue it: a ready job takes a turn, an interrupted one resumes.
          val sessionId = job.sessionId
          val resumes = job.status == "interrupted"
          if (sessionId != null && (resumes || job.status == "ready")) {
            OutlinedTextField(
              value = turnMsg,
              onValueChange = { turnMsg = it },
              placeholder = { Text(if (resumes) "Message (optional)…" else "Send follow-up turn…", fontSize = 12.sp) },
              singleLine = true,
              modifier = Modifier.fillMaxWidth(),
            )
            Button(
              onClick = {
                val done: (Result<Unit>) -> Unit = { res ->
                  res.onSuccess {
                    turnMsg = ""
                    notice = if (resumes) "Job resumed." else "Turn sent."
                    selectedJob = null
                    refresh()
                  }.onFailure { error = it.message }
                }
                if (resumes) api.resumeJob(job.id, sessionId, turnMsg, done) else api.sendJobTurn(job.id, sessionId, turnMsg, done)
              },
              enabled = resumes || turnMsg.isNotBlank(),
              modifier = Modifier.fillMaxWidth(),
            ) { Text(if (resumes) "Resume job" else "Send turn") }
          }
        }
      },
      confirmButton = { TextButton(onClick = { selectedJob = null }) { Text("Close") } },
    )
  }
}

@Composable
private fun ExportsPanelContent(session: GajaeSessionSummary?, api: GajaeApiClient) {
  val context = LocalContext.current
  val palette = GajaeTheme.palette
  var content by remember { mutableStateOf<String?>(null) }
  var loading by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }

  Column(modifier = Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    if (session == null) {
      GajaeEmptyState("No session selected")
      return@Column
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      Button(
        onClick = {
          loading = true
          error = null
          api.exportSession(session.id) { res ->
            loading = false
            res.onSuccess { content = it }.onFailure { error = it.message }
          }
        },
        colors = ButtonDefaults.buttonColors(containerColor = palette.primary),
      ) { Text(if (loading) "Exporting…" else "Export transcript") }
      content?.let { text ->
        OutlinedButton(onClick = {
          val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, session.title)
            putExtra(Intent.EXTRA_TEXT, text)
          }
          context.startActivity(Intent.createChooser(intent, "Share transcript"))
        }) { Text("Share") }
      }
    }
    error?.let { GajaeErrorBanner(it) }
    content?.let { text ->
      LazyColumn(
        modifier = Modifier
          .weight(1f)
          .fillMaxWidth()
          .border(1.dp, palette.border, RoundedCornerShape(10.dp))
          .padding(10.dp),
      ) {
        item { SelectionContainer { Text(text, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) } }
      }
    }
  }
}

@Composable
private fun EnvironmentPanelContent(
  project: GajaeProject?,
  session: GajaeSessionSummary?,
  activeModel: String?,
  serverOrigin: String,
  api: GajaeApiClient,
) {
  val palette = GajaeTheme.palette
  var hostStatus by remember { mutableStateOf<JSONObject?>(null) }
  var error by remember { mutableStateOf<String?>(null) }
  LaunchedEffect(Unit) { api.fetchHostStatus { res -> res.onSuccess { hostStatus = it }.onFailure { error = it.message } } }

  LazyColumn(modifier = Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    item {
      GajaeSectionCard(title = "Runtime Environment") {
        EnvRow("Server", serverOrigin.ifBlank { "Connected" })
        EnvRow("Project", project?.name ?: "None")
        EnvRow("Path", project?.fullPath ?: "—")
        EnvRow("Provider", session?.provider ?: "gjc")
        EnvRow("Model", activeModel ?: "Default")
        session?.worktreePath?.let { EnvRow("Worktree", it) }
        EnvRow("App Version", BuildConfig.VERSION_NAME)
      }
    }
    error?.let { item { GajaeErrorBanner(it) } }
    hostStatus?.let { hs ->
      item {
        GajaeSectionCard(title = "Host Control") {
          SelectionContainer {
            Text(hs.toString(2).take(1500), color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
          }
        }
      }
    }
  }
}

@Composable
private fun EnvRow(label: String, value: String) {
  val palette = GajaeTheme.palette
  Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
    Text(label, color = palette.mutedForeground, fontSize = 12.sp)
    Text(value, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 12.dp))
  }
}

@Composable
private fun SessionStatsPanelContent(session: GajaeSessionSummary?, api: GajaeApiClient) {
  val palette = GajaeTheme.palette
  var stats by remember { mutableStateOf<JSONObject?>(null) }
  var overview by remember { mutableStateOf<GajaeStatsOverview?>(null) }
  var error by remember { mutableStateOf<String?>(null) }
  LaunchedEffect(session?.id) {
    session?.id?.let { sid -> api.fetchSessionStats(sid) { res -> res.onSuccess { stats = it }.onFailure { error = it.message } } }
    api.fetchStatsOverview { res -> res.onSuccess { overview = it }.onFailure { error = it.message } }
  }
  LazyColumn(modifier = Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    error?.let { item { GajaeErrorBanner(it) } }
    stats?.let { s ->
      item {
        GajaeSectionCard(title = "Current Session Usage") {
          SelectionContainer { Text(s.toString(2).take(1200), color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) }
        }
      }
    }
    overview?.let { ov ->
      item {
        GajaeSectionCard(title = "Lifetime Overview") {
          EnvRow("Sessions", ov.totalSessions.toString())
          EnvRow("Turns", ov.totalMessages.toString())
          EnvRow("Input Tokens", formatTokens(ov.totalInputTokens))
          EnvRow("Output Tokens", formatTokens(ov.totalOutputTokens))
          EnvRow("Estimated Cost", formatUsd(ov.totalCostUsd))
        }
      }
    }
  }
}

@Composable
private fun BrowserPanelContent(api: GajaeApiClient) {
  val palette = GajaeTheme.palette
  var backend by remember { mutableStateOf<String?>(null) }
  var readiness by remember { mutableStateOf<JSONObject?>(null) }
  var activity by remember { mutableStateOf<JSONObject?>(null) }
  var error by remember { mutableStateOf<String?>(null) }
  LaunchedEffect(Unit) {
    api.fetchBrowserBackend { res -> res.onSuccess { backend = it }.onFailure { error = it.message } }
    api.fetchEgoReadiness { res -> res.onSuccess { readiness = it }.onFailure { error = it.message } }
    api.fetchEgoActivity { res -> res.onSuccess { activity = it }.onFailure { error = it.message } }
  }
  LazyColumn(modifier = Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    error?.let { item { GajaeErrorBanner(it) } }
    item {
      GajaeSectionCard(title = "Browser Backend") {
        EnvRow("Active backend", backend ?: "—")
        readiness?.let { r ->
          SelectionContainer { Text(r.toString(2).take(1000), color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) }
        }
      }
    }
    activity?.let { a ->
      item {
        GajaeSectionCard(title = "Ego Browser Activity") {
          SelectionContainer { Text(a.toString(2).take(1200), color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) }
        }
      }
    }
  }
}
