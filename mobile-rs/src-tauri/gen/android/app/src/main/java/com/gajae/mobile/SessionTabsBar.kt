package com.gajae.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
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
  projectLabel: (String) -> String,
  activeSessionId: String?,
  runningSessions: Map<String, Boolean>,
  attentionSessions: Set<String>,
  onSelectTab: (GajaeSessionTab) -> Unit,
  onCloseTab: (String) -> Unit,
  onCloseOtherTabs: (String) -> Unit,
  onTogglePin: (String) -> Unit,
  onReorderTabs: (Int, Int) -> Unit,
  onNewTab: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = GajaeTheme.palette
  val listState = rememberLazyListState()
  val activeIndex = tabs.indexOfFirst { it.id == activeSessionId }
  LaunchedEffect(activeIndex, activeSessionId) {
    if (activeIndex < 0) return@LaunchedEffect
    val layout = listState.layoutInfo
    val active = layout.visibleItemsInfo.firstOrNull { it.index == activeIndex }
    if (active == null || active.offset < 0 || active.offset + active.size > layout.viewportEndOffset) {
      listState.scrollToItem(activeIndex)
    }
  }
  var draggedIndex by remember { mutableIntStateOf(-1) }
  var dragOffsetX by remember { mutableFloatStateOf(0f) }

  Row(
    modifier = modifier
      .fillMaxWidth()
      .background(palette.background),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    BoxWithConstraints(Modifier.weight(1f)) {
    val tabMaxWidth = (maxWidth - 16.dp).coerceIn(1.dp, 192.dp)
    LazyRow(
      state = listState,
      modifier = Modifier.fillMaxWidth(),
      contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
      horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      itemsIndexed(tabs, key = { _, t -> t.id }) { idx, tab ->
        val isActive = tab.id == activeSessionId
        val isRunning = runningSessions[tab.id] == true
        val needsAttention = tab.id in attentionSessions
        val isDragged = idx == draggedIndex
        val tint = if (isActive) palette.foreground else palette.mutedForeground
        val shape = RoundedCornerShape(6.dp)
        var menuOpen by remember { mutableStateOf(false) }

        Box(
          modifier = Modifier
            .zIndex(if (isDragged) 2f else 0f)
            .offset { if (isDragged) IntOffset(dragOffsetX.roundToInt(), 0) else IntOffset.Zero }
            .widthIn(max = tabMaxWidth)
            .shadow(if (isDragged) 6.dp else 0.dp, shape)
            .clip(shape)
            .background(if (isActive || isDragged) palette.muted else Color.Transparent)
            .border(1.dp, if (isActive) palette.border else Color.Transparent, shape)
            .pointerInput(tabs.size, idx) {
              detectDragGesturesAfterLongPress(
                onDragStart = {
                  draggedIndex = idx
                  dragOffsetX = 0f
                },
                onDragEnd = {
                  val visible = listState.layoutInfo.visibleItemsInfo.filter { it.index in tabs.indices }
                  val source = visible.firstOrNull { it.index == draggedIndex }
                  val target = if (source == null) draggedIndex else {
                    val center = source.offset + source.size / 2f + dragOffsetX
                    visible.minByOrNull { kotlin.math.abs(it.offset + it.size / 2f - center) }?.index ?: draggedIndex
                  }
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
            .selectable(selected = isActive, role = Role.Tab) { onSelectTab(tab) }
            .padding(start = 6.dp, end = 4.dp),
        ) {
          Row(
            modifier = Modifier.heightIn(min = 40.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            when {
              needsAttention -> StatusDot(palette.destructive, 8.dp)
              isRunning -> CircularProgressIndicator(Modifier.size(12.dp), color = palette.primary, strokeWidth = 1.5.dp)
            }
            if (tab.id.startsWith("acp:")) {
              GajaeIcon(GajaeGlyph.Bot, size = 12.dp, tint = tint, contentDescription = "ACP agent")
            }
            if (tab.pinned) {
              GajaeIcon(GajaeGlyph.Pin, size = 12.dp, tint = tint, contentDescription = "Pinned")
            }
            Column(Modifier.weight(1f, fill = false)) {
              Text(
                text = tab.title.ifBlank { "Session" },
                color = tint,
                fontSize = 12.sp,
                lineHeight = 16.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              if (tab.project.isNotBlank()) {
                Text(
                  text = projectLabel(tab.project),
                  color = palette.mutedForeground,
                  fontSize = 10.sp,
                  lineHeight = 12.sp,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
            TabAction(GajaeGlyph.MoreVertical, "Tab menu", tint) { menuOpen = true }
            if (!tab.pinned) {
              TabAction(GajaeGlyph.X, "Close tab", tint) { onCloseTab(tab.id) }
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
      if (activeSessionId == null) {
        item {
          Text(
            "New session", color = palette.foreground, fontSize = 12.sp,
            modifier = Modifier.background(palette.muted, RoundedCornerShape(6.dp)).padding(8.dp),
          )
        }
      }
    }
    }
    Box(
      modifier = Modifier
        .padding(end = 8.dp)
        .size(32.dp)
        .clip(RoundedCornerShape(4.dp))
        .clickable(role = Role.Button, onClick = onNewTab),
      contentAlignment = Alignment.Center,
    ) {
      GajaeIcon(GajaeGlyph.Plus, size = 16.dp, tint = palette.mutedForeground, contentDescription = "New session")
    }
  }
}

@Composable
private fun TabAction(glyph: GajaeGlyph, label: String, tint: Color, onClick: () -> Unit) {
  Box(
    Modifier.size(24.dp).clip(RoundedCornerShape(4.dp)).clickable(role = Role.Button, onClick = onClick),
    contentAlignment = Alignment.Center,
  ) {
    GajaeIcon(glyph, size = 12.dp, tint = tint, contentDescription = label)
  }
}
