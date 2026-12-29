package com.gajae.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay
import org.json.JSONObject

/**
 * Full Usage Stats page mirroring src/components/stats/view/StatsPage.tsx.
 */
@Composable
internal fun StatsFullScreenDialog(
  api: GajaeApiClient,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var overview by remember { mutableStateOf<GajaeStatsOverview?>(null) }
  var loading by remember { mutableStateOf(true) }
  var error by remember { mutableStateOf<String?>(null) }

  fun load(refresh: Boolean) {
    loading = true
    error = null
    api.fetchStatsOverview(refresh) { res ->
      loading = false
      res.onSuccess { overview = it }.onFailure { error = it.message }
    }
  }
  LaunchedEffect(Unit) { load(false) }

  Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
    Surface(modifier = Modifier.fillMaxSize(), color = palette.background) {
      Column(modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
        Row(
          modifier = Modifier.fillMaxWidth().background(palette.sidebar).padding(horizontal = 14.dp, vertical = 10.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text("Usage Stats", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
          Row {
            TextButton(onClick = { load(true) }) { Text("Refresh", color = palette.primary) }
            TextButton(onClick = onDismiss) { Text("Done", color = palette.mutedForeground) }
          }
        }
        HorizontalDivider(color = palette.border)

        LazyColumn(modifier = Modifier.weight(1f).padding(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
          error?.let { item { GajaeErrorBanner(it) } }
          if (loading && overview == null) item { GajaeLoadingRow("Calculating usage…") }
          overview?.let { ov ->
            item {
              GajaeSectionCard(title = "Totals") {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                  StatTile("Sessions", ov.totalSessions.toString())
                  StatTile("Turns", ov.totalMessages.toString())
                  StatTile("Cost", formatUsd(ov.totalCostUsd))
                }
                Spacer(Modifier.height(6.dp))
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                  StatTile("Input", formatTokens(ov.totalInputTokens))
                  StatTile("Output", formatTokens(ov.totalOutputTokens))
                  StatTile("Total", formatTokens(ov.totalTokens))
                }
              }
            }
            if (ov.byModel.isNotEmpty()) {
              val maxTok = ov.byModel.maxOf { it.totalTokens.coerceAtLeast(1L) }
              item {
                GajaeSectionCard(title = "By Model") {
                  ov.byModel.forEach { m ->
                    val tot = m.totalTokens
                    val frac = (tot.toFloat() / maxTok.toFloat()).coerceIn(0.03f, 1f)
                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                      Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(m.model, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Text("${formatTokens(tot)} · ${formatUsd(m.costUsd)}", color = palette.mutedForeground, fontSize = 10.sp)
                      }
                      Box(
                        modifier = Modifier
                          .fillMaxWidth(frac)
                          .height(6.dp)
                          .clip(RoundedCornerShape(3.dp))
                          .background(palette.primary),
                      )
                    }
                  }
                }
              }
            }
            if (ov.byProject.isNotEmpty()) {
              item {
                GajaeSectionCard(title = "By Project") {
                  ov.byProject.forEach { p ->
                    Row(modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                      Text(p.name, color = palette.foreground, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                      Text("${formatTokens(p.tokens)} · ${formatUsd(p.costUsd)}", color = palette.mutedForeground, fontSize = 11.sp)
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
}

@Composable
private fun StatTile(label: String, value: String) {
  val palette = GajaeTheme.palette
  Column(horizontalAlignment = Alignment.CenterHorizontally) {
    Text(value, color = palette.foreground, fontWeight = FontWeight.Bold, fontSize = 16.sp)
    Text(label, color = palette.mutedForeground, fontSize = 10.sp)
  }
}

/**
 * Full ACP (Agent Client Protocol) screen mirroring src/components/acp/ and AcpPage.tsx.
 */
@Composable
internal fun AcpFullScreenDialog(
  defaultCwd: String,
  api: GajaeApiClient,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var tab by remember { mutableStateOf(0) } // 0=Sessions, 1=Agents, 2=Registry
  var sessions by remember { mutableStateOf<List<GajaeAcpSession>>(emptyList()) }
  var agents by remember { mutableStateOf<List<GajaeAcpAgent>>(emptyList()) }
  var registry by remember { mutableStateOf<List<GajaeAcpAgent>>(emptyList()) }
  var registryError by remember { mutableStateOf<String?>(null) }
  var installing by remember { mutableStateOf<Pair<GajaeAcpAgent, GajaeAcpChoice>?>(null) }
  var activeSession by remember { mutableStateOf<GajaeAcpSession?>(null) }
  var detail by remember { mutableStateOf<JSONObject?>(null) }
  var prompt by remember { mutableStateOf("") }
  var cwd by remember { mutableStateOf(defaultCwd) }
  var error by remember { mutableStateOf<String?>(null) }
  var notice by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    api.fetchAcpSessions { res -> res.onSuccess { sessions = it }.onFailure { error = it.message } }
    api.fetchAcpAgents { res -> res.onSuccess { agents = it }.onFailure { error = it.message } }
    api.fetchAcpRegistry { res -> res.onSuccess { registry = it; registryError = null }.onFailure { registryError = it.message } }
  }
  fun applied(res: Result<Unit>) {
    res.onSuccess { refresh() }.onFailure { error = it.message }
  }
  fun loadDetail(id: String) {
    api.fetchAcpSessionDetail(id) { res ->
      res.onSuccess { if (activeSession?.id == id) detail = it }.onFailure { error = it.message }
    }
  }
  LaunchedEffect(Unit) { refresh() }

  installing?.let { (agent, choice) ->
    AlertDialog(
      onDismissRequest = { installing = null },
      title = { Text("Trust ${agent.name}?") },
      text = { Text("${choice.packageName} will be installed and run with server privileges.") },
      confirmButton = {
        TextButton(onClick = {
          installing = null
          notice = "Installing ${agent.name}…"
          api.installAcpAgent(agent.id, agent.version, choice.kind) { res ->
            res.onSuccess { notice = "Installed ${agent.name}"; refresh() }.onFailure { notice = null; error = it.message }
          }
        }) { Text("Trust and install") }
      },
      dismissButton = { TextButton(onClick = { installing = null }) { Text("Cancel") } },
    )
  }

  Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
    Surface(modifier = Modifier.fillMaxSize(), color = palette.background) {
      Column(modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
        Row(
          modifier = Modifier.fillMaxWidth().background(palette.sidebar).padding(horizontal = 14.dp, vertical = 10.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(activeSession?.title ?: "ACP Agents", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
          if (activeSession != null) {
            TextButton(onClick = { activeSession = null; detail = null }) { Text("Back", color = palette.primary) }
          }
          TextButton(onClick = onDismiss) { Text("Done", color = palette.mutedForeground) }
        }
        if (activeSession == null) {
          GajaePillTabs(listOf("Sessions (${sessions.size})", "Agents (${agents.size})", "Registry"), tab) { tab = it }
        }
        HorizontalDivider(color = palette.border)

        error?.let { Box(Modifier.padding(12.dp)) { GajaeErrorBanner(it) { error = null } } }
        notice?.let { Box(Modifier.padding(12.dp)) { GajaeNoticeBanner(it) } }

        val open = activeSession
        if (open != null) {
          // A prompt is answered through events, so follow the session while it runs.
          val busy = detail?.optBoolean("busy") == true
          LaunchedEffect(open.id, busy) {
            loadDetail(open.id)
            while (busy) {
              delay(2_000)
              loadDetail(open.id)
            }
          }
          LazyColumn(modifier = Modifier.weight(1f).padding(12.dp)) {
            item {
              GajaeSectionCard(title = "${open.agentId} · ${detail?.let { parseAcpSession(it).status } ?: open.status}") {
                Text(open.cwd, color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
                detail?.let { parseAcpPermissions(it) }.orEmpty().forEach { permission ->
                  Text(permission.title, color = palette.foreground, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                  permission.options.forEach { (optionId, name) ->
                    OutlinedButton(onClick = {
                      api.respondAcpPermission(open.id, permission.id, optionId) { res ->
                        res.onSuccess { loadDetail(open.id) }.onFailure { error = it.message }
                      }
                    }) { Text(name) }
                  }
                }
                SelectionContainer {
                  Text(detail?.toString(2)?.take(6000) ?: "Loading session…", color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                  OutlinedButton(onClick = { api.cancelAcpSession(open.id) { res -> res.onSuccess { notice = "Cancel sent."; loadDetail(open.id) }.onFailure { error = it.message } } }) { Text("Cancel") }
                  OutlinedButton(onClick = { loadDetail(open.id) }) { Text("Refresh") }
                }
              }
            }
          }
          Row(
            modifier = Modifier.fillMaxWidth().background(palette.sidebar).padding(10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.Bottom,
          ) {
            OutlinedTextField(
              value = prompt,
              onValueChange = { prompt = it },
              placeholder = { Text("Send ACP prompt…", fontSize = 13.sp) },
              modifier = Modifier.weight(1f),
              maxLines = 3,
            )
            Button(
              onClick = {
                if (prompt.isBlank()) return@Button
                api.sendAcpPrompt(open.id, prompt) { res ->
                  res.onSuccess {
                    prompt = ""
                    loadDetail(open.id)
                  }.onFailure { error = it.message }
                }
              },
              colors = ButtonDefaults.buttonColors(containerColor = palette.primary),
            ) { Text("Send") }
          }
        } else {
          LazyColumn(modifier = Modifier.weight(1f).padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            when (tab) {
              0 -> {
                if (sessions.isEmpty()) item { GajaeEmptyState("No ACP sessions", "Start one from the Agents tab.") }
                items(sessions, key = { it.id }) { s ->
                  GajaeSectionCard(
                    title = s.title,
                    trailing = { ProviderLogo("acp", size = 18.dp) },
                  ) {
                    Text("${s.agentId} · ${s.status} · ${s.cwd}", color = palette.mutedForeground, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                      GajaeFilterChip("Open", selected = false) { activeSession = s }
                      if (!s.archived) GajaeFilterChip("Archive", selected = false) { api.archiveAcpSession(s.id, ::applied) }
                      GajaeFilterChip("Delete", selected = false) { api.deleteAcpSession(s.id, ::applied) }
                    }
                  }
                }
              }
              1 -> {
                item {
                  OutlinedTextField(
                    value = cwd,
                    onValueChange = { cwd = it },
                    label = { Text("Working directory for new ACP sessions") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                  )
                }
                if (agents.isEmpty()) item { GajaeEmptyState("No ACP agents installed") }
                items(agents, key = { it.id }) { a ->
                  GajaeSectionCard(title = a.name) {
                    if (a.description.isNotBlank()) Text(a.description, color = palette.mutedForeground, fontSize = 12.sp)
                    Button(
                      onClick = {
                        api.createAcpSession(a.id, cwd) { res ->
                          res.onSuccess { activeSession = it; refresh() }.onFailure { error = it.message }
                        }
                      },
                      colors = ButtonDefaults.buttonColors(containerColor = palette.primary),
                    ) { Text("Start session") }
                  }
                }
              }
              2 -> {
                if (registry.isEmpty()) item { GajaeEmptyState(if (registryError == null) "Registry empty" else "Registry unavailable", registryError) }
                items(registry, key = { it.id }) { a ->
                  GajaeSectionCard(title = a.name) {
                    if (a.description.isNotBlank()) Text(a.description, color = palette.mutedForeground, fontSize = 12.sp)
                    if (a.choices.isEmpty()) Text("Manual installation required.", color = palette.mutedForeground, fontSize = 12.sp)
                    a.choices.forEach { choice ->
                      OutlinedButton(onClick = { installing = a to choice }) {
                        Text("${if (agents.any { it.id == a.id }) "Update" else "Install"} (${choice.kind})")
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
  }
}
