package com.gajae.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun ChatComposer(
  draft: String,
  onDraftChange: (String) -> Unit,
  activeSessionId: String?,
  isRunning: Boolean,
  queuedMessages: List<String>,
  onRemoveQueued: (Int) -> Unit,
  onSteerQueued: (Int) -> Unit = {},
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

  val slashQuery = if (draft.startsWith("/") && !draft.contains(' ') && !draft.contains('\n')) draft.lowercase() else null
  val matchingCommands = if (slashQuery != null) {
    slashCommands.filter { it.name.lowercase().startsWith(slashQuery) }.take(8)
  } else emptyList()

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .background(palette.sidebar)
      .navigationBarsPadding()
      .imePadding(),
  ) {
    HorizontalDivider(color = palette.border)

    // Queued messages strip with Steer-Now & Remove
    if (queuedMessages.isNotEmpty()) {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .background(palette.muted.copy(alpha = 0.65f))
          .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Text(
          text = "Queued (${queuedMessages.size})",
          color = palette.mutedForeground,
          fontSize = 10.sp,
          fontWeight = FontWeight.SemiBold,
        )
        queuedMessages.forEachIndexed { idx, q ->
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Text(
              text = q,
              color = palette.foreground,
              fontSize = 12.sp,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
            if (isRunning) {
              Text(
                text = "Steer",
                color = palette.primary,
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                  .clickable { onSteerQueued(idx) }
                  .padding(horizontal = 4.dp),
              )
            }
            Text(
              text = "×",
              color = palette.mutedForeground,
              fontSize = 16.sp,
              modifier = Modifier
                .clickable { onRemoveQueued(idx) }
                .padding(horizontal = 4.dp),
            )
          }
        }
      }
    }

    // Slash command suggestions popup
    if (matchingCommands.isNotEmpty()) {
      Surface(
        color = palette.card,
        modifier = Modifier
          .fillMaxWidth()
          .border(1.dp, palette.border),
      ) {
        LazyColumn(modifier = Modifier.heightIn(max = 200.dp)) {
          items(matchingCommands, key = { it.name }) { cmd ->
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .clickable { onPickCommand(cmd.name) }
                .padding(horizontal = 14.dp, vertical = 9.dp),
              horizontalArrangement = Arrangement.SpaceBetween,
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = cmd.name,
                color = palette.primary,
                fontFamily = FontFamily.Monospace,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
              )
              if (cmd.description.isNotBlank()) {
                Spacer(Modifier.width(12.dp))
                Text(
                  text = cmd.description,
                  color = palette.mutedForeground,
                  fontSize = 11.sp,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f),
                )
              }
            }
          }
        }
      }
    }

    // Pending uploaded image/file attachments
    if (pendingImages.isNotEmpty() || uploadingImages) {
      LazyRow(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 10.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        itemsIndexed(pendingImages) { idx, img ->
          Surface(
            color = palette.card,
            shape = RoundedCornerShape(8.dp),
            modifier = Modifier.border(1.dp, palette.border, RoundedCornerShape(8.dp)),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              Text(
                text = img.name ?: img.path.substringAfterLast('/'),
                color = palette.foreground,
                fontSize = 11.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 120.dp),
              )
              Text(
                text = "×",
                color = palette.mutedForeground,
                fontSize = 14.sp,
                modifier = Modifier.clickable { onRemoveImage(idx) },
              )
            }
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

    // Action chips row (horizontally scrollable for full 1:1 controls on phone width)
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .horizontalScroll(rememberScrollState())
        .padding(horizontal = 10.dp, vertical = 5.dp),
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      ComposerChip(modelLabel, enabled = activeSessionId != null, onClick = onOpenModelPicker, maxWidth = 170)
      ComposerChip("Mode: $permissionMode", enabled = activeSessionId != null, onClick = onCyclePermissionMode)
      ComposerChip("+ Image", enabled = activeSessionId != null && !uploadingImages, onClick = onPickImages)
      ComposerChip("+ File", enabled = activeSessionId != null && !uploadingImages, onClick = onPickFiles)
      ComposerChip("Skills", enabled = activeSessionId != null, onClick = onOpenSkills)
      ComposerChip("/btw", enabled = activeSessionId != null, onClick = onOpenBtw)
      ComposerChip("Goal", enabled = activeSessionId != null, onClick = onOpenGoal)
      ComposerChip("Schedule", enabled = activeSessionId != null, onClick = onOpenSchedule)
      ComposerChip("Tools: ${toolDensity.name.lowercase()}", enabled = true, onClick = onCycleToolDensity)
      if (voiceEnabled) {
        Surface(
          color = if (voiceRecording) palette.destructive else palette.card,
          shape = RoundedCornerShape(999.dp),
          modifier = Modifier
            .border(1.dp, if (voiceRecording) palette.destructive else palette.border, RoundedCornerShape(999.dp))
            .clickable(enabled = activeSessionId != null) { onToggleVoice() },
        ) {
          Text(
            text = if (voiceRecording) "Stop mic" else "Mic",
            color = if (voiceRecording) palette.primaryForeground else palette.foreground,
            fontSize = 11.sp,
            fontWeight = if (voiceRecording) FontWeight.SemiBold else FontWeight.Normal,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
          )
        }
      }
    }

    // Input row
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(start = 10.dp, end = 10.dp, bottom = 10.dp),
      verticalAlignment = Alignment.Bottom,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      OutlinedTextField(
        value = draft,
        onValueChange = onDraftChange,
        placeholder = {
          Text(
            text = if (activeSessionId == null) "Select a session"
            else if (isRunning) "Queue or steer a message…"
            else "Message Gajae… (or / for commands)",
            color = palette.mutedForeground,
            fontSize = 14.sp,
          )
        },
        enabled = activeSessionId != null,
        maxLines = 6,
        colors = OutlinedTextFieldDefaults.colors(
          focusedBorderColor = palette.primary,
          unfocusedBorderColor = palette.border,
          focusedContainerColor = palette.card,
          unfocusedContainerColor = palette.card,
          focusedTextColor = palette.foreground,
          unfocusedTextColor = palette.foreground,
          cursorColor = palette.primary,
        ),
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.weight(1f),
      )

      val canSend = activeSessionId != null && (draft.isNotBlank() || pendingImages.isNotEmpty())
      if (isRunning && !canSend) {
        Button(
          onClick = onAbort,
          colors = ButtonDefaults.buttonColors(containerColor = palette.destructive, contentColor = palette.primaryForeground),
          shape = RoundedCornerShape(12.dp),
          contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
        ) {
          Text("Stop", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
      } else {
        Button(
          onClick = onSend,
          enabled = canSend && !uploadingImages,
          colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
          shape = RoundedCornerShape(12.dp),
          contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        ) {
          Text(if (isRunning) "Queue" else "Send", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        }
      }
    }
  }
}

@Composable
private fun ComposerChip(
  label: String,
  enabled: Boolean,
  onClick: () -> Unit,
  maxWidth: Int = 140,
) {
  val palette = GajaeTheme.palette
  Surface(
    color = palette.card,
    shape = RoundedCornerShape(999.dp),
    modifier = Modifier
      .border(1.dp, palette.border, RoundedCornerShape(999.dp))
      .clickable(enabled = enabled, onClick = onClick),
  ) {
    Text(
      text = label,
      color = if (enabled) palette.foreground else palette.mutedForeground,
      fontSize = 11.sp,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier
        .widthIn(max = maxWidth.dp)
        .padding(horizontal = 10.dp, vertical = 4.dp),
    )
  }
}
