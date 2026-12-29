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

  @Test fun drawerWithProviderQuotas() {
    val projects = listOf(
      GajaeProject("p1", "gajae-code-app", "/workspace/gajae-code/app", origin = "explicit", sessions = listOf(
        GajaeSessionSummary("s1", "Fix Android UI parity", "p1", "gajae-code-app", "gjc", "2026-12-28T23:00:00Z"),
      )),
    )
    val quotas = listOf(
      GajaeProviderQuota("anthropic", "Claude", 25.0, null, "75% left", "ok"),
      GajaeProviderQuota("openai-codex", "Codex", 0.0, null, "Sign in again", "reauth"),
      GajaeProviderQuota("cursor", "Cursor", 60.0, null, "40% left", "ok"),
      GajaeProviderQuota("opencode", "OpenCode", 95.0, null, "5% left", "ok"),
      GajaeProviderQuota("gjc", "Gajae", 10.0, null, "90% left", "ok"),
    )
    compose.setContent {
      GajaeComposeTheme(darkTheme = false) {
        GajaeSessionDrawer(
          serverOrigin = "https://example.local",
          projects = projects,
          archivedProjects = emptyList(),
          archivedSessions = emptyList(),
          quotas = quotas,
          schedules = emptyList(),
          loadingProjects = false,
          activeSessionId = "s1",
          runningSessions = emptyMap(),
          attentionSessions = emptySet(),
          defaultUseWorktree = false,
          userLabel = "user",
          onSelectSession = {},
          onCreateSession = { _, _ -> },
          onQuickChat = {},
          onNewProject = {},
          onScratchWorkspace = {},
          onLoadMoreSessions = {},
          onProjectAction = { _, _ -> },
          onSessionAction = { _, _ -> },
          onArchiveIdle = {},
          onRefresh = {},
          onOpenGit = {},
          onOpenJobs = {},
          onOpenStats = {},
          onOpenAcp = {},
          onOpenSchedules = {},
          onOpenCommandPalette = {},
          onOpenSettings = {},
        )
      }
    }
    compose.onNodeWithContentDescription("Claude: 75% left").assertIsDisplayed()
    compose.onNodeWithContentDescription("Codex").assertIsDisplayed()
    compose.onNodeWithContentDescription("Cursor: 40% left").assertIsDisplayed()
    compose.onNodeWithContentDescription("OpenCode: 5% left").assertIsDisplayed()
    val bitmap = compose.runOnIdle {
      val view = compose.activity.window.decorView
      Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
    }
    val file = File("build/reports/chat/drawer.png")
    checkNotNull(file.parentFile).mkdirs()
    file.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
  }
}
