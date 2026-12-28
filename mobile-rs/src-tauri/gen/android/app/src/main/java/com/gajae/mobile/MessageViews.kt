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
  onImageClick: (Bitmap) -> Unit,
) {
  val palette = GajaeTheme.palette
  when (message.kind) {
    "thinking" -> {
      var expanded by remember(message.id) { mutableStateOf(false) }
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
      var expanded by remember(message.id) { mutableStateOf(false) }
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
            Text(
              text = "Tool · ${message.toolName ?: "call"}",
              color = palette.foreground,
              fontSize = 12.sp,
              fontWeight = FontWeight.Medium,
            )
            Text(
              text = if (expanded) "Hide" else "Details",
              color = palette.mutedForeground,
              fontSize = 11.sp,
            )
          }
          if (expanded && message.content.isNotBlank()) {
            Spacer(Modifier.height(4.dp))
            SelectionContainer {
              Text(
                text = message.content,
                color = palette.mutedForeground,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
              )
            }
          }
          if (showImagePreviews && message.images.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            MessageImageStrip(
              images = message.images,
              serverOrigin = serverOrigin,
              api = api,
              onImageClick = onImageClick,
            )
          }
        }
      }
    }
    "tool_result" -> {
      var expanded by remember(message.id) { mutableStateOf(false) }
      Surface(
        color = if (message.isError) palette.destructive.copy(alpha = 0.08f) else palette.muted,
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier
          .fillMaxWidth()
          .clickable { expanded = !expanded },
      ) {
        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = if (message.isError) "Tool error" else "Tool result${message.toolName?.let { " · $it" } ?: ""}",
              color = if (message.isError) palette.destructive else palette.mutedForeground,
              fontSize = 11.sp,
              fontWeight = FontWeight.Medium,
            )
            if (message.content.isNotBlank()) {
              Text(
                text = if (expanded) "Hide" else "Show",
                color = palette.mutedForeground,
                fontSize = 11.sp,
              )
            }
          }
          if (expanded && message.content.isNotBlank()) {
            Spacer(Modifier.height(4.dp))
            SelectionContainer {
              Text(
                text = message.content,
                color = if (message.isError) palette.destructive else palette.foreground,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
                lineHeight = 16.sp,
              )
            }
          }
          if (showImagePreviews && message.images.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            MessageImageStrip(
              images = message.images,
              serverOrigin = serverOrigin,
              api = api,
              onImageClick = onImageClick,
            )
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
              MessageImageStrip(
                images = message.images,
                serverOrigin = serverOrigin,
                api = api,
                onImageClick = onImageClick,
              )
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
          }
        } else {
          Surface(
            color = palette.card,
            shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomEnd = 16.dp, bottomStart = 4.dp),
            modifier = Modifier
              .widthIn(max = 340.dp)
              .border(1.dp, palette.border, RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomEnd = 16.dp, bottomStart = 4.dp)),
          ) {
            SelectionContainer {
              RichMarkdownText(
                text = message.content,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
              )
            }
          }
        }
      }
    }
  }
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
    shape = RoundedCornerShape(14.dp),
    modifier = Modifier
      .fillMaxWidth()
      .border(1.dp, palette.primary.copy(alpha = 0.35f), RoundedCornerShape(14.dp)),
  ) {
    Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.8.dp, color = palette.primary)
        Text(
          text = status?.takeIf { it.isNotBlank() } ?: "Working…",
          color = palette.primary,
          fontSize = 11.sp,
          fontWeight = FontWeight.Medium,
        )
      }
      if (thinking.isNotBlank()) {
        Spacer(Modifier.height(6.dp))
        Text(
          text = thinking.takeLast(280),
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
