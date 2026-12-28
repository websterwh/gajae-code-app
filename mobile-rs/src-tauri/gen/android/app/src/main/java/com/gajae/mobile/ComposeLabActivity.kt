package com.gajae.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import kotlin.math.roundToInt

/**
 * Isolated Jetpack Compose test screen reachable from the app icon shortcut.
 * Lets the user try native IME typing, per-message text selection, drag-to-reorder tabs,
 * and pinned chat scrolling with queued messages without replacing the WebView app yet.
 */
class ComposeLabActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    setContent {
      val colors = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()
      MaterialTheme(colorScheme = colors) {
        ComposeLabScreen(onClose = { finish() })
      }
    }
  }
}

private data class LabMessage(
  val id: Int,
  val isUser: Boolean,
  val text: String,
  val code: String? = null,
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ComposeLabScreen(onClose: () -> Unit) {
  val tabs = remember { mutableStateListOf("Main Chat", "Android", "Server", "Queue Test") }
  var selectedTab by remember { mutableStateOf("Main Chat") }
  var draggingIndex by remember { mutableIntStateOf(-1) }
  var dragOffsetX by remember { mutableFloatStateOf(0f) }
  val density = LocalDensity.current
  val swapThresholdPx = with(density) { 88.dp.toPx() }

  val messages = remember {
    mutableStateListOf(
      LabMessage(
        id = 1,
        isUser = false,
        text = "Welcome to the Jetpack Compose test screen. Long-press any tab above to drag and reorder it.",
      ),
      LabMessage(
        id = 2,
        isUser = true,
        text = "Select just this sentence to verify text selection stays inside one user bubble and does not copy the whole session.",
      ),
      LabMessage(
        id = 3,
        isUser = false,
        text = "Code block rendering check:",
        code = "fun greet(name: String): String {\n  return \"Hello, \$name\"\n}",
      ),
      LabMessage(
        id = 4,
        isUser = true,
        text = "Tap the composer below and type with Gboard to check autocorrect, swipe typing, and multiline scroll stability.",
      ),
    )
  }
  val queued = remember { mutableStateListOf<String>() }
  var nextId by remember { mutableIntStateOf(5) }
  var draft by remember { mutableStateOf("") }
  val listState = rememberLazyListState()

  LaunchedEffect(messages.size) {
    if (messages.isNotEmpty()) {
      listState.animateScrollToItem(messages.lastIndex)
    }
  }

  Scaffold(
    topBar = {
      TopAppBar(
        title = { Text("Compose Lab", fontWeight = FontWeight.SemiBold) },
        navigationIcon = {
          TextButton(onClick = onClose) {
            Text("Back")
          }
        },
      )
    },
    bottomBar = {
      Surface(
        tonalElevation = 3.dp,
        modifier = Modifier
          .fillMaxWidth()
          .navigationBarsPadding()
          .imePadding(),
      ) {
        Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
          if (queued.isNotEmpty()) {
            Surface(
              shape = RoundedCornerShape(10.dp),
              color = MaterialTheme.colorScheme.secondaryContainer,
              modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
            ) {
              Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                Text(
                  "Queued (${queued.size})",
                  style = MaterialTheme.typography.labelMedium,
                  color = MaterialTheme.colorScheme.onSecondaryContainer,
                )
                Spacer(Modifier.height(4.dp))
                queued.forEachIndexed { idx, item ->
                  Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                  ) {
                    Text(
                      item,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                      style = MaterialTheme.typography.bodySmall,
                      modifier = Modifier.weight(1f),
                    )
                    TextButton(
                      onClick = {
                        queued.removeAt(idx)
                        messages.add(LabMessage(nextId++, isUser = true, text = item))
                      },
                      contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                    ) {
                      Text("Send", fontSize = 12.sp)
                    }
                  }
                }
              }
            }
          }

          Row(
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
          ) {
            OutlinedTextField(
              value = draft,
              onValueChange = { draft = it },
              placeholder = { Text("Type with Gboard…") },
              maxLines = 5,
              modifier = Modifier.weight(1f),
            )
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
              Button(
                onClick = {
                  val text = draft.trim()
                  if (text.isNotEmpty()) {
                    messages.add(LabMessage(nextId++, isUser = true, text = text))
                    messages.add(
                      LabMessage(
                        nextId++,
                        isUser = false,
                        text = "Echo from native Compose: $text",
                      ),
                    )
                    draft = ""
                  }
                },
                enabled = draft.isNotBlank(),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
              ) {
                Text("Send")
              }
              TextButton(
                onClick = {
                  val text = draft.trim()
                  if (text.isNotEmpty()) {
                    queued.add(text)
                    draft = ""
                  }
                },
                enabled = draft.isNotBlank(),
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
              ) {
                Text("Queue", fontSize = 12.sp)
              }
            }
          }
        }
      }
    },
  ) { innerPadding ->
    Column(
      modifier = Modifier
        .fillMaxSize()
        .padding(innerPadding),
    ) {
      LazyRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
        modifier = Modifier.fillMaxWidth(),
      ) {
        itemsIndexed(tabs, key = { _, label -> label }) { index, label ->
          val isDragging = draggingIndex == index
          val isSelected = selectedTab == label
          val containerColor = when {
            isSelected -> MaterialTheme.colorScheme.primaryContainer
            else -> MaterialTheme.colorScheme.surfaceVariant
          }
          val contentColor = when {
            isSelected -> MaterialTheme.colorScheme.onPrimaryContainer
            else -> MaterialTheme.colorScheme.onSurfaceVariant
          }
          Box(
            modifier = Modifier
              .zIndex(if (isDragging) 1f else 0f)
              .offset { IntOffset(if (isDragging) dragOffsetX.roundToInt() else 0, 0) }
              .then(if (isDragging) Modifier.shadow(6.dp, RoundedCornerShape(10.dp)) else Modifier)
              .background(containerColor, RoundedCornerShape(10.dp))
              .border(
                width = if (isSelected) 1.dp else 0.dp,
                color = if (isSelected) MaterialTheme.colorScheme.primary else containerColor,
                shape = RoundedCornerShape(10.dp),
              )
              .pointerInput(tabs.size, label) {
                detectDragGesturesAfterLongPress(
                  onDragStart = {
                    val current = tabs.indexOf(label)
                    draggingIndex = current
                    dragOffsetX = 0f
                  },
                  onDragCancel = {
                    draggingIndex = -1
                    dragOffsetX = 0f
                  },
                  onDragEnd = {
                    draggingIndex = -1
                    dragOffsetX = 0f
                  },
                  onDrag = { change, dragAmount ->
                    change.consume()
                    val current = draggingIndex
                    if (current !in tabs.indices) return@detectDragGesturesAfterLongPress
                    dragOffsetX += dragAmount.x
                    if (dragOffsetX > swapThresholdPx && current < tabs.lastIndex) {
                      tabs.add(current + 1, tabs.removeAt(current))
                      draggingIndex = current + 1
                      dragOffsetX -= swapThresholdPx
                    } else if (dragOffsetX < -swapThresholdPx && current > 0) {
                      tabs.add(current - 1, tabs.removeAt(current))
                      draggingIndex = current - 1
                      dragOffsetX += swapThresholdPx
                    }
                  },
                )
              }
              .padding(horizontal = 4.dp, vertical = 2.dp),
          ) {
            TextButton(
              onClick = { selectedTab = label },
              contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
            ) {
              Text(label, color = contentColor, fontSize = 13.sp)
            }
          }
        }
      }

      LazyColumn(
        state = listState,
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f),
      ) {
        items(messages, key = { it.id }) { msg ->
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = if (msg.isUser) Arrangement.End else Arrangement.Start,
          ) {
            Surface(
              shape = RoundedCornerShape(14.dp),
              color = if (msg.isUser) {
                MaterialTheme.colorScheme.primaryContainer
              } else {
                MaterialTheme.colorScheme.surfaceVariant
              },
              modifier = Modifier.widthIn(max = 310.dp),
            ) {
              // Each message gets its own SelectionContainer so selection stays scoped to one bubble.
              SelectionContainer {
                Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)) {
                  Text(
                    text = msg.text,
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (msg.isUser) {
                      MaterialTheme.colorScheme.onPrimaryContainer
                    } else {
                      MaterialTheme.colorScheme.onSurfaceVariant
                    },
                  )
                  if (msg.code != null) {
                    Spacer(Modifier.height(8.dp))
                    Surface(
                      shape = RoundedCornerShape(8.dp),
                      color = MaterialTheme.colorScheme.surface,
                      modifier = Modifier.fillMaxWidth(),
                    ) {
                      Text(
                        text = msg.code,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.padding(10.dp),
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
  }
}
