package com.gajae.mobile

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject

internal fun settingsFailure(error: Throwable): String =
  error.message?.takeIf { it.isNotBlank() } ?: error::class.simpleName ?: "Unknown error"

@Composable
internal fun AppearanceSettingsContent(
  themeMode: ThemeMode,
  onThemeModeChange: (ThemeMode) -> Unit,
  uiPrefs: GajaeUiPreferences,
  onUpdateUiPref: (String, Boolean) -> Unit,
  tabPreferences: SessionTabPreferences = SessionTabPreferences(),
  onTabPreferencesChange: (SessionTabPreferences) -> Unit = {},
  toolDensity: ToolOutputDensity = ToolOutputDensity.NORMAL,
  onToolDensityChange: (ToolOutputDensity) -> Unit = {},
  fontSize: InterfaceFontSize = InterfaceFontSize.MEDIUM,
  onFontSizeChange: (InterfaceFontSize) -> Unit = {},
  projectSortOrder: ProjectSortOrder = ProjectSortOrder.DATE,
  onProjectSortOrderChange: (ProjectSortOrder) -> Unit = {},
) {
  val palette = GajaeTheme.palette
  Column(verticalArrangement = Arrangement.spacedBy(28.dp)) {
    GajaeSectionCard(title = "Appearance", divided = true) {
      SettingsStackedRow(
        title = "Theme",
        subtitle = "Choose light, dark, or match your device",
        modifier = Modifier.padding(16.dp),
      ) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
          ThemeMode.entries.forEach { mode ->
            GajaeFilterChip(
              label = mode.name.lowercase().replaceFirstChar { it.uppercase() },
              selected = themeMode == mode,
            ) { onThemeModeChange(mode) }
          }
        }
      }
      HorizontalDivider(color = palette.border)
      SettingsStackedRow(
        title = "Interface font size",
        subtitle = "Adjust text size across chat and settings",
        modifier = Modifier.padding(16.dp),
      ) {
        SettingsSegmented(
          options = InterfaceFontSize.entries.map { it to it.label },
          selected = fontSize,
          onSelect = onFontSizeChange,
        )
      }
      HorizontalDivider(color = palette.border)
      SettingsRow(
        title = "Show image previews",
        subtitle = "Render inline thumbnails in chat messages",
        modifier = Modifier.padding(16.dp),
      ) {
        GajaeToggle(uiPrefs.showImagePreviews, "Show image previews") { onUpdateUiPref("showImagePreviews", it) }
      }
    }
    GajaeSectionCard(title = "Session tabs", divided = true) {
      SettingsRow(
        title = "Enable session tabs",
        subtitle = "Open sessions in the top bar. Closing a tab never stops its agent.",
        modifier = Modifier.padding(16.dp),
      ) {
        GajaeToggle(tabPreferences.enabled, "Enable session tabs") { onTabPreferencesChange(tabPreferences.copy(enabled = it)) }
      }
      if (tabPreferences.enabled) {
        HorizontalDivider(color = palette.border)
        SettingsRow(
          title = "Sync tabs across devices",
          subtitle = "Keep the same open tabs across browsers and the mobile app",
          modifier = Modifier.padding(16.dp),
        ) {
          GajaeToggle(tabPreferences.sync, "Sync tabs across devices") { onTabPreferencesChange(tabPreferences.copy(sync = it)) }
        }
      }
    }
    GajaeSectionCard(title = "Tool display", divided = true) {
      SettingsStackedRow(
        title = "Tool output density",
        subtitle = "Control how much detail tool cards show inline",
        modifier = Modifier.padding(16.dp),
      ) {
        SettingsSegmented(
          options = ToolOutputDensity.entries.map {
            it to when (it) {
              ToolOutputDensity.COMPACT -> "Compact"
              ToolOutputDensity.NORMAL -> "Balanced"
              ToolOutputDensity.VERBOSE -> "Detailed"
            }
          },
          selected = toolDensity,
          onSelect = onToolDensityChange,
        )
      }
    }
    GajaeSectionCard(title = "Sidebar", divided = true) {
      SettingsStackedRow(
        title = "Project sort order",
        subtitle = "Order workspaces in the sidebar",
        modifier = Modifier.padding(16.dp),
      ) {
        SettingsSegmented(
          options = ProjectSortOrder.entries.map { it to it.label },
          selected = projectSortOrder,
          onSelect = onProjectSortOrderChange,
        )
      }
    }
    GajaeSectionCard(title = "Synced UI preferences", divided = true) {
      SettingsRow(
        title = "Default to git worktree",
        subtitle = "Start new project sessions in isolated worktrees",
        modifier = Modifier.padding(16.dp),
      ) {
        GajaeToggle(uiPrefs.defaultUseWorktree, "Default to git worktree") { onUpdateUiPref("defaultUseWorktree", it) }
      }
      HorizontalDivider(color = palette.border)
      SettingsRow(
        title = "Voice input",
        subtitle = "Show microphone button in composer",
        modifier = Modifier.padding(16.dp),
      ) {
        GajaeToggle(uiPrefs.voiceEnabled, "Voice input") { onUpdateUiPref("voiceEnabled", it) }
      }
      HorizontalDivider(color = palette.border)
      SettingsRow(
        title = "Voice streaming",
        subtitle = "Stream transcription while speaking",
        modifier = Modifier.padding(16.dp),
      ) {
        GajaeToggle(uiPrefs.voiceStreaming, "Voice streaming") { onUpdateUiPref("voiceStreaming", it) }
      }
    }
  }
}

@Composable
internal fun AuthenticationSettingsContent(
  api: GajaeApiClient,
  onSignOut: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var apiKeys by remember { mutableStateOf<List<GajaeApiKeyItem>>(emptyList()) }
  var creds by remember { mutableStateOf<List<GajaeCredentialItem>>(emptyList()) }
  var newKeyName by remember { mutableStateOf("") }
  var createdKey by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    api.fetchApiKeys { res -> res.onSuccess { apiKeys = it }.onFailure { error = it.message } }
    api.fetchCredentials { res -> res.onSuccess { creds = it }.onFailure { error = it.message } }
  }
  fun applied(res: Result<Unit>) {
    res.onSuccess { refresh() }.onFailure { error = it.message }
  }
  LaunchedEffect(Unit) { refresh() }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Session") {
      Text(api.server.origin, color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 11.sp)
      Button(
        onClick = onSignOut,
        colors = ButtonDefaults.buttonColors(containerColor = palette.destructive),
      ) { Text("Sign out") }
    }
    GajaeSectionCard(title = "API Keys (${apiKeys.size})") {
      createdKey?.let { key ->
        GajaeNoticeBanner("Copy this key now (shown once):")
        SelectionContainer { Text(key, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 11.sp) }
      }
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
          value = newKeyName,
          onValueChange = { newKeyName = it },
          label = { Text("New key name") },
          singleLine = true,
          modifier = Modifier.weight(1f),
        )
        Button(onClick = {
          if (newKeyName.isBlank()) return@Button
          api.createApiKey(newKeyName) { res ->
            res.onSuccess { createdKey = it; newKeyName = ""; refresh() }.onFailure { error = it.message }
          }
        }) { Text("Create") }
      }
      apiKeys.forEach { k ->
        Row(
          modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Column(modifier = Modifier.weight(1f)) {
            Text(k.name, color = palette.foreground, fontSize = 12.sp)
            if (k.prefix.isNotBlank()) Text(k.prefix, color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
          }
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
              if (k.enabled) "Disable" else "Enable",
              color = palette.primary,
              fontSize = 11.sp,
              modifier = Modifier.clickable { api.toggleApiKey(k.id, !k.enabled, ::applied) },
            )
            Text(
              "Delete",
              color = palette.destructive,
              fontSize = 11.sp,
              modifier = Modifier.clickable { api.deleteApiKey(k.id, ::applied) },
            )
          }
        }
        HorizontalDivider(color = palette.border.copy(alpha = 0.35f))
      }
    }
    GajaeSectionCard(title = "Credentials (${creds.size})") {
      if (creds.isEmpty()) Text("No stored credentials.", color = palette.mutedForeground, fontSize = 12.sp)
      creds.forEach { c ->
        Row(
          modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
        ) {
          Text("${c.name} (${c.type})", color = palette.foreground, fontSize = 12.sp, modifier = Modifier.weight(1f))
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
              if (c.enabled) "Disable" else "Enable",
              color = palette.primary,
              fontSize = 11.sp,
              modifier = Modifier.clickable { api.toggleCredential(c.id, !c.enabled, ::applied) },
            )
            Text(
              "Delete",
              color = palette.destructive,
              fontSize = 11.sp,
              modifier = Modifier.clickable { api.deleteCredential(c.id, ::applied) },
            )
          }
        }
      }
    }
  }
}

@Composable
internal fun AccountAuthSettingsContent(
  server: SavedServer,
  userInfo: GajaeUserInfo?,
  api: GajaeApiClient?,
  onSwitchServer: () -> Unit,
  onSignOut: () -> Unit,
) {
  val palette = GajaeTheme.palette
  var apiKeys by remember { mutableStateOf<List<GajaeApiKeyItem>>(emptyList()) }
  var creds by remember { mutableStateOf<List<GajaeCredentialItem>>(emptyList()) }
  var newKeyName by remember { mutableStateOf("") }
  var createdKey by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    api?.fetchApiKeys { res -> res.onSuccess { apiKeys = it }.onFailure { error = it.message } }
    api?.fetchCredentials { res -> res.onSuccess { creds = it }.onFailure { error = it.message } }
  }
  fun applied(res: Result<Unit>) {
    res.onSuccess { refresh() }.onFailure { error = it.message }
  }
  LaunchedEffect(Unit) { refresh() }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Account & Server") {
      Text(userInfo?.name ?: userInfo?.email ?: "Signed in", color = palette.foreground, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
      userInfo?.email?.let { Text(it, color = palette.mutedForeground, fontSize = 12.sp) }
      Text(server.origin, color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 11.sp)
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(onClick = onSwitchServer, modifier = Modifier.weight(1f)) { Text("Switch server") }
        Button(
          onClick = onSignOut,
          colors = ButtonDefaults.buttonColors(containerColor = palette.destructive),
          modifier = Modifier.weight(1f),
        ) { Text("Sign out") }
      }
    }

    if (api != null) {
      GajaeSectionCard(title = "API Keys (${apiKeys.size})") {
        createdKey?.let { key ->
          GajaeNoticeBanner("Copy this key now (shown once):")
          SelectionContainer { Text(key, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 11.sp) }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
          OutlinedTextField(
            value = newKeyName,
            onValueChange = { newKeyName = it },
            label = { Text("New key name") },
            singleLine = true,
            modifier = Modifier.weight(1f),
          )
          Button(onClick = {
            if (newKeyName.isBlank()) return@Button
            api.createApiKey(newKeyName) { res ->
              res.onSuccess { createdKey = it; newKeyName = ""; refresh() }.onFailure { error = it.message }
            }
          }) { Text("Create") }
        }
        apiKeys.forEach { k ->
          Row(
            modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Column(modifier = Modifier.weight(1f)) {
              Text(k.name, color = palette.foreground, fontSize = 12.sp)
              if (k.prefix.isNotBlank()) Text(k.prefix, color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              Text(
                if (k.enabled) "Disable" else "Enable",
                color = palette.primary,
                fontSize = 11.sp,
                modifier = Modifier.clickable { api.toggleApiKey(k.id, !k.enabled, ::applied) },
              )
              Text(
                "Delete",
                color = palette.destructive,
                fontSize = 11.sp,
                modifier = Modifier.clickable { api.deleteApiKey(k.id, ::applied) },
              )
            }
          }
          HorizontalDivider(color = palette.border.copy(alpha = 0.35f))
        }
      }

      GajaeSectionCard(title = "Credentials (${creds.size})") {
        if (creds.isEmpty()) Text("No stored credentials.", color = palette.mutedForeground, fontSize = 12.sp)
        creds.forEach { c ->
          Row(
            modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
          ) {
            Text("${c.name} (${c.type})", color = palette.foreground, fontSize = 12.sp, modifier = Modifier.weight(1f))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              Text(
                if (c.enabled) "Disable" else "Enable",
                color = palette.primary,
                fontSize = 11.sp,
                modifier = Modifier.clickable { api.toggleCredential(c.id, !c.enabled, ::applied) },
              )
              Text(
                "Delete",
                color = palette.destructive,
                fontSize = 11.sp,
                modifier = Modifier.clickable { api.deleteCredential(c.id, ::applied) },
              )
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun GitSettingsContent(
  api: GajaeApiClient,
  uiPrefs: GajaeUiPreferences = GajaeUiPreferences(),
  onUpdateUiPref: (String, Boolean) -> Unit = { _, _ -> },
) {
  val palette = GajaeTheme.palette
  var gitName by remember { mutableStateOf("") }
  var gitEmail by remember { mutableStateOf("") }
  var ghToken by remember { mutableStateOf("") }
  var ghConnected by remember { mutableStateOf<Boolean?>(null) }
  var notice by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  LaunchedEffect(Unit) {
    api.fetchGitConfig { res -> res.onSuccess { (n, e) -> gitName = n; gitEmail = e }.onFailure { error = it.message } }
    api.fetchGitHubTokenStatus { res -> res.onSuccess { ghConnected = it }.onFailure { error = it.message } }
  }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    notice?.let { GajaeNoticeBanner(it) }
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Git Identity") {
      OutlinedTextField(value = gitName, onValueChange = { gitName = it }, label = { Text("user.name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
      OutlinedTextField(value = gitEmail, onValueChange = { gitEmail = it }, label = { Text("user.email") }, singleLine = true, modifier = Modifier.fillMaxWidth())
      Button(onClick = {
        api.saveGitConfig(gitName, gitEmail) { res ->
          res.onSuccess { notice = "Git identity saved." }.onFailure { error = it.message }
        }
      }) { Text("Save git identity") }
    }
    GajaeSectionCard(title = "GitHub Token") {
      ghConnected?.let { connected ->
        Text(
          if (connected) "Token configured" else "No token configured",
          color = palette.mutedForeground,
          fontSize = 12.sp,
        )
      }
      OutlinedTextField(value = ghToken, onValueChange = { ghToken = it }, label = { Text("Personal access token") }, singleLine = true, modifier = Modifier.fillMaxWidth())
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(onClick = {
          if (ghToken.isBlank()) return@Button
          api.saveGitHubToken(ghToken) { res ->
            res.onSuccess {
              ghToken = ""
              notice = "GitHub token saved."
              ghConnected = true
            }.onFailure { error = it.message }
          }
        }) { Text("Save token") }
        OutlinedButton(onClick = {
          api.deleteGitHubToken { res ->
            res.onSuccess {
              notice = "GitHub token removed."
              ghConnected = false
            }.onFailure { error = it.message }
          }
        }) { Text("Remove") }
      }
    }
  }
}

@Composable
internal fun PermissionsSettingsContent(api: GajaeApiClient) {
  val palette = GajaeTheme.palette
  var rules by remember { mutableStateOf<List<GajaePermissionRule>>(emptyList()) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    api.fetchAllProjectPermissions { res -> res.onSuccess { rules = it }.onFailure { error = it.message } }
  }
  fun applied(res: Result<Unit>) {
    res.onSuccess { refresh() }.onFailure { error = it.message }
  }
  LaunchedEffect(Unit) { refresh() }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    error?.let { GajaeErrorBanner(it) { error = null } }
    if (rules.isEmpty()) GajaeEmptyState("No per-project overrides", "Projects default to bypass mode.")
    rules.forEach { r ->
      GajaeSectionCard(title = r.projectName) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          listOf("bypass", "auto_edits", "ask").forEach { mode ->
            GajaeFilterChip(mode, selected = r.mode == mode) {
              api.updateProjectPermissionMode(r.projectId, mode, ::applied)
            }
          }
        }
        if (r.alwaysAllow.isNotEmpty()) {
          Text("Always allow: ${r.alwaysAllow.joinToString(", ")}", color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
        }
        OutlinedButton(onClick = { api.resetProjectPermissions(r.projectId, ::applied) }) { Text("Reset") }
      }
    }
  }
}

@Composable
internal fun NotificationsSettingsContent(
  api: GajaeApiClient,
  onSaved: () -> Unit = {},
) {
  val context = LocalContext.current
  val palette = GajaeTheme.palette
  val androidEnabled = remember { NotificationManagerCompat.from(context).areNotificationsEnabled() }
  var webPush by remember { mutableStateOf<List<GajaeNotificationEndpoint>>(emptyList()) }
  var desktop by remember { mutableStateOf<List<GajaeNotificationEndpoint>>(emptyList()) }
  val endpoints = webPush + desktop
  var gjcNotifs by remember { mutableStateOf<JSONObject?>(null) }
  var notice by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    api.fetchNotificationEndpoints("webPush") { res -> res.onSuccess { webPush = it }.onFailure { error = it.message } }
    api.fetchNotificationEndpoints("desktop") { res -> res.onSuccess { desktop = it }.onFailure { error = it.message } }
    api.fetchGjcNotifications { res -> res.onSuccess { gjcNotifs = it }.onFailure { error = it.message } }
  }
  LaunchedEffect(Unit) { refresh() }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    notice?.let { GajaeNoticeBanner(it) }
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Android Notifications") {
      Text(if (androidEnabled) "Allowed" else "Blocked in system settings", color = palette.foreground, fontSize = 13.sp)
      OutlinedButton(onClick = {
        context.startActivity(
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        )
      }) { Text("Open Android notification settings") }
    }
    GajaeSectionCard(title = "Registered Endpoints (${endpoints.size})") {
      if (endpoints.isEmpty()) Text("No push endpoints registered.", color = palette.mutedForeground, fontSize = 12.sp)
      endpoints.forEach { ep ->
        Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween) {
          Column(modifier = Modifier.weight(1f)) {
            Text("${ep.label} (${ep.channel})", color = palette.foreground, fontSize = 12.sp)
            if (ep.detail.isNotBlank()) Text(ep.detail, color = palette.mutedForeground, fontSize = 10.sp)
          }
          Text("Remove", color = palette.destructive, fontSize = 11.sp, modifier = Modifier.clickable {
            api.deleteNotificationEndpoint(ep.channel, ep.id) { res -> res.onSuccess { refresh(); onSaved() }.onFailure { error = it.message } }
          })
        }
      }
    }
    GajaeSectionCard(title = "GJC & Telegram Notifications") {
      gjcNotifs?.let { n ->
        SelectionContainer { Text(n.toString(2).take(1200), color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) }
      }
      Spacer(Modifier.height(4.dp))
      OutlinedButton(onClick = {
        api.testTelegramNotification { res ->
          res.onSuccess { notice = "Test notification sent."; onSaved() }.onFailure { error = it.message }
        }
      }) { Text("Test Telegram notification") }
    }
  }
}
