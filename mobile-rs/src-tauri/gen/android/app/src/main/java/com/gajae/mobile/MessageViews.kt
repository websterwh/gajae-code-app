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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Composable
internal fun MessageRow(
  message: GajaeChatMessage,
  serverOrigin: String,
  api: GajaeApiClient?,
  showImagePreviews: Boolean,
  toolDensity: ToolOutputDensity = ToolOutputDensity.NORMAL,
  sessionProvider: String? = null,
  onImageClick: (Bitmap) -> Unit,
  onBranchFromMessage: ((String) -> Unit)? = null,
  onSpeakMessage: ((String) -> Unit)? = null,
  onInspectFullToolResult: ((GajaeChatMessage) -> Unit)? = null,
) {
  val palette = GajaeTheme.palette
  val clipboard = LocalClipboardManager.current

  when (message.kind) {
    "thinking" -> {
      var expanded by remember(message.id, toolDensity) { mutableStateOf(toolDensity == ToolOutputDensity.VERBOSE) }
      Column(Modifier.fillMaxWidth()) {
        Row(
          modifier = Modifier.clickable(role = Role.Button) { expanded = !expanded }.padding(vertical = 4.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text("Thinking", color = palette.mutedForeground, fontSize = 14.sp, fontWeight = FontWeight.Medium)
          DisclosureIcon(expanded)
        }
        if (expanded && message.content.isNotBlank()) {
          SelectionContainer {
            Text(message.content, color = palette.mutedForeground, fontSize = 14.sp, lineHeight = 20.sp)
          }
        }
      }
    }
    "tool_use", "tool_result" -> {
      Column(Modifier.fillMaxWidth()) {
        if (message.kind == "tool_use") {
          var expanded by remember(message.id, toolDensity) { mutableStateOf(toolDensity == ToolOutputDensity.VERBOSE) }
          val summary = remember(message.toolName, message.toolInputJson, message.content) {
            toolCardSummary(message.toolName ?: "tool", message.toolInputJson ?: message.content)
          }
          Row(
            modifier = Modifier.fillMaxWidth().clickable(role = Role.Button) { expanded = !expanded }.padding(vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Row(
              modifier = Modifier.weight(1f),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              GajaeIcon(GajaeGlyph.Terminal, size = 14.dp, tint = palette.mutedForeground, contentDescription = "Tool")
              Text(
                text = (message.toolName ?: "tool").lowercase(),
                color = palette.foreground,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              if (summary.isNotBlank() && toolDensity != ToolOutputDensity.COMPACT) {
                Text(
                  text = summary,
                  color = palette.mutedForeground,
                  fontSize = 12.sp,
                  fontFamily = FontFamily.Monospace,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
            DisclosureIcon(expanded)
          }
          if (expanded && (message.toolInputJson ?: message.content).isNotBlank()) {
            Spacer(Modifier.height(6.dp))
            Surface(color = palette.muted.copy(alpha = 0.7f), shape = RoundedCornerShape(6.dp), modifier = Modifier.fillMaxWidth()) {
              SelectionContainer {
                Text(
                  text = message.toolInputJson ?: message.content,
                  color = palette.foreground,
                  fontSize = 12.sp,
                  fontFamily = FontFamily.Monospace,
                  lineHeight = 18.sp,
                  modifier = Modifier.padding(8.dp),
                )
              }
            }
          }
        }
        val output = if (message.kind == "tool_result") message.content else message.toolResultContent
        if (output != null) {
          var expanded by remember(message.id, message.isError, toolDensity) {
            mutableStateOf(message.isError || toolDensity == ToolOutputDensity.VERBOSE)
          }
          Row(
            modifier = Modifier.fillMaxWidth().clickable(enabled = output.isNotBlank(), role = Role.Button) {
              expanded = !expanded
            }.padding(start = 8.dp, top = 4.dp, bottom = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = if (message.isError) "Tool error${message.toolName?.let { " · $it" } ?: ""}"
              else "Result${message.toolName?.let { " · $it" } ?: ""}",
              color = if (message.isError) palette.destructive else palette.mutedForeground,
              modifier = Modifier.weight(1f),
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              fontSize = 12.sp,
              fontWeight = FontWeight.Medium,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
              if (message.truncated && onInspectFullToolResult != null) {
                Text(
                  text = "Full output",
                  color = palette.primary,
                  fontSize = 12.sp,
                  fontWeight = FontWeight.SemiBold,
                  modifier = Modifier.clickable { onInspectFullToolResult(message) },
                )
              }
              if (output.isNotBlank()) {
                DisclosureIcon(expanded)
              }
            }
          }
          if (expanded && output.isNotBlank()) {
            Spacer(Modifier.height(5.dp))
            SelectionContainer {
              val isDiff = remember(output) { output.lineSequence().any { it.startsWith("@@ ") } }
              if (isDiff) {
                UnifiedDiffText(output)
              } else {
                Text(
                  text = output,
                  color = if (message.isError) palette.destructive else palette.foreground,
                  fontSize = 12.sp,
                  fontFamily = FontFamily.Monospace,
                  lineHeight = 18.sp,
                )
              }
            }
          }
        }
        if (showImagePreviews && message.images.isNotEmpty()) {
          Spacer(Modifier.height(6.dp))
          MessageImageStrip(message.images, serverOrigin, api, onImageClick)
        }
      }
    }
    "error", "system" -> {
      val isError = message.kind == "error"
      val shape = RoundedCornerShape(8.dp)
      val outline = if (isError) palette.destructive.copy(alpha = 0.3f) else palette.border.copy(alpha = 0.6f)
      Surface(
        color = if (isError) palette.destructive.copy(alpha = 0.1f) else palette.muted.copy(alpha = 0.4f),
        shape = shape,
        modifier = Modifier.fillMaxWidth().border(1.dp, outline, shape),
      ) {
        SelectionContainer {
          Text(
            text = message.content,
            color = if (isError) palette.foreground else palette.mutedForeground,
            fontSize = 12.sp,
            lineHeight = 16.sp,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
          )
        }
      }
    }
    else -> {
      val isUser = message.role == "user"
      val time = remember(message.timestamp) { message.timestamp?.let(::messageTime) }
      Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp),
        horizontalAlignment = if (isUser) Alignment.End else Alignment.Start,
      ) {
        if (!isUser && !sessionProvider.isNullOrBlank() && sessionProvider != "gjc") {
          Row(
            modifier = Modifier.padding(bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            ProviderLogo(sessionProvider, size = 18.dp)
            Text(
              text = providerDisplayTitle(sessionProvider),
              color = palette.foreground,
              fontSize = 14.sp,
              fontWeight = FontWeight.Medium,
            )
          }
        }
        if (showImagePreviews && message.images.isNotEmpty()) {
          MessageImageStrip(message.images, serverOrigin, api, onImageClick)
          if (message.content.isNotBlank()) Spacer(Modifier.height(8.dp))
        }
        if (message.content.isNotBlank()) {
          if (isUser) {
            Surface(
              color = palette.chatBubble,
              shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomStart = 16.dp, bottomEnd = 6.dp),
              shadowElevation = 1.dp,
            ) {
              SelectionContainer {
                Text(
                  text = message.content,
                  color = palette.chatBubbleForeground,
                  fontSize = 16.sp,
                  lineHeight = 24.sp,
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                )
              }
            }
          } else {
            SelectionContainer {
              RichMarkdownText(text = message.content, modifier = Modifier.fillMaxWidth())
            }
          }
        }
        if (message.content.isNotBlank() || time != null) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(if (isUser) 4.dp else 8.dp),
            modifier = Modifier.padding(top = if (isUser) 2.dp else 6.dp)
              .then(if (isUser) Modifier else Modifier.fillMaxWidth()),
          ) {
            if (message.content.isNotBlank()) {
              MessageAction(GajaeGlyph.Copy, "Copy") {
                clipboard.setText(AnnotatedString(message.content))
              }
              if (!isUser && onSpeakMessage != null) {
                MessageAction(GajaeGlyph.Volume2, "Speak") { onSpeakMessage(message.content) }
              }
              if (!message.entryId.isNullOrBlank() && onBranchFromMessage != null) {
                MessageAction(GajaeGlyph.GitBranch, "Branch") { onBranchFromMessage(message.entryId) }
              }
            }
            if (time != null) {
              if (!isUser) Spacer(Modifier.weight(1f))
              Text(time, color = palette.mutedForeground.copy(alpha = 0.5f), fontSize = 11.sp)
            }
          }
        }
      }
    }
  }
}

private fun messageTime(raw: String): String? = runCatching {
  val instant = raw.toLongOrNull()?.let { millis ->
    if (millis <= 0) return null
    Instant.ofEpochMilli(millis)
  } ?: Instant.parse(raw)
  DateTimeFormatter.ofLocalizedTime(FormatStyle.MEDIUM).format(instant.atZone(ZoneId.systemDefault()))
}.getOrNull()

@Composable
private fun DisclosureIcon(expanded: Boolean) {
  GajaeIcon(
    if (expanded) GajaeGlyph.ChevronDown else GajaeGlyph.ChevronRight,
    size = 14.dp,
    tint = GajaeTheme.palette.mutedForeground,
    contentDescription = if (expanded) "Collapse" else "Expand",
  )
}

@Composable
private fun MessageAction(glyph: GajaeGlyph, label: String, onClick: () -> Unit) {
  Box(
    modifier = Modifier.size(28.dp).clickable(role = Role.Button, onClick = onClick),
    contentAlignment = Alignment.Center,
  ) {
    GajaeIcon(glyph, size = 14.dp, tint = GajaeTheme.palette.mutedForeground, contentDescription = label)
  }
}

@Composable
internal fun UnifiedDiffText(diff: String) {
  val palette = GajaeTheme.palette
  Column(modifier = Modifier.fillMaxWidth()) {
    diff.lineSequence().take(400).forEach { line ->
      val bg = when {
        line.startsWith("+") && !line.startsWith("+++") -> palette.success.copy(alpha = 0.16f)
        line.startsWith("-") && !line.startsWith("---") -> palette.destructive.copy(alpha = 0.16f)
        line.startsWith("@@") -> palette.primary.copy(alpha = 0.14f)
        else -> Color.Transparent
      }
      val fg = when {
        line.startsWith("+") && !line.startsWith("+++") -> palette.success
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
  Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
      CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.6.dp, color = palette.primary)
      Text(
        text = status?.takeIf { it.isNotBlank() } ?: "Working…",
        color = palette.mutedForeground,
        fontSize = 12.sp,
        fontWeight = FontWeight.Medium,
      )
    }
    if (thinking.isNotBlank()) {
      Text(
        text = thinking,
        color = palette.mutedForeground,
        fontSize = 14.sp,
        lineHeight = 20.sp,
        maxLines = 4,
        overflow = TextOverflow.Ellipsis,
      )
    }
    if (text.isNotBlank()) RichMarkdownText(text = text)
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
