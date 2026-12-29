package com.gajae.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ChatComposer(
  draft: String,
  onDraftChange: (String) -> Unit,
  activeSessionId: String?,
  isRunning: Boolean,
  queuedMessages: List<QueuedMessage>,
  onRemoveQueued: (QueuedMessage) -> Unit,
  onSteerQueued: (QueuedMessage) -> Unit = {},
  onSendQueued: (QueuedMessage) -> Unit = {},
  pendingImages: List<GajaeImageRef>,
  uploadingImages: Boolean,
  onPickImages: () -> Unit,
  onPickFiles: () -> Unit = {},
  onRemoveImage: (Int) -> Unit,
  voiceEnabled: Boolean,
  voiceRecording: Boolean,
  onToggleVoice: () -> Unit,
  slashCommands: List<GajaeSlashCommand>,
  onPickCommand: (String) -> Unit,
  modelLabel: String,
  onOpenModelPicker: () -> Unit,
  contextPercent: Double? = null,
  permissionMode: String = "bypass",
  onCyclePermissionMode: () -> Unit = {},
  toolDensity: ToolOutputDensity = ToolOutputDensity.NORMAL,
  onCycleToolDensity: () -> Unit = {},
  onOpenSkills: () -> Unit = {},
  onOpenGoal: () -> Unit = {},
  onOpenBtw: () -> Unit = {},
  onOpenSchedule: () -> Unit = {},
  onSend: () -> Unit,
  onAbort: () -> Unit,
) {
  val palette = GajaeTheme.palette
  val active = activeSessionId != null
  val canSend = active && (draft.isNotBlank() || pendingImages.isNotEmpty())
  var focused by remember { mutableStateOf(false) }
  var attachMenu by remember(activeSessionId) { mutableStateOf(false) }
  var moreMenu by remember(activeSessionId) { mutableStateOf(false) }
  val slashQuery = if (draft.startsWith("/") && !draft.contains(' ') && !draft.contains('\n')) draft.lowercase() else null
  val matchingCommands = if (slashQuery != null) {
    slashCommands.filter { it.name.lowercase().startsWith(slashQuery) }.take(8)
  } else emptyList()

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .background(palette.background)
      .navigationBarsPadding()
      .imePadding()
      .padding(start = 8.dp, end = 8.dp, bottom = 8.dp),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    if (queuedMessages.isNotEmpty()) {
      LazyColumn(
        modifier = Modifier.fillMaxWidth().heightIn(max = 128.dp)
          .background(palette.muted.copy(alpha = 0.65f), RoundedCornerShape(12.dp))
          .padding(horizontal = 12.dp, vertical = 6.dp),
      ) {
        item {
          Text("Queued (${queuedMessages.size})", color = palette.mutedForeground, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
        }
        items(queuedMessages, key = { it.id }) { message ->
          Row(verticalAlignment = Alignment.CenterVertically) {
            val label = listOfNotNull(
              message.content.ifBlank { null },
              message.images.size.takeIf { it > 0 }?.let { "$it attachment${if (it == 1) "" else "s"}" },
              "waiting for the agent".takeIf { message.awaitingSteer },
            ).joinToString(" · ")
            Text(label, color = palette.foreground, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (isRunning && message.canSteer) {
              ComposerButton(GajaeGlyph.Forward, "Steer now", onClick = { onSteerQueued(message) })
            } else if (!isRunning && !message.awaitingSteer) {
              ComposerButton(GajaeGlyph.ArrowUp, "Send queued message", onClick = { onSendQueued(message) })
            }
            ComposerButton(GajaeGlyph.X, "Remove queued message", onClick = { onRemoveQueued(message) })
          }
        }
      }
    }

    if (matchingCommands.isNotEmpty()) {
      val shape = RoundedCornerShape(12.dp)
      Surface(color = palette.card, shape = shape, modifier = Modifier.fillMaxWidth().border(1.dp, palette.border, shape)) {
        LazyColumn(modifier = Modifier.heightIn(max = 200.dp)) {
          items(matchingCommands, key = { it.name }) { cmd ->
            Row(
              modifier = Modifier.fillMaxWidth().clickable { onPickCommand(cmd.name) }
                .padding(horizontal = 14.dp, vertical = 9.dp),
              horizontalArrangement = Arrangement.spacedBy(12.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(cmd.name, color = palette.primary, fontFamily = FontFamily.Monospace, fontSize = 13.sp, fontWeight = FontWeight.Medium)
              if (cmd.description.isNotBlank()) {
                Text(cmd.description, color = palette.mutedForeground, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
              }
            }
          }
        }
      }
    }

    val shape = RoundedCornerShape(16.dp)
    Surface(
      color = palette.card,
      shape = shape,
      shadowElevation = if (focused) 3.dp else 1.dp,
      modifier = Modifier.fillMaxWidth()
        .border(1.dp, if (focused) palette.border else palette.border.copy(alpha = 0.6f), shape),
    ) {
      Column {
        if (pendingImages.isNotEmpty() || uploadingImages) {
          LazyRow(
            modifier = Modifier.fillMaxWidth().padding(start = 12.dp, top = 12.dp, end = 12.dp)
              .background(palette.muted.copy(alpha = 0.4f), RoundedCornerShape(12.dp)).padding(8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            itemsIndexed(pendingImages) { idx, img ->
              val filename = img.name ?: img.path.substringAfterLast('/')
              Row(
                modifier = Modifier.border(1.dp, palette.border, RoundedCornerShape(8.dp)).padding(start = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(filename, color = palette.foreground, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 120.dp))
                ComposerButton(GajaeGlyph.X, "Remove $filename", onClick = { onRemoveImage(idx) })
              }
            }
            if (uploadingImages) {
              item {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                  CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = palette.primary)
                  Text("Uploading…", color = palette.mutedForeground, fontSize = 11.sp)
                }
              }
            }
          }
        }

        val inputStyle = TextStyle(color = palette.foreground, fontSize = 14.sp, lineHeight = 24.sp)
        BasicTextField(
          value = draft,
          onValueChange = onDraftChange,
          enabled = active,
          minLines = 2,
          maxLines = 6,
          textStyle = inputStyle,
          cursorBrush = SolidColor(palette.primary),
          modifier = Modifier.fillMaxWidth().onFocusChanged { focused = it.isFocused },
          decorationBox = { input ->
            Box(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
              if (draft.isEmpty()) {
                Text(
                  text = when {
                    !active -> "Select a session"
                    isRunning -> "Queue or steer a message…"
                    else -> "Ask Gajae Code, use / for commands, or @ to add files…"
                  },
                  style = inputStyle,
                  color = palette.mutedForeground,
                )
              }
              input()
            }
          },
        )

        // Match the web footer: tools wrap cleanly on the left, while context/schedule/run controls stay right-aligned.
        Row(
          modifier = Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 8.dp),
          verticalAlignment = Alignment.Bottom,
          horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          FlowRow(
            modifier = Modifier.weight(1f),
            horizontalArrangement = Arrangement.spacedBy(2.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            Box {
              ComposerButton(GajaeGlyph.Plus, "Attach images or files", active && !uploadingImages, onClick = { attachMenu = true })
              DropdownMenu(expanded = attachMenu, onDismissRequest = { attachMenu = false }, containerColor = palette.card) {
                DropdownMenuItem(text = { Text("Attach image") }, onClick = { attachMenu = false; onPickImages() })
                DropdownMenuItem(text = { Text("Attach file") }, onClick = { attachMenu = false; onPickFiles() })
              }
            }
            if (voiceEnabled) {
              ComposerButton(
                glyph = if (voiceRecording) GajaeGlyph.Square else GajaeGlyph.Mic,
                label = if (voiceRecording) "Stop mic" else "Mic",
                enabled = active,
                tint = if (voiceRecording) palette.destructive else palette.mutedForeground,
                onClick = onToggleVoice,
              )
            }
            ComposerPicker(modelLabel, active, onOpenModelPicker, maxWidth = 148.dp)
            val modeIcon = when (permissionMode) {
              "bypass" -> GajaeGlyph.ShieldOff
              "ask" -> GajaeGlyph.ShieldQuestion
              else -> GajaeGlyph.ShieldHalf
            }
            ComposerPicker(permissionMode.replace('_', ' ').replaceFirstChar { it.uppercase() }, active, onCyclePermissionMode, modeIcon, maxWidth = 104.dp)
            ComposerButton(GajaeGlyph.Sparkles, "Skills", active, onClick = onOpenSkills)
            Box {
              ComposerButton(GajaeGlyph.Ellipsis, "More tools", onClick = { moreMenu = true })
              DropdownMenu(expanded = moreMenu, onDismissRequest = { moreMenu = false }, containerColor = palette.card) {
                DropdownMenuItem(text = { Text("Side chat (/btw)") }, enabled = active, onClick = { moreMenu = false; onOpenBtw() })
                DropdownMenuItem(text = { Text("Goal") }, enabled = active, onClick = { moreMenu = false; onOpenGoal() })
                DropdownMenuItem(text = { Text("Tool output: ${toolDensity.label}") }, onClick = { moreMenu = false; onCycleToolDensity() })
              }
            }
          }
          Row(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            if (contextPercent != null) {
              Box(
                modifier = Modifier.size(32.dp).semantics {
                  contentDescription = "Context used: ${contextPercent.toInt()}%"
                },
                contentAlignment = Alignment.Center,
              ) {
                GajaeProgressRing(percent = contextPercent, size = 18.dp, strokeWidth = 2.dp)
              }
            }
            ComposerButton(
              GajaeGlyph.CalendarClock,
              "Schedule",
              active,
              modifier = Modifier.border(1.dp, palette.border, CircleShape),
              onClick = onOpenSchedule,
            )
            if (isRunning) {
              if (canSend) {
                ComposerButton(
                  GajaeGlyph.ArrowUp, "Queue", !uploadingImages,
                  modifier = Modifier.border(1.dp, palette.border, CircleShape).background(palette.background, CircleShape),
                  onClick = onSend,
                )
              }
              ComposerButton(
                GajaeGlyph.Square, "Stop", tint = palette.background,
                modifier = Modifier.background(palette.foreground, CircleShape), onClick = onAbort,
              )
            } else {
              ComposerButton(
                GajaeGlyph.ArrowUp, "Send", canSend && !uploadingImages, tint = palette.primaryForeground,
                modifier = Modifier.background(palette.primary, CircleShape), onClick = onSend,
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun ComposerButton(
  glyph: GajaeGlyph,
  label: String,
  enabled: Boolean = true,
  tint: Color = GajaeTheme.palette.mutedForeground,
  modifier: Modifier = Modifier,
  onClick: () -> Unit,
) {
  Box(
    modifier = Modifier.size(30.dp).alpha(if (enabled) 1f else 0.5f).then(modifier)
      .clip(CircleShape).clickable(enabled = enabled, role = Role.Button, onClick = onClick),
    contentAlignment = Alignment.Center,
  ) {
    GajaeIcon(glyph, size = if (glyph == GajaeGlyph.Square) 13.dp else 15.dp, tint = tint, contentDescription = label)
  }
}

@Composable
private fun ComposerPicker(
  label: String,
  enabled: Boolean,
  onClick: () -> Unit,
  icon: GajaeGlyph? = null,
  maxWidth: Dp = 150.dp,
) {
  val palette = GajaeTheme.palette
  Row(
    modifier = Modifier.height(30.dp).widthIn(max = maxWidth).alpha(if (enabled) 1f else 0.5f)
      .clip(RoundedCornerShape(6.dp)).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
      .padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(3.dp),
  ) {
    if (icon != null) GajaeIcon(icon, size = 14.dp)
    Text(
      text = label,
      color = palette.mutedForeground,
      fontSize = 12.sp,
      fontWeight = FontWeight.Medium,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f, fill = false),
    )
    GajaeIcon(GajaeGlyph.ChevronDown, size = 12.dp)
  }
}
