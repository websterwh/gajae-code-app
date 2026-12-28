package com.gajae.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import kotlin.math.roundToInt

/**
 * Server-synced session tab strip supporting drag-to-reorder, pin/unpin,
 * close, close-others, running indicators, and quick new-session creation.
 */
@Composable
internal fun GajaeSessionTabsBar(
  tabs: List<GajaeSessionTab>,
  activeSessionId: String?,
  runningSessions: Map<String, Boolean>,
  attentionSessions: Set<String>,
  onSelectTab: (GajaeSessionTab) -> Unit,
  onCloseTab: (String) -> Unit,
  onCloseOtherTabs: (String) -> Unit,
  onTogglePin: (String) -> Unit,
  onReorderTabs: (Int, Int) -> Unit,
  onNewTab: () -> Unit,
) {
  if (tabs.isEmpty()) return
  val palette = GajaeTheme.palette
  val density = LocalDensity.current
  val tabStepPx = with(density) { 148.dp.toPx() }
  var draggedIndex by remember { mutableIntStateOf(-1) }
  var dragOffsetX by remember { mutableFloatStateOf(0f) }

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .background(palette.sidebar.copy(alpha = 0.9f)),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    LazyRow(
      modifier = Modifier.weight(1f),
      contentPadding = PaddingValues(horizontal = 8.dp, vertical = 5.dp),
      horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
      itemsIndexed(tabs, key = { _, t -> t.id }) { idx, tab ->
        val isActive = tab.id == activeSessionId
        val isRunning = runningSessions[tab.id] == true
        val needsAttention = tab.id in attentionSessions
        val isDragged = idx == draggedIndex
        var menuOpen by remember { mutableStateOf(false) }

        Box(
          modifier = Modifier
            .zIndex(if (isDragged) 2f else 0f)
            .offset { if (isDragged) IntOffset(dragOffsetX.roundToInt(), 0) else IntOffset.Zero }
            .shadow(if (isDragged) 6.dp else 0.dp, RoundedCornerShape(8.dp))
            .clip(RoundedCornerShape(8.dp))
            .background(if (isActive) palette.card else palette.muted.copy(alpha = 0.6f))
            .border(
              width = 1.dp,
              color = if (isActive) palette.primary else palette.border,
              shape = RoundedCornerShape(8.dp),
            )
            .pointerInput(tabs.size, idx) {
              detectDragGesturesAfterLongPress(
                onDragStart = {
                  draggedIndex = idx
                  dragOffsetX = 0f
                },
                onDragEnd = {
                  val target = (draggedIndex + (dragOffsetX / tabStepPx).roundToInt())
                    .coerceIn(0, (tabs.size - 1).coerceAtLeast(0))
                  if (draggedIndex in tabs.indices && target != draggedIndex) {
                    onReorderTabs(draggedIndex, target)
                  }
                  draggedIndex = -1
                  dragOffsetX = 0f
                },
                onDragCancel = {
                  draggedIndex = -1
                  dragOffsetX = 0f
                },
                onDrag = { change, amount ->
                  change.consume()
                  dragOffsetX += amount.x
                },
              )
            }
            .clickable { onSelectTab(tab) }
            .padding(start = 8.dp, end = 4.dp, top = 5.dp, bottom = 5.dp),
        ) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
          ) {
            when {
              needsAttention -> StatusDot(palette.destructive, 6.dp)
              isRunning -> StatusDot(palette.primary, 6.dp)
              tab.pinned -> Text("•", color = palette.primary, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            }
            Text(
              text = tab.title.ifBlank { "Session" },
              color = if (isActive) palette.foreground else palette.mutedForeground,
              fontSize = 11.sp,
              fontWeight = if (isActive) FontWeight.SemiBold else FontWeight.Normal,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.widthIn(max = 128.dp),
            )
            Text(
              text = "⋮",
              color = palette.mutedForeground,
              fontSize = 12.sp,
              modifier = Modifier
                .clickable { menuOpen = true }
                .padding(horizontal = 3.dp),
            )
            if (!tab.pinned) {
              Text(
                text = "×",
                color = palette.mutedForeground,
                fontSize = 13.sp,
                modifier = Modifier
                  .clickable { onCloseTab(tab.id) }
                  .padding(horizontal = 3.dp),
              )
            }
          }
          DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
            DropdownMenuItem(
              text = { Text(if (tab.pinned) "Unpin tab" else "Pin tab") },
              onClick = { menuOpen = false; onTogglePin(tab.id) },
            )
            DropdownMenuItem(
              text = { Text("Close others") },
              onClick = { menuOpen = false; onCloseOtherTabs(tab.id) },
            )
            DropdownMenuItem(
              text = { Text("Close tab") },
              onClick = { menuOpen = false; onCloseTab(tab.id) },
            )
          }
        }
      }
    }
    Box(
      modifier = Modifier
        .padding(end = 8.dp)
        .size(26.dp)
        .clip(RoundedCornerShape(7.dp))
        .background(palette.muted)
        .clickable(onClick = onNewTab),
      contentAlignment = Alignment.Center,
    ) {
      Text("+", color = palette.foreground, fontSize = 15.sp, fontWeight = FontWeight.Medium)
    }
  }
  HorizontalDivider(color = palette.border)
}
