package com.gajae.mobile

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ChatSurfaceTest {
  @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

  @Test fun lightChat() = exercise(false)

  @Config(qualifiers = "w320dp-h640dp-mdpi")
  @Test fun narrowDarkChat() = exercise(true)

  private fun exercise(dark: Boolean) {
    val page = parseMessagePage("s1", """{"success":true,"data":{"offset":80,"total":100,"hasMore":true,"messages":[
      {"id":"1","role":"user","kind":"text","content":"What changed?"},
      {"id":"2","role":"assistant","kind":"text","content":"History now loads one page at a time."},
      {"id":"3","kind":"text","content":""}]}}""")
    assertEquals(83, page.nextOffset)
    val tab = GajaeSessionTab("s1", "Session history", "p1")
    var sent = ""
    compose.setContent {
      var draft by remember { mutableStateOf("") }
      var density by remember { mutableStateOf(ToolOutputDensity.NORMAL) }
      GajaeComposeTheme(darkTheme = dark) {
        Column(Modifier.fillMaxSize().background(GajaeTheme.palette.background)) {
          ChatHeader(true, density, {}, { density = density.next() }, {}) {
            GajaeSessionTabsBar(listOf(tab), { "Workspace" }, tab.id, emptyMap(), emptySet(), {}, {}, {}, {}, { _, _ -> }, {})
          }
          Column(Modifier.weight(1f).padding(16.dp), verticalArrangement = Arrangement.Bottom) {
            for (message in page.messages) MessageRow(message, "", null, true, onImageClick = {})
          }
          ChatComposer(
            draft = draft, onDraftChange = { draft = it }, activeSessionId = tab.id,
            isRunning = false, queuedMessages = emptyList(), onRemoveQueued = {},
            pendingImages = emptyList(), uploadingImages = false, onPickImages = {}, onRemoveImage = {},
            voiceEnabled = true, voiceRecording = false, onToggleVoice = {}, slashCommands = emptyList(),
            onPickCommand = {}, modelLabel = "GPT-5 · high", onOpenModelPicker = {}, contextPercent = 40.0,
            onSend = { sent = draft; draft = "" }, onAbort = {},
          )
        }
      }
    }
    compose.onNodeWithText("What changed?").assertIsDisplayed()
    compose.onNodeWithText("Session history").assertIsDisplayed()
    compose.onNodeWithContentDescription("Tool output: Balanced").performClick()
    compose.onNodeWithContentDescription("Tool output: Detailed").assertIsDisplayed()
    compose.onNode(hasSetTextAction()).performTextInput("Show me the details")
    compose.onNodeWithContentDescription("Send").assertIsDisplayed().assertIsEnabled()
    val bitmap = compose.runOnIdle {
      val view = compose.activity.window.decorView
      Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
    }
    val file = File("build/reports/chat/${if (dark) "dark" else "light"}.png")
    checkNotNull(file.parentFile).mkdirs()
    file.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    compose.onNodeWithContentDescription("Send").performClick()
    compose.runOnIdle { assertEquals("Show me the details", sent) }
    compose.onNodeWithContentDescription("Send").assertIsNotEnabled()
  }
}
