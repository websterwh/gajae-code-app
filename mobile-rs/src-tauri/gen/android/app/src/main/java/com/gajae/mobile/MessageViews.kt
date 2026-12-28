package com.gajae.mobile

import android.graphics.Bitmap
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun MessageRow(
  message: GajaeChatMessage,
  serverOrigin: String,
  api: GajaeApiClient?,
  showImagePreviews: Boolean,
  toolDensity: ToolOutputDensity = ToolOutputDensity.NORMAL,
  onImageClick: (Bitmap) -> Unit,
  onBranchFromMessage: ((String) -> Unit)? = null,
  onSpeakMessage: ((String) -> Unit)? = null,
  onInspectFullToolResult: ((GajaeChatMessage) -> Unit)? = null,
) {
  val palette = GajaeTheme.palette
  val clipboard = LocalClipboardManager.current

  when (message.kind) {
    "thinking" -> {
      var expanded by remember(message.id) { mutableStateOf(toolDensity == ToolOutputDensity.VERBOSE) }
      Surface(
        color = palette.muted,
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier
          .fillMaxWidth()
          .clickable { expanded = !expanded },
      ) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
          Text(
            text = if (expanded) "Thinking (tap to hide)" else "Thinking… (tap to expand)",
            color = palette.mutedForeground,
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
          )
          if (expanded && message.content.isNotBlank()) {
            Spacer(Modifier.height(4.dp))
            SelectionContainer {
              Text(
                text = message.content,
                color = palette.mutedForeground,
                fontSize = 12.sp,
                lineHeight = 17.sp,
              )
            }
          }
        }
      }
    }
    "tool_use" -> {
      var expanded by remember(message.id) { mutableStateOf(toolDensity == ToolOutputDensity.VERBOSE) }
      val summary = remember(message.toolName, message.toolInputJson, message.content) {
        toolCardSummary(message.toolName ?: "tool", message.toolInputJson ?: message.content)
      }
      Surface(
        color = palette.card,
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier
          .fillMaxWidth()
          .border(1.dp, palette.border, RoundedCornerShape(10.dp))
          .clickable { expanded = !expanded },
      ) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Row(
              modifier = Modifier.weight(1f),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              Surface(
                color = palette.primary.copy(alpha = 0.14f),
                shape = RoundedCornerShape(5.dp),
              ) {
                Text(
                  text = (message.toolName ?: "tool").lowercase(),
                  color = palette.primary,
                  fontSize = 10.sp,
                  fontWeight = FontWeight.SemiBold,
                  fontFamily = FontFamily.Monospace,
                  modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                )
              }
              if (summary.isNotBlank() && toolDensity != ToolOutputDensity.COMPACT) {
                Text(
                  text = summary,
                  color = palette.foreground,
                  fontSize = 11.sp,
                  fontFamily = FontFamily.Monospace,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
            Text(
              text = if (expanded) "Hide" else "Details",
              color = palette.mutedForeground,
              fontSize = 10.sp,
            )
          }
          if (expanded && (message.toolInputJson ?: message.content).isNotBlank()) {
            Spacer(Modifier.height(6.dp))
            Surface(color = palette.muted.copy(alpha = 0.7f), shape = RoundedCornerShape(6.dp), modifier = Modifier.fillMaxWidth()) {
              SelectionContainer {
                Text(
                  text = message.toolInputJson ?: message.content,
                  color = palette.foreground,
                  fontSize = 10.sp,
                  fontFamily = FontFamily.Monospace,
                  lineHeight = 14.sp,
                  modifier = Modifier.padding(8.dp),
                )
              }
            }
          }
          if (showImagePreviews && message.images.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            MessageImageStrip(message.images, serverOrigin, api, onImageClick)
          }
        }
      }
    }
    "tool_result" -> {
      var expanded by remember(message.id) { mutableStateOf(message.isError || toolDensity == ToolOutputDensity.VERBOSE) }
      Surface(
        color = if (message.isError) palette.destructive.copy(alpha = 0.08f) else palette.muted,
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier
          .fillMaxWidth()
          .clickable { expanded = !expanded },
      ) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = if (message.isError) "Tool error${message.toolName?.let { " · $it" } ?: ""}"
              else "Result${message.toolName?.let { " · $it" } ?: ""}",
              color = if (message.isError) palette.destructive else palette.mutedForeground,
              fontSize = 11.sp,
              fontWeight = FontWeight.Medium,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
              if (message.truncated && onInspectFullToolResult != null) {
                Text(
                  text = "Full output",
                  color = palette.primary,
                  fontSize = 10.sp,
                  fontWeight = FontWeight.SemiBold,
                  modifier = Modifier.clickable { onInspectFullToolResult(message) },
                )
              }
              if (message.content.isNotBlank()) {
                Text(
                  text = if (expanded) "Hide" else "Show",
                  color = palette.mutedForeground,
                  fontSize = 10.sp,
                )
              }
            }
          }
          if (expanded && message.content.isNotBlank()) {
            Spacer(Modifier.height(5.dp))
            SelectionContainer {
              val isDiff = message.content.lineSequence().any { it.startsWith("@@ ") }
              if (isDiff) {
                UnifiedDiffText(message.content)
              } else {
                Text(
                  text = message.content,
                  color = if (message.isError) palette.destructive else palette.foreground,
                  fontSize = 11.sp,
                  fontFamily = FontFamily.Monospace,
                  lineHeight = 15.sp,
                )
              }
            }
          }
          if (showImagePreviews && message.images.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            MessageImageStrip(message.images, serverOrigin, api, onImageClick)
          }
        }
      }
    }
    "error" -> {
      Surface(
        color = palette.destructive.copy(alpha = 0.1f),
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier
          .fillMaxWidth()
          .border(1.dp, palette.destructive.copy(alpha = 0.35f), RoundedCornerShape(10.dp)),
      ) {
        SelectionContainer {
          Text(
            text = message.content,
            color = palette.destructive,
            fontSize = 13.sp,
            modifier = Modifier.padding(12.dp),
          )
        }
      }
    }
    "system" -> {
      Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Text(
          text = message.content,
          color = palette.mutedForeground,
          fontSize = 11.sp,
          modifier = Modifier.padding(vertical = 4.dp),
        )
      }
    }
    else -> {
      val isUser = message.role == "user"
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
      ) {
        if (isUser) {
          Column(horizontalAlignment = Alignment.End, modifier = Modifier.widthIn(max = 310.dp)) {
            if (showImagePreviews && message.images.isNotEmpty()) {
              MessageImageStrip(message.images, serverOrigin, api, onImageClick)
              if (message.content.isNotBlank()) Spacer(Modifier.height(4.dp))
            }
            if (message.content.isNotBlank()) {
              Surface(
                color = palette.chatBubble,
                shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomStart = 16.dp, bottomEnd = 4.dp),
              ) {
                SelectionContainer {
                  Text(
                    text = message.content,
                    color = palette.chatBubbleForeground,
                    fontSize = 14.sp,
                    lineHeight = 20.sp,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                  )
                }
              }
            }
            if (message.content.isNotBlank()) {
              Row(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.padding(top = 2.dp, end = 4.dp),
              ) {
                Text(
                  "Copy",
                  color = palette.mutedForeground,
                  fontSize = 10.sp,
                  modifier = Modifier.clickable { clipboard.setText(AnnotatedString(message.content)) },
                )
                if (!message.entryId.isNullOrBlank() && onBranchFromMessage != null) {
                  Text(
                    "Branch",
                    color = palette.mutedForeground,
                    fontSize = 10.sp,
                    modifier = Modifier.clickable { onBranchFromMessage(message.entryId) },
                  )
                }
              }
            }
          }
        } else {
          Column(horizontalAlignment = Alignment.Start, modifier = Modifier.widthIn(max = 345.dp)) {
            Surface(
              color = palette.card,
              shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomEnd = 16.dp, bottomStart = 4.dp),
              modifier = Modifier
                .border(1.dp, palette.border, RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomEnd = 16.dp, bottomStart = 4.dp)),
            ) {
              SelectionContainer {
                RichMarkdownText(
                  text = message.content,
                  modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                )
              }
            }
            if (message.content.isNotBlank()) {
              Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.padding(top = 2.dp, start = 6.dp),
              ) {
                Text(
                  "Copy",
                  color = palette.mutedForeground,
                  fontSize = 10.sp,
                  modifier = Modifier.clickable { clipboard.setText(AnnotatedString(message.content)) },
                )
                if (onSpeakMessage != null) {
                  Text(
                    "Speak",
                    color = palette.mutedForeground,
                    fontSize = 10.sp,
                    modifier = Modifier.clickable { onSpeakMessage(message.content) },
                  )
                }
                if (!message.entryId.isNullOrBlank() && onBranchFromMessage != null) {
                  Text(
                    "Branch",
                    color = palette.mutedForeground,
                    fontSize = 10.sp,
                    modifier = Modifier.clickable { onBranchFromMessage(message.entryId) },
                  )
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
internal fun UnifiedDiffText(diff: String) {
  val palette = GajaeTheme.palette
  Column(modifier = Modifier.fillMaxWidth()) {
    diff.lineSequence().take(400).forEach { line ->
      val bg = when {
        line.startsWith("+") && !line.startsWith("+++") -> Color(0xFF10B981).copy(alpha = 0.16f)
        line.startsWith("-") && !line.startsWith("---") -> palette.destructive.copy(alpha = 0.16f)
        line.startsWith("@@") -> palette.primary.copy(alpha = 0.14f)
        else -> Color.Transparent
      }
      val fg = when {
        line.startsWith("+") && !line.startsWith("+++") -> Color(0xFF059669)
        line.startsWith("-") && !line.startsWith("---") -> palette.destructive
        line.startsWith("@@") -> palette.primary
        else -> palette.foreground
      }
      Text(
        text = line.ifEmpty { " " },
        color = fg,
        fontFamily = FontFamily.Monospace,
        fontSize = 10.sp,
        lineHeight = 14.sp,
        modifier = Modifier
          .fillMaxWidth()
          .background(bg)
          .padding(horizontal = 4.dp),
      )
    }
  }
}

internal fun toolCardSummary(toolName: String, rawInput: String): String {
  if (rawInput.isBlank()) return ""
  return runCatching {
    val obj = org.json.JSONObject(rawInput)
    when (toolName.lowercase()) {
      "bash" -> obj.optString("command").ifBlank { obj.optString("intent") }
      "read", "edit", "write" -> obj.optString("path").ifBlank { obj.optString("file") }
      "search" -> obj.optString("pattern")
      "find" -> obj.optJSONArray("paths")?.optString(0).orEmpty()
      "web_search" -> obj.optString("query")
      else -> obj.optString("intent").ifBlank { obj.optString("path") }.ifBlank { obj.optString("command") }
    }
  }.getOrDefault(rawInput).take(90)
}

@Composable
private fun MessageImageStrip(
  images: List<GajaeImageRef>,
  serverOrigin: String,
  api: GajaeApiClient?,
  onImageClick: (Bitmap) -> Unit,
) {
  LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    items(images, key = { it.path }) { img ->
      GajaeRemoteImage(
        image = img,
        serverOrigin = serverOrigin,
        api = api,
        onClick = onImageClick,
      )
    }
  }
}

@Composable
internal fun LiveAssistantBubble(
  text: String,
  thinking: String,
  status: String?,
) {
  val palette = GajaeTheme.palette
  Surface(
    color = palette.card,
    shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomEnd = 16.dp, bottomStart = 4.dp),
    modifier = Modifier
      .fillMaxWidth()
      .border(1.dp, palette.primary.copy(alpha = 0.4f), RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomEnd = 16.dp, bottomStart = 4.dp)),
  ) {
    Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.6.dp, color = palette.primary)
        Text(
          text = status?.takeIf { it.isNotBlank() } ?: "Working…",
          color = palette.mutedForeground,
          fontSize = 11.sp,
          fontWeight = FontWeight.Medium,
        )
      }
      if (thinking.isNotBlank()) {
        Spacer(Modifier.height(4.dp))
        Text(
          text = thinking,
          color = palette.mutedForeground,
          fontSize = 11.sp,
          lineHeight = 15.sp,
          maxLines = 4,
          overflow = TextOverflow.Ellipsis,
        )
      }
      if (text.isNotBlank()) {
        Spacer(Modifier.height(6.dp))
        RichMarkdownText(text = text)
      }
    }
  }
}

@Composable
internal fun PermissionApprovalCard(
  request: GajaePermissionRequest,
  onRespond: (allow: Boolean, always: Boolean) -> Unit,
) {
  val palette = GajaeTheme.palette
  Surface(
    color = palette.card,
    shape = RoundedCornerShape(12.dp),
    modifier = Modifier
      .fillMaxWidth()
      .border(1.5.dp, palette.primary.copy(alpha = 0.7f), RoundedCornerShape(12.dp)),
  ) {
    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = "Approve ${request.toolName}?",
          color = palette.foreground,
          fontWeight = FontWeight.SemiBold,
          fontSize = 13.sp,
        )
        Text(
          text = "Permission",
          color = palette.primary,
          fontSize = 10.sp,
          fontWeight = FontWeight.SemiBold,
        )
      }
      if (!request.context.isNullOrBlank()) {
        Text(text = request.context, color = palette.mutedForeground, fontSize = 12.sp)
      }
      if (request.inputSummary.isNotBlank()) {
        Surface(color = palette.muted, shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()) {
          SelectionContainer {
            Text(
              text = request.inputSummary,
              color = palette.foreground,
              fontFamily = FontFamily.Monospace,
              fontSize = 11.sp,
              lineHeight = 15.sp,
              maxLines = 8,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.padding(8.dp),
            )
          }
        }
      }
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
        Button(
          onClick = { onRespond(true, false) },
          colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
          modifier = Modifier.weight(1f),
        ) {
          Text("Allow", fontSize = 12.sp)
        }
        OutlinedButton(
          onClick = { onRespond(true, true) },
          modifier = Modifier.weight(1f),
        ) {
          Text("Always", fontSize = 12.sp, color = palette.foreground)
        }
        OutlinedButton(
          onClick = { onRespond(false, false) },
          modifier = Modifier.weight(1f),
        ) {
          Text("Deny", fontSize = 12.sp, color = palette.destructive)
        }
      }
    }
  }
}

@Composable
internal fun ServerDrainingOverlay(onRetry: () -> Unit) {
  val palette = GajaeTheme.palette
  Box(
    modifier = Modifier
      .fillMaxSize()
      .background(Color.Black.copy(alpha = 0.55f)),
    contentAlignment = Alignment.Center,
  ) {
    Surface(
      color = palette.card,
      shape = RoundedCornerShape(16.dp),
      modifier = Modifier
        .padding(24.dp)
        .border(1.dp, palette.border, RoundedCornerShape(16.dp)),
    ) {
      Column(
        modifier = Modifier.padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        CircularProgressIndicator(modifier = Modifier.size(28.dp), color = palette.primary)
        Text("Reconnecting to server…", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
        Text(
          "The server is restarting. Your session will resume automatically.",
          color = palette.mutedForeground,
          fontSize = 12.sp,
        )
        OutlinedButton(onClick = onRetry) {
          Text("Retry now", fontSize = 12.sp)
        }
      }
    }
  }
}
