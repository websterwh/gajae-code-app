package com.gajae.mobile

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay

private const val DESKTOP_RELEASES_URL = "https://github.com/websterwh/gajae-code-app/releases?q=Gajae%20Desktop"

/** Order and names of the web SettingsSidebar. Host control is a section of Automation there. */
private enum class SettingsTab(val label: String, val icon: GajaeGlyph) {
  PHONE("Phone", GajaeGlyph.Smartphone),
  APPEARANCE("Appearance", GajaeGlyph.Palette),
  PERMISSIONS("Permissions", GajaeGlyph.ShieldCheck),
  GIT("Git", GajaeGlyph.GitBranch),
  VOICE("Voice", GajaeGlyph.Mic),
  NOTIFICATIONS("Notifications", GajaeGlyph.Bell),
  AUTOMATION("Automation", GajaeGlyph.MonitorCog),
  MEMORY("Memory", GajaeGlyph.Brain),
  MCP("MCP", GajaeGlyph.Blocks),
  SKILLS("Skills", GajaeGlyph.Sparkles),
  PACKAGES("Packages", GajaeGlyph.Package),
  ACP("ACP agents", GajaeGlyph.Blocks),
  AUTHENTICATION("Authentication", GajaeGlyph.KeyRound),
  ABOUT("About", GajaeGlyph.Info),
}

@Composable
internal fun SettingsFullScreenDialog(
  server: SavedServer,
  userInfo: GajaeUserInfo?,
  userAgent: String,
  api: GajaeApiClient?,
  themeMode: ThemeMode,
  onThemeModeChange: (ThemeMode) -> Unit,
  uiPrefs: GajaeUiPreferences,
  onUpdateUiPref: (String, Boolean) -> Unit,
  tabPreferences: SessionTabPreferences,
  onTabPreferencesChange: (SessionTabPreferences) -> Unit,
  toolDensity: ToolOutputDensity,
  onToolDensityChange: (ToolOutputDensity) -> Unit,
  fontSize: InterfaceFontSize,
  onFontSizeChange: (InterfaceFontSize) -> Unit,
  projectSortOrder: ProjectSortOrder,
  onProjectSortOrderChange: (ProjectSortOrder) -> Unit,
  onSwitchServer: () -> Unit,
  onSignOut: () -> Unit,
  onOpenWebView: () -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  val uriHandler = LocalUriHandler.current
  var tab by rememberSaveable { mutableStateOf(SettingsTab.APPEARANCE) }
  var linkError by remember { mutableStateOf<String?>(null) }
  var saves by remember { mutableIntStateOf(0) }
  var showSaved by remember { mutableStateOf(false) }
  LaunchedEffect(saves) {
    if (saves == 0) return@LaunchedEffect
    showSaved = true
    delay(2_000)
    showSaved = false
  }

  Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
    Surface(modifier = Modifier.fillMaxSize(), color = palette.background) {
      Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            "Settings", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 16.sp,
            modifier = Modifier.weight(1f),
          )
          if (showSaved) SettingsNote("Settings saved.", Modifier.padding(end = 8.dp), small = true)
          Box(
            Modifier.size(40.dp).clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button, onClick = onDismiss),
            contentAlignment = Alignment.Center,
          ) { GajaeIcon(GajaeGlyph.X, size = 20.dp, contentDescription = "Close settings") }
        }
        HorizontalDivider(color = palette.border)
        GajaePillTabs(
          tabs = SettingsTab.entries.map { it.label } + "Download desktop app",
          selectedIndex = tab.ordinal,
          icons = SettingsTab.entries.map { it.icon } + GajaeGlyph.Download,
        ) { index ->
          linkError = null
          val next = SettingsTab.entries.getOrNull(index)
          if (next != null) tab = next
          else runCatching { uriHandler.openUri(DESKTOP_RELEASES_URL) }
            .onFailure { linkError = "Could not open the download page: ${settingsFailure(it)}" }
        }
        HorizontalDivider(color = palette.border)

        key(tab) {
          Column(
            modifier = Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(32.dp),
          ) {
            linkError?.let { GajaeErrorBanner(it) { linkError = null } }
            when (tab) {
              SettingsTab.PHONE -> {
                PhoneServerSettingsContent(onSwitchServer)
                PhoneControlSettingsContent(api)
              }
              SettingsTab.APPEARANCE -> AppearanceSettingsContent(
                themeMode, onThemeModeChange, uiPrefs, onUpdateUiPref, tabPreferences, onTabPreferencesChange,
                toolDensity, onToolDensityChange, fontSize, onFontSizeChange, projectSortOrder,
                onProjectSortOrderChange = { onProjectSortOrderChange(it); saves++ },
              )
              SettingsTab.VOICE -> VoiceSettingsContent(api, uiPrefs, onUpdateUiPref)
              SettingsTab.ABOUT -> AboutAndUpdatesSettingsContent(api, onOpenWebView)
              else -> if (api == null) GajaeEmptyState("Not connected") else when (tab) {
                SettingsTab.PERMISSIONS -> PermissionsSettingsContent(api)
                SettingsTab.GIT -> GitSettingsContent(api, uiPrefs, onUpdateUiPref)
                SettingsTab.NOTIFICATIONS -> NotificationsSettingsContent(api, onSaved = { saves++ })
                SettingsTab.AUTOMATION -> {
                  AutomationSettingsContent(api)
                  HostControlSettingsContent(api)
                }
                SettingsTab.MEMORY -> MemorySettingsContent(api)
                SettingsTab.MCP -> McpSettingsContent(api)
                SettingsTab.SKILLS -> SkillsSettingsContent(api)
                SettingsTab.PACKAGES -> PackagesSettingsContent(api)
                SettingsTab.ACP -> AcpSettingsContent(api)
                else -> AuthenticationSettingsContent(api, onSignOut)
              }
            }
          }
        }
      }
    }
  }
}
