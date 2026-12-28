package com.gajae.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

@Composable
internal fun GitStatusFullScreenDialog(
  project: GajaeProject,
  api: GajaeApiClient,
  onDismiss: () -> Unit,
) {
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
    api.fetchGitStatus(project.id) { res ->
      loading = false
      res.onSuccess { status = it }.onFailure { error = it.message ?: "Failed to load git status." }
    }
    api.fetchGitBranches(project.id) { res -> res.onSuccess { branches = it } }
    api.fetchGitCommits(project.id) { res -> res.onSuccess { commits = it } }
  }

  LaunchedEffect(project.id) { refresh() }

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
            .padding(horizontal = 12.dp, vertical = 10.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Column(modifier = Modifier.weight(1f)) {
            Text("Git · ${project.name}", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
            status?.let {
              Text(
                "${it.branch} (↑${it.ahead} ↓${it.behind})",
                color = palette.mutedForeground,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
              )
            }
          }
          TextButton(onClick = { refresh() }, enabled = !loading && !busy) {
            Text("Refresh", color = palette.primary, fontSize = 12.sp)
          }
          TextButton(onClick = onDismiss) {
            Text("Done", color = palette.foreground, fontSize = 12.sp)
          }
        }
        HorizontalDivider(color = palette.border)

        if (!notice.isNullOrBlank()) {
          Text(notice!!, color = palette.success, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp))
        }
        if (!error.isNullOrBlank()) {
          Text(error!!, color = palette.destructive, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp))
        }

        if (loading && status == null) {
          Box(modifier = Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = palette.primary)
          }
        } else {
          LazyColumn(
            modifier = Modifier
              .weight(1f)
              .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            // Actions row
            item {
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                OutlinedButton(
                  onClick = { showBranches = true },
                  enabled = branches.isNotEmpty() && !busy,
                  modifier = Modifier.weight(1f),
                ) {
                  Text("Branch", fontSize = 12.sp, color = palette.foreground)
                }
                OutlinedButton(
                  onClick = {
                    busy = true; notice = null; error = null
                    api.gitAction(project.id, "pull") { res ->
                      busy = false
                      res.onSuccess { notice = "Pulled from remote."; refresh() }
                        .onFailure { error = it.message ?: "Pull failed." }
                    }
                  },
                  enabled = !busy,
                  modifier = Modifier.weight(1f),
                ) {
                  Text("Pull", fontSize = 12.sp, color = palette.foreground)
                }
                OutlinedButton(
                  onClick = {
                    busy = true; notice = null; error = null
                    api.gitAction(project.id, "push") { res ->
                      busy = false
                      res.onSuccess { notice = "Pushed to remote."; refresh() }
                        .onFailure { error = it.message ?: "Push failed." }
                    }
                  },
                  enabled = !busy,
                  modifier = Modifier.weight(1f),
                ) {
                  Text("Push", fontSize = 12.sp, color = palette.foreground)
                }
              }
            }

            // Changed files
            val files = status?.files.orEmpty()
            item {
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text("Changed files (${files.size})", color = palette.mutedForeground, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                if (files.isNotEmpty()) {
                  TextButton(
                    onClick = {
                      diffTitle = "Working tree diff"
                      api.fetchGitDiff(project.id) { res ->
                        res.onSuccess { diffText = it.ifBlank { "(empty diff)" } }
                          .onFailure { error = it.message }
                      }
                    },
                  ) {
                    Text("View all diff", color = palette.primary, fontSize = 11.sp)
                  }
                }
              }
            }
            if (files.isEmpty()) {
              item {
                Text("Working tree clean.", color = palette.mutedForeground, fontSize = 12.sp)
              }
            } else {
              items(files, key = { "${it.status}:${it.path}" }) { f ->
                Surface(
                  color = palette.card,
                  shape = RoundedCornerShape(8.dp),
                  modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, palette.border, RoundedCornerShape(8.dp))
                    .clickable {
                      diffTitle = f.path
                      api.fetchGitDiff(project.id, f.path) { res ->
                        res.onSuccess { diffText = it.ifBlank { "(no diff)" } }
                          .onFailure { error = it.message }
                      }
                    },
                ) {
                  Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Text(
                      text = f.status,
                      color = if (f.status == "D") palette.destructive else palette.primary,
                      fontFamily = FontFamily.Monospace,
                      fontWeight = FontWeight.Bold,
                      fontSize = 12.sp,
                    )
                    Text(
                      text = f.path,
                      color = palette.foreground,
                      fontFamily = FontFamily.Monospace,
                      fontSize = 12.sp,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                      modifier = Modifier.weight(1f),
                    )
                  }
                }
              }

              item {
                Spacer(Modifier.height(4.dp))
                OutlinedTextField(
                  value = commitMsg,
                  onValueChange = { commitMsg = it },
                  label = { Text("Commit message") },
                  singleLine = false,
                  maxLines = 3,
                  modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(6.dp))
                Button(
                  onClick = {
                    busy = true; notice = null; error = null
                    api.gitCommit(project.id, commitMsg) { res ->
                      busy = false
                      res.onSuccess {
                        commitMsg = ""
                        notice = "Committed."
                        refresh()
                      }.onFailure { error = it.message ?: "Commit failed." }
                    }
                  },
                  enabled = !busy && commitMsg.isNotBlank(),
                  colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Text("Commit changes")
                }
              }
            }

            // Recent commits
            if (commits.isNotEmpty()) {
              item {
                Spacer(Modifier.height(6.dp))
                Text("Recent commits", color = palette.mutedForeground, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
              }
              items(commits, key = { it.hash }) { c ->
                Surface(
                  color = palette.card,
                  shape = RoundedCornerShape(8.dp),
                  modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, palette.border, RoundedCornerShape(8.dp)),
                ) {
                  Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                      Text(c.shortHash, color = palette.primary, fontFamily = FontFamily.Monospace, fontSize = 11.sp)
                      Text(c.author, color = palette.mutedForeground, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Text(c.message, color = palette.foreground, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  if (showBranches) {
    AlertDialog(
      onDismissRequest = { showBranches = false },
      containerColor = palette.card,
      title = { Text("Checkout branch", color = palette.foreground) },
      text = {
        LazyColumn(modifier = Modifier.fillMaxWidth().height(260.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
          items(branches, key = { it }) { b ->
            val current = b == status?.branch
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .clickable {
                  showBranches = false
                  if (!current) {
                    busy = true; notice = null; error = null
                    api.checkoutBranch(project.id, b) { res ->
                      busy = false
                      res.onSuccess { notice = "Switched to $b"; refresh() }
                        .onFailure { error = it.message ?: "Checkout failed." }
                    }
                  }
                }
                .padding(horizontal = 10.dp, vertical = 9.dp),
              horizontalArrangement = Arrangement.SpaceBetween,
            ) {
              Text(b, color = if (current) palette.primary else palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 13.sp)
              if (current) Text("current", color = palette.primary, fontSize = 11.sp)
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
            modifier = Modifier.fillMaxWidth().background(palette.sidebar).padding(12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(diffTitle, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            TextButton(onClick = { diffText = null }) { Text("Close", color = palette.primary) }
          }
          HorizontalDivider(color = palette.border)
          Box(
            modifier = Modifier
              .weight(1f)
              .fillMaxWidth()
              .horizontalScroll(rememberScrollState())
              .padding(12.dp),
          ) {
            SelectionContainer {
              Text(diff, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 11.sp, lineHeight = 16.sp)
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun JobsFullScreenDialog(
  projects: List<GajaeProject>,
  activeProject: GajaeProject?,
  api: GajaeApiClient,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var jobs by remember { mutableStateOf<List<GajaeJob>>(emptyList()) }
  var loading by remember { mutableStateOf(true) }
  var error by remember { mutableStateOf<String?>(null) }
  var showCreate by remember { mutableStateOf(false) }
  var jobPrompt by remember { mutableStateOf("") }
  var selectedProject by remember { mutableStateOf(activeProject ?: projects.firstOrNull()) }

  fun refresh() {
    loading = true
    error = null
    api.fetchJobs { res ->
      loading = false
      res.onSuccess { jobs = it }.onFailure { error = it.message ?: "Failed to load jobs." }
    }
  }

  LaunchedEffect(Unit) { refresh() }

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
            .padding(horizontal = 12.dp, vertical = 10.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text("Jobs", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, modifier = Modifier.weight(1f))
          TextButton(onClick = { showCreate = true }, enabled = projects.isNotEmpty()) {
            Text("+ New", color = palette.primary, fontSize = 12.sp)
          }
          TextButton(onClick = { refresh() }) {
            Text("Refresh", color = palette.primary, fontSize = 12.sp)
          }
          TextButton(onClick = onDismiss) {
            Text("Done", color = palette.foreground, fontSize = 12.sp)
          }
        }
        HorizontalDivider(color = palette.border)

        if (!error.isNullOrBlank()) {
          Text(error!!, color = palette.destructive, fontSize = 12.sp, modifier = Modifier.padding(14.dp))
        }

        if (loading && jobs.isEmpty()) {
          Box(modifier = Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = palette.primary)
          }
        } else if (jobs.isEmpty()) {
          Box(modifier = Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            Text("No jobs yet.", color = palette.mutedForeground, fontSize = 13.sp)
          }
        } else {
          LazyColumn(
            modifier = Modifier
              .weight(1f)
              .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            items(jobs, key = { it.id }) { job ->
              Surface(
                color = palette.card,
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier
                  .fillMaxWidth()
                  .border(1.dp, palette.border, RoundedCornerShape(10.dp)),
              ) {
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                  Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Text(job.status.uppercase(), color = palette.primary, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                    Text(job.id.take(12), color = palette.mutedForeground, fontSize = 10.sp, fontFamily = FontFamily.Monospace)
                  }
                  Text(job.message, color = palette.foreground, fontSize = 13.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                  Text(
                    job.projectPath,
                    color = palette.mutedForeground,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                  Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (job.status == "running" || job.status == "queued") {
                      OutlinedButton(onClick = {
                        api.jobAction(job.id, "abort") { refresh() }
                      }) {
                        Text("Abort", fontSize = 11.sp, color = palette.destructive)
                      }
                    }
                    OutlinedButton(onClick = {
                      api.jobAction(job.id, if (job.archived) "unarchive" else "archive") { refresh() }
                    }) {
                      Text(if (job.archived) "Unarchive" else "Archive", fontSize = 11.sp, color = palette.foreground)
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  if (showCreate) {
    AlertDialog(
      onDismissRequest = { showCreate = false },
      containerColor = palette.card,
      title = { Text("Create job", color = palette.foreground) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Text("Project: ${selectedProject?.name ?: "None"}", color = palette.mutedForeground, fontSize = 12.sp)
          OutlinedTextField(
            value = jobPrompt,
            onValueChange = { jobPrompt = it },
            label = { Text("Task prompt") },
            maxLines = 5,
            modifier = Modifier.fillMaxWidth(),
          )
        }
      },
      confirmButton = {
        Button(
          onClick = {
            val proj = selectedProject ?: return@Button
            api.createJob(proj.path, jobPrompt) { res ->
              res.onSuccess {
                jobPrompt = ""
                showCreate = false
                refresh()
              }.onFailure { error = it.message ?: "Failed to create job." }
            }
          },
          enabled = selectedProject != null && jobPrompt.isNotBlank(),
          colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
        ) {
          Text("Start")
        }
      },
      dismissButton = {
        TextButton(onClick = { showCreate = false }) { Text("Cancel") }
      },
    )
  }
}
