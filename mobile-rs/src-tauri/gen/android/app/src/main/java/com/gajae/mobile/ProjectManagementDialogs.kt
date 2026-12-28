package com.gajae.mobile

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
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

/**
 * Full Project Creation Wizard: local path / folder browser / new folder /
 * GitHub clone with SSE progress / scratch workspace.
 */
@Composable
internal fun CreateProjectWizardDialog(
  api: GajaeApiClient,
  onCreated: () -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var tab by remember { mutableStateOf(0) } // 0=Folder, 1=Clone GitHub, 2=Scratch
  var pathInput by remember { mutableStateOf("") }
  var githubUrl by remember { mutableStateOf("") }
  var newFolderName by remember { mutableStateOf("") }
  var fsEntries by remember { mutableStateOf<List<GajaeFsEntry>>(emptyList()) }
  var currentDir by remember { mutableStateOf("") }
  var ghReposNote by remember { mutableStateOf<String?>(null) }
  var ghRepos by remember { mutableStateOf<List<GajaeGitHubRepo>>(emptyList()) }
  var cloneProgress by remember { mutableStateOf<String?>(null) }
  var busy by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }

  fun browse(dir: String? = null) {
    api.browseFilesystem(dir) { res ->
      res.onSuccess { listing ->
        fsEntries = listing.entries
        currentDir = listing.path
      }.onFailure { error = it.message }
    }
  }

  LaunchedEffect(tab) {
    if (tab == 0 && fsEntries.isEmpty()) browse(null)
    if (tab == 1 && ghRepos.isEmpty()) {
      api.fetchGitHubRepos { res -> res.onSuccess { ghRepos = it }.onFailure { ghReposNote = it.message } }
    }
  }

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
          Text("New project", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
          TextButton(onClick = onDismiss) { Text("Close", color = palette.mutedForeground) }
        }
        GajaePillTabs(listOf("Existing folder", "Clone GitHub", "Scratch"), tab) { tab = it; error = null }
        HorizontalDivider(color = palette.border)

        Column(
          modifier = Modifier
            .weight(1f)
            .padding(16.dp),
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          error?.let { GajaeErrorBanner(it) { error = null } }
          cloneProgress?.let { GajaeNoticeBanner("Clone: $it") }

          when (tab) {
            0 -> {
              OutlinedTextField(
                value = pathInput,
                onValueChange = { pathInput = it },
                label = { Text("Workspace path") },
                placeholder = { Text("/workspace/my-project") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
              )
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { browse(pathInput.ifBlank { null }) }, enabled = !busy) {
                  Text("Browse")
                }
                if (currentDir.contains('/')) {
                  OutlinedButton(onClick = {
                    val parent = currentDir.trimEnd('/').substringBeforeLast('/').ifBlank { "/" }
                    pathInput = parent
                    browse(parent)
                  }) { Text("Up") }
                }
                Button(
                  onClick = {
                    val p = pathInput.trim()
                    if (p.isBlank()) { error = "Enter a directory path."; return@Button }
                    busy = true
                    api.createProject(p) { res ->
                      busy = false
                      res.onSuccess { onCreated() }.onFailure { error = it.message }
                    }
                  },
                  enabled = !busy && pathInput.isNotBlank(),
                  colors = ButtonDefaults.buttonColors(containerColor = palette.primary),
                ) { Text("Add project") }
              }
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                  value = newFolderName,
                  onValueChange = { newFolderName = it },
                  label = { Text("New folder name") },
                  singleLine = true,
                  modifier = Modifier.weight(1f),
                )
                OutlinedButton(
                  onClick = {
                    val base = pathInput.ifBlank { currentDir }.trimEnd('/')
                    val full = "$base/${newFolderName.trim()}"
                    if (newFolderName.isBlank() || base.isBlank()) return@OutlinedButton
                    busy = true
                    api.createFolder(full) { res ->
                      busy = false
                      res.onSuccess {
                        pathInput = full
                        newFolderName = ""
                        browse(full)
                      }.onFailure { error = it.message }
                    }
                  },
                  enabled = !busy && newFolderName.isNotBlank(),
                ) { Text("Create") }
              }
              LazyColumn(
                modifier = Modifier
                  .weight(1f)
                  .fillMaxWidth()
                  .border(1.dp, palette.border, RoundedCornerShape(10.dp)),
              ) {
                if (fsEntries.isEmpty()) {
                  item { GajaeEmptyState("No folders listed", "Enter a path and tap Browse.") }
                }
                items(fsEntries, key = { it.path }) { entry ->
                  Row(
                    modifier = Modifier
                      .fillMaxWidth()
                      .clickable {
                        pathInput = entry.path
                        browse(entry.path)
                      }
                      .padding(horizontal = 12.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                  ) {
                    Text("📁 ${entry.name}", color = palette.foreground, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("Open", color = palette.primary, fontSize = 11.sp)
                  }
                  HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
                }
              }
            }
            1 -> {
              OutlinedTextField(
                value = githubUrl,
                onValueChange = { githubUrl = it },
                label = { Text("GitHub URL") },
                placeholder = { Text("https://github.com/org/repo.git") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
              )
              OutlinedTextField(
                value = pathInput,
                onValueChange = { pathInput = it },
                label = { Text("Destination path") },
                placeholder = { Text("/workspace/repo") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
              )
              Button(
                onClick = {
                  if (githubUrl.isBlank() || pathInput.isBlank()) {
                    error = "Both URL and destination path are required."
                    return@Button
                  }
                  busy = true
                  cloneProgress = "Starting clone…"
                  api.cloneProject(
                    githubUrl = githubUrl,
                    path = pathInput,
                    onProgress = { cloneProgress = it.take(140) },
                  ) { res ->
                    busy = false
                    res.onSuccess { onCreated() }.onFailure { error = it.message; cloneProgress = null }
                  }
                },
                enabled = !busy,
                colors = ButtonDefaults.buttonColors(containerColor = palette.primary),
                modifier = Modifier.fillMaxWidth(),
              ) { Text(if (busy) "Cloning…" else "Clone repository") }

              ghReposNote?.let { Text("Repository list unavailable: $it", color = palette.mutedForeground, fontSize = 12.sp) }
              if (ghRepos.isNotEmpty()) {
                Text("Your GitHub repositories", color = palette.mutedForeground, fontSize = 12.sp)
                LazyColumn(
                  modifier = Modifier
                    .weight(1f)
                    .border(1.dp, palette.border, RoundedCornerShape(10.dp)),
                ) {
                  items(ghRepos, key = { it.fullName }) { repo ->
                    Column(
                      modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                          githubUrl = repo.cloneUrl
                          if (pathInput.isBlank() && currentDir.isNotBlank()) pathInput = "${currentDir.trimEnd('/')}/${repo.name}"
                        }
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                    ) {
                      Text(repo.fullName, color = palette.foreground, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                      if (repo.description.isNotBlank()) {
                        Text(repo.description, color = palette.mutedForeground, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                      }
                    }
                    HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
                  }
                }
              }
            }
            2 -> {
              GajaeSectionCard(title = "Scratch workspace") {
                Text(
                  "Creates or reopens your managed scratch folder (`gajae-scratch`) for quick experiments without picking a repo.",
                  color = palette.mutedForeground,
                  fontSize = 13.sp,
                )
                Button(
                  onClick = {
                    busy = true
                    api.startScratchWorkspace { res ->
                      busy = false
                      res.onSuccess { onCreated() }.onFailure { error = it.message }
                    }
                  },
                  enabled = !busy,
                  colors = ButtonDefaults.buttonColors(containerColor = palette.primary),
                ) { Text(if (busy) "Opening…" else "Open scratch workspace") }
              }
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun MoveSessionDialog(
  session: GajaeSessionSummary,
  projects: List<GajaeProject>,
  api: GajaeApiClient,
  onMoved: () -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var customPath by remember { mutableStateOf("") }
  var busy by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }

  AlertDialog(
    onDismissRequest = onDismiss,
    containerColor = palette.card,
    title = { Text("Move session", color = palette.foreground, fontWeight = FontWeight.SemiBold) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(session.title, color = palette.mutedForeground, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        error?.let { GajaeErrorBanner(it) }
        OutlinedTextField(
          value = customPath,
          onValueChange = { customPath = it },
          label = { Text("Absolute destination path") },
          placeholder = { Text("/workspace/other-project") },
          singleLine = true,
          modifier = Modifier.fillMaxWidth(),
        )
        LazyColumn(modifier = Modifier.heightIn(max = 220.dp)) {
          items(projects, key = { it.id }) { p ->
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .clickable { customPath = p.fullPath }
                .padding(vertical = 8.dp),
              horizontalArrangement = Arrangement.SpaceBetween,
            ) {
              Column(modifier = Modifier.weight(1f)) {
                Text(p.name, color = palette.foreground, fontSize = 13.sp)
                Text(p.fullPath, color = palette.mutedForeground, fontSize = 10.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
              }
              Text("Pick", color = palette.primary, fontSize = 11.sp)
            }
          }
        }
      }
    },
    confirmButton = {
      Button(
        onClick = {
          val dest = customPath.trim()
          if (dest.isBlank()) { error = "Pick or type a destination path."; return@Button }
          busy = true
          api.moveSession(session.id, dest) { res ->
            busy = false
            res.onSuccess { onMoved() }.onFailure { error = it.message }
          }
        },
        enabled = !busy,
      ) { Text("Move") }
    },
    dismissButton = {
      TextButton(onClick = onDismiss) { Text("Cancel", color = palette.mutedForeground) }
    },
  )
}

@Composable
internal fun ProjectPermissionsDialog(
  project: GajaeProject,
  api: GajaeApiClient,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var rule by remember { mutableStateOf<GajaePermissionRule?>(null) }
  var busy by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }

  fun reload() {
    api.fetchProjectPermissions(project.id) { res ->
      res.onSuccess { rule = it }.onFailure { error = it.message }
    }
  }
  LaunchedEffect(project.id) { reload() }

  AlertDialog(
    onDismissRequest = onDismiss,
    containerColor = palette.card,
    title = { Text("Permissions · ${project.name}", color = palette.foreground, fontSize = 15.sp, fontWeight = FontWeight.SemiBold) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        error?.let { GajaeErrorBanner(it) }
        val r = rule
        if (r == null) {
          if (error == null) GajaeLoadingRow()
        } else {
          Text("Mode", color = palette.mutedForeground, fontSize = 12.sp)
          Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            PERMISSION_MODES.forEach { mode ->
              GajaeFilterChip(label = mode.replace('_', ' '), selected = r.mode == mode) {
                busy = true
                api.updateProjectPermissionMode(project.id, mode) { res ->
                  busy = false
                  res.onSuccess { reload() }.onFailure { error = it.message }
                }
              }
            }
          }
          Spacer(Modifier.height(4.dp))
          Text("Always-allowed tools (${r.alwaysAllow.size})", color = palette.mutedForeground, fontSize = 12.sp)
          if (r.alwaysAllow.isEmpty()) {
            Text("None configured.", color = palette.mutedForeground, fontSize = 11.sp)
          } else {
            r.alwaysAllow.forEach { tool ->
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(tool, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 12.sp)
                Text(
                  "Revoke",
                  color = palette.destructive,
                  fontSize = 11.sp,
                  modifier = Modifier.clickable {
                    api.revokeProjectAlwaysAllow(project.id, tool) { res ->
                      res.onSuccess { reload() }.onFailure { error = it.message }
                    }
                  },
                )
              }
            }
          }
          OutlinedButton(
            onClick = {
              api.resetProjectPermissions(project.id) { res ->
                res.onSuccess { reload() }.onFailure { error = it.message }
              }
            },
            enabled = !busy,
          ) { Text("Reset permissions") }
        }
      }
    },
    confirmButton = { TextButton(onClick = onDismiss) { Text("Done") } },
  )
}

@Composable
internal fun ExportTextDialog(
  title: String,
  content: String,
  onDismiss: () -> Unit,
) {
  val context = LocalContext.current
  val palette = GajaeTheme.palette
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
          Text(title, color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
          TextButton(onClick = {
            val share = Intent(Intent.ACTION_SEND).apply {
              type = "text/plain"
              putExtra(Intent.EXTRA_SUBJECT, title)
              putExtra(Intent.EXTRA_TEXT, content)
            }
            context.startActivity(Intent.createChooser(share, "Share $title"))
          }) { Text("Share", color = palette.primary) }
          TextButton(onClick = onDismiss) { Text("Close", color = palette.mutedForeground) }
        }
        HorizontalDivider(color = palette.border)
        LazyColumn(modifier = Modifier.weight(1f).padding(12.dp)) {
          item {
            SelectionContainer {
              Text(content, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 11.sp)
            }
          }
        }
      }
    }
  }
}
