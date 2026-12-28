package com.gajae.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

private val SETTINGS_CATEGORIES = listOf(
  "Appearance",
  "Account & Auth",
  "Git & GitHub",
  "Permissions",
  "Notifications",
  "MCP Servers",
  "Skills",
  "Packages",
  "Memory",
  "Voice",
  "Automation",
  "ACP",
  "Host Control",
  "Phone Control",
  "About & Updates",
)

/**
 * Full 15-tab Settings shell mirroring every tab under src/components/settings/view/tabs/.
 */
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
  onSwitchServer: () -> Unit,
  onSignOut: () -> Unit,
  onOpenWebView: () -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var selectedTab by remember { mutableStateOf(0) }

  Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
    Surface(modifier = Modifier.fillMaxSize(), color = palette.background) {
      Column(
        modifier = Modifier
          .fillMaxSize()
          .statusBarsPadding()
          .navigationBarsPadding(),
      ) {
        androidx.compose.foundation.layout.Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(palette.sidebar)
            .padding(horizontal = 14.dp, vertical = 10.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Column {
            Text("Settings", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
            Text(SETTINGS_CATEGORIES[selectedTab], color = palette.mutedForeground, fontSize = 11.sp)
          }
          TextButton(onClick = onDismiss) {
            Text("Done", color = palette.primary, fontSize = 13.sp)
          }
        }
        GajaePillTabs(SETTINGS_CATEGORIES, selectedTab) { selectedTab = it }
        HorizontalDivider(color = palette.border)

        LazyColumn(
          modifier = Modifier
            .weight(1f)
            .padding(horizontal = 14.dp, vertical = 12.dp),
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          item {
            when (selectedTab) {
              0 -> AppearanceSettingsContent(themeMode, onThemeModeChange, uiPrefs, onUpdateUiPref)
              1 -> AccountAuthSettingsContent(server, userInfo, api, onSwitchServer, onSignOut)
              2 -> if (api != null) GitSettingsContent(api) else GajaeEmptyState("Not connected")
              3 -> if (api != null) PermissionsSettingsContent(api) else GajaeEmptyState("Not connected")
              4 -> if (api != null) NotificationsSettingsContent(api) else GajaeEmptyState("Not connected")
              5 -> if (api != null) McpSettingsContent(api) else GajaeEmptyState("Not connected")
              6 -> if (api != null) SkillsSettingsContent(api) else GajaeEmptyState("Not connected")
              7 -> if (api != null) PackagesSettingsContent(api) else GajaeEmptyState("Not connected")
              8 -> if (api != null) MemorySettingsContent(api) else GajaeEmptyState("Not connected")
              9 -> VoiceSettingsContent(api, uiPrefs, onUpdateUiPref)
              10 -> if (api != null) AutomationSettingsContent(api) else GajaeEmptyState("Not connected")
              11 -> if (api != null) AcpSettingsContent(api) else GajaeEmptyState("Not connected")
              12 -> if (api != null) HostControlSettingsContent(api) else GajaeEmptyState("Not connected")
              13 -> PhoneControlSettingsContent(api)
              14 -> AboutAndUpdatesSettingsContent(api, onOpenWebView)
            }
          }
        }
      }
    }
  }
}
