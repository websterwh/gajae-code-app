package com.gajae.mobile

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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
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
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.UUID
import kotlinx.coroutines.delay
import okhttp3.Call

/**
 * /btw Side-chat panel: asks read-only questions alongside the main session
 * without disturbing its transcript or replay stream.
 */
@Composable
internal fun BtwPanelDialog(
  sessionId: String,
  api: GajaeApiClient,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var question by remember { mutableStateOf("") }
  var busy by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }
  val exchanges = remember { mutableStateListOf<GajaeBtwExchange>() }
  var call by remember { mutableStateOf<Call?>(null) }
  DisposableEffect(Unit) { onDispose { call?.cancel() } }

  Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
    Surface(modifier = Modifier.fillMaxSize(), color = palette.background) {
      Column(
        modifier = Modifier
          .fillMaxSize()
          .statusBarsPadding()
          .navigationBarsPadding()
          .imePadding(),
      ) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(palette.sidebar)
            .padding(horizontal = 14.dp, vertical = 10.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Column {
            Text("/btw Side Question", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            Text("Does not alter your main conversation", color = palette.mutedForeground, fontSize = 11.sp)
          }
          TextButton(onClick = onDismiss) { Text("Close", color = palette.mutedForeground) }
        }
        HorizontalDivider(color = palette.border)

        LazyColumn(
          modifier = Modifier.weight(1f).padding(12.dp),
          verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          if (exchanges.isEmpty()) {
            item {
              GajaeEmptyState(
                title = "Ask a quick side question",
                subtitle = "Runs independently using this session's context.",
              )
            }
          }
          items(exchanges) { ex ->
            GajaeSectionCard {
              Text("You: ${ex.question}", color = palette.primary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
              HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
              SelectionContainer {
                RichMarkdownText(text = ex.answer)
              }
            }
          }
          if (busy) item { GajaeLoadingRow("Thinking…") }
          error?.let { err -> item { GajaeErrorBanner(err) { error = null } } }
        }

        HorizontalDivider(color = palette.border)
        Row(
          modifier = Modifier.fillMaxWidth().background(palette.sidebar).padding(10.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
          verticalAlignment = Alignment.Bottom,
        ) {
          OutlinedTextField(
            value = question,
            onValueChange = { question = it },
            placeholder = { Text("Ask something on the side…", fontSize = 13.sp) },
            maxLines = 4,
            modifier = Modifier.weight(1f),
          )
          Button(
            onClick = {
              val q = question.trim()
              if (q.isBlank() || busy) return@Button
              busy = true
              error = null
              val snapshot = exchanges.toList()
              call = api.askBtw(sessionId, q, snapshot) { res ->
                busy = false
                res.onSuccess { ans ->
                  exchanges.add(GajaeBtwExchange(q, ans))
                  question = ""
                }.onFailure { error = it.message }
              }
            },
            enabled = !busy && question.isNotBlank(),
            colors = ButtonDefaults.buttonColors(containerColor = palette.primary),
          ) { Text("Ask") }
        }
      }
    }
  }
}

/**
 * Goal controls dialog wired directly to chat.goal WebSocket RPC.
 */
@Composable
internal fun GoalControlDialog(
  sessionId: String,
  projectId: String,
  lastResult: GajaeWsEvent.ChatGoal?,
  api: GajaeApiClient,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var objective by remember(sessionId, projectId) { mutableStateOf("") }
  var snapshot by remember(sessionId, projectId, api) { mutableStateOf<GajaeGoalSnapshot?>(null) }
  var pending by remember(sessionId, projectId, api) { mutableStateOf<String?>(null) }
  var error by remember(sessionId, projectId, api) { mutableStateOf<String?>(null) }
  var confirming by remember(sessionId, snapshot?.goalId) { mutableStateOf(false) }

  fun request(operation: String) {
    if (pending != null) return
    val id = UUID.randomUUID().toString()
    error = null
    confirming = false
    if (api.sendGoal(sessionId, projectId, id, operation, snapshot, objective)) {
      pending = id
    } else {
      error = "Connect to the server to control goals."
    }
  }

  LaunchedEffect(sessionId, projectId, api) { request("get") }
  LaunchedEffect(pending) {
    if (pending != null) {
      delay(15_000)
      pending = null
      error = "Goal request timed out. Refresh to check its status."
    }
  }
  LaunchedEffect(lastResult) {
    if (lastResult == null || lastResult.sessionId != sessionId || lastResult.requestId != pending) return@LaunchedEffect
    pending = null
    when {
      lastResult.error != null -> error = lastResult.error
      lastResult.started -> {
        objective = ""
        request("get")
      }
      lastResult.snapshot != null -> snapshot = lastResult.snapshot
      else -> error = "Invalid goal response."
    }
  }
  val state = snapshot
  val enabled = pending == null && error == null && state?.supported == true && state.canControl
  val paused = state?.status == "paused" || state?.resumeRequired == true
  val canCreate = state != null && (state.goalId == null || state.status == "complete")

  AlertDialog(
    onDismissRequest = onDismiss,
    containerColor = palette.card,
    title = { Text("Goal Mode", color = palette.foreground, fontWeight = FontWeight.SemiBold) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (pending != null) Text("Updating goal…")
        error?.let { Text(it, color = palette.destructive) }
        if (state != null && (!state.supported || !state.canControl)) {
          Text("Goal controls are unavailable for this run or owner.")
        }
        if (state?.goalId != null) {
          Text(if (paused) "Paused" else state.status.orEmpty(), fontWeight = FontWeight.SemiBold)
          SelectionContainer { Text(state.objective.orEmpty(), maxLines = 6, overflow = TextOverflow.Ellipsis) }
        }
        if (canCreate) {
          OutlinedTextField(
            value = objective,
            onValueChange = { if (it.length <= 8_000) objective = it },
            enabled = enabled,
            label = { Text("New goal objective") },
            maxLines = 3,
            modifier = Modifier.fillMaxWidth(),
          )
        } else if (state?.goalId != null && (state.status == "active" || state.status == "paused")) {
          if (confirming) {
            Text("Stop pursuing this goal?")
            TextButton(onClick = { confirming = false }) { Text("Keep goal") }
            Button(enabled = enabled, onClick = { request("drop") }) { Text("Confirm cancellation") }
          } else {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
              OutlinedButton(enabled = enabled, onClick = { request(if (paused) "resume" else "pause") }) {
                Text(if (paused) "Resume" else "Pause")
              }
              OutlinedButton(enabled = enabled, onClick = { request("complete") }) { Text("Done") }
            }
            TextButton(enabled = enabled, onClick = { confirming = true }) { Text("Cancel goal") }
          }
        }
        TextButton(enabled = pending == null, onClick = { request("get") }) { Text("Refresh") }
      }
    },
    confirmButton = {
      if (canCreate) {
        Button(enabled = enabled && objective.isNotBlank(), onClick = { request("create") }) { Text("Set goal") }
      }
    },
    dismissButton = {
      TextButton(onClick = onDismiss) { Text("Close", color = palette.mutedForeground) }
    },
  )
}

/**
 * Full-screen tool result inspector for truncated/long outputs.
 */
@Composable
internal fun ToolResultViewerDialog(
  title: String,
  content: String,
  onDismiss: () -> Unit,
) {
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
          Text(title, color = palette.foreground, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
          TextButton(onClick = onDismiss) { Text("Done", color = palette.primary) }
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

/**
 * Model & Reasoning Effort Picker with live reload support.
 */
@Composable
internal fun ModelAndEffortPickerDialog(
  models: List<GajaeModelOption>,
  selectedModel: String?,
  selectedEffort: String?,
  onSelect: (model: String, effort: String?) -> Unit,
  onReload: () -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var search by remember { mutableStateOf("") }
  val q = search.trim().lowercase()
  val filtered = models.filter {
    q.isEmpty() || it.label.lowercase().contains(q) || it.value.lowercase().contains(q)
  }
  val activeModelObj = models.firstOrNull { it.value == selectedModel }

  AlertDialog(
    onDismissRequest = onDismiss,
    containerColor = palette.card,
    title = {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text("Model & effort", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
        TextButton(onClick = onReload) { Text("Reload", color = palette.primary, fontSize = 12.sp) }
      }
    },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (activeModelObj != null && activeModelObj.effortValues.isNotEmpty()) {
          Text("Reasoning effort", color = palette.mutedForeground, fontSize = 11.sp)
          Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            activeModelObj.effortValues.forEach { eff ->
              GajaeFilterChip(eff, selected = selectedEffort == eff) {
                onSelect(activeModelObj.value, eff)
              }
            }
          }
        }
        OutlinedTextField(
          value = search,
          onValueChange = { search = it },
          placeholder = { Text("Filter models…", fontSize = 12.sp) },
          singleLine = true,
          modifier = Modifier.fillMaxWidth(),
        )
        LazyColumn(modifier = Modifier.heightIn(max = 300.dp)) {
          items(filtered, key = { it.value }) { m ->
            val active = m.value == selectedModel
            Column(
              modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(8.dp))
                .background(if (active) palette.primary.copy(alpha = 0.14f) else palette.card)
                .clickable {
                  onSelect(m.value, m.effortDefault ?: "default")
                  onDismiss()
                }
                .padding(horizontal = 10.dp, vertical = 8.dp),
            ) {
              Text(
                m.label,
                color = if (active) palette.primary else palette.foreground,
                fontSize = 13.sp,
                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              Text(
                buildString {
                  if (!m.group.isNullOrBlank()) append(m.group).append(" · ")
                  append(m.value)
                },
                color = palette.mutedForeground,
                fontSize = 10.sp,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }
      }
    },
    confirmButton = { TextButton(onClick = onDismiss) { Text("Done") } },
  )
}

/**
 * Skill picker modal inserting skill prompt/command cleanly into composer.
 */
@Composable
internal fun SkillPickerDialog(
  skills: List<GajaeSkillItem>,
  onPick: (GajaeSkillItem) -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var q by remember { mutableStateOf("") }
  val filtered = skills.filter {
    q.isBlank() || it.name.contains(q, ignoreCase = true) || it.description.contains(q, ignoreCase = true)
  }
  AlertDialog(
    onDismissRequest = onDismiss,
    containerColor = palette.card,
    title = { Text("Skills (${skills.size})", color = palette.foreground, fontWeight = FontWeight.SemiBold) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
          value = q,
          onValueChange = { q = it },
          placeholder = { Text("Filter skills…", fontSize = 12.sp) },
          singleLine = true,
          modifier = Modifier.fillMaxWidth(),
        )
        LazyColumn(modifier = Modifier.heightIn(max = 280.dp)) {
          if (filtered.isEmpty()) item { GajaeEmptyState("No skills found") }
          items(filtered, key = { it.name }) { skill ->
            Column(
              modifier = Modifier
                .fillMaxWidth()
                .clickable { onPick(skill); onDismiss() }
                .padding(vertical = 8.dp),
            ) {
              Text("/skill:${skill.name}", color = palette.primary, fontFamily = FontFamily.Monospace, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
              if (skill.description.isNotBlank()) {
                Text(skill.description, color = palette.mutedForeground, fontSize = 11.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
              }
            }
            HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
          }
        }
      }
    },
    confirmButton = { TextButton(onClick = onDismiss) { Text("Close") } },
  )
}

/**
 * Scheduled messages manager & schedule-send creator dialog.
 */
@Composable
internal fun SchedulesDialog(
  schedules: List<GajaeScheduleItem>,
  activeSessionId: String?,
  activeModel: String = "",
  activeEffort: String = "default",
  api: GajaeApiClient,
  onRefresh: () -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var prompt by remember { mutableStateOf("") }
  var delayMinutes by remember { mutableStateOf("60") }
  var mode by remember { mutableStateOf("time") }
  var error by remember { mutableStateOf<String?>(null) }

  AlertDialog(
    onDismissRequest = onDismiss,
    containerColor = palette.card,
    title = { Text("Scheduled Messages", color = palette.foreground, fontWeight = FontWeight.SemiBold) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        error?.let { GajaeErrorBanner(it) }
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          listOf("time", "idle", "quota").forEach { m ->
            GajaeFilterChip(m, selected = mode == m) { mode = m }
          }
        }
        OutlinedTextField(
          value = prompt,
          onValueChange = { prompt = it },
          label = { Text("Message to send") },
          maxLines = 3,
          modifier = Modifier.fillMaxWidth(),
        )
        if (mode == "time") {
          OutlinedTextField(
            value = delayMinutes,
            onValueChange = { delayMinutes = it.filter(Char::isDigit) },
            label = { Text("Send in (minutes)") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
          )
        }
        Button(
          onClick = {
            val sid = activeSessionId
            if (sid.isNullOrBlank()) { error = "Select a session first."; return@Button }
            if (prompt.isBlank()) return@Button
            val mins = delayMinutes.toLongOrNull()?.coerceAtLeast(1L) ?: 60L
            val dueAt = System.currentTimeMillis() + mins * 60_000L
            api.createSchedule(sid, prompt, model = activeModel, effort = activeEffort, mode = mode, dueAtMillis = dueAt) { res ->
              res.onSuccess {
                prompt = ""
                onRefresh()
              }.onFailure { error = it.message }
            }
          },
          enabled = prompt.isNotBlank() && !activeSessionId.isNullOrBlank(),
          modifier = Modifier.fillMaxWidth(),
        ) { Text("Schedule message") }
        HorizontalDivider(color = palette.border)
        LazyColumn(modifier = Modifier.heightIn(max = 220.dp)) {
          if (schedules.isEmpty()) item { GajaeEmptyState("No scheduled messages") }
          items(schedules, key = { it.id }) { s ->
            Column(
              modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 6.dp),
            ) {
              Text(s.prompt, color = palette.foreground, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(
                  listOfNotNull(s.status, s.runAt?.let(::scheduleTimeLabel), s.lastError).joinToString(" · "),
                  color = palette.mutedForeground,
                  fontSize = 10.sp,
                )
                if (s.status in CANCELLABLE_SCHEDULES) {
                  Text(
                    "Cancel",
                    color = palette.destructive,
                    fontSize = 11.sp,
                    modifier = Modifier.clickable {
                      api.scheduleAction(s.id, "cancel") { res ->
                        res.onFailure { error = it.message }
                        onRefresh()
                      }
                    },
                  )
                }
              }
            }
            HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
          }
        }
      }
    },
    confirmButton = { TextButton(onClick = onDismiss) { Text("Done") } },
  )
}

/** The server refuses to cancel a schedule in any other state. */
private val CANCELLABLE_SCHEDULES = setOf("scheduled", "paused", "failed", "uncertain")

private fun scheduleTimeLabel(instant: String): String =
  DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(Instant.parse(instant))
