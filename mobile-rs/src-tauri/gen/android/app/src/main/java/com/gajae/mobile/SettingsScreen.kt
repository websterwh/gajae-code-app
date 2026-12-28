package com.gajae.mobile

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject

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
  val context = LocalContext.current
  val palette = GajaeTheme.palette

  var phoneActive by remember { mutableStateOf(PhoneLink.active) }
  var shizukuState by remember { mutableStateOf(PhoneShell.state(context)) }
  var accessibilityReady by remember { mutableStateOf(PhoneControlService.available()) }
  var adbStatus by remember { mutableStateOf<GajaeAdbTunnelStatus?>(null) }
  var adbBusy by remember { mutableStateOf(false) }
  var phoneError by remember { mutableStateOf<String?>(null) }
  var updateJson by remember { mutableStateOf<JSONObject?>(null) }
  var checkingUpdate by remember { mutableStateOf(false) }
  val notificationsEnabled = remember {
    NotificationManagerCompat.from(context).areNotificationsEnabled()
  }

  LaunchedEffect(Unit) {
    updateJson = AppUpdater.status(context)
    api?.fetchAdbTunnelStatus { res -> res.onSuccess { adbStatus = it } }
  }

  fun refreshPhone() {
    phoneActive = PhoneLink.active
    shizukuState = PhoneShell.state(context)
    accessibilityReady = PhoneControlService.available()
  }

  Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
    Surface(modifier = Modifier.fillMaxSize(), color = palette.background) {
      Column(
        modifier = Modifier
          .fillMaxSize()
          .statusBarsPadding()
          .navigationBarsPadding(),
      ) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(palette.sidebar)
            .padding(horizontal = 14.dp, vertical = 10.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text("Settings", color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
          TextButton(onClick = onDismiss) {
            Text("Done", color = palette.primary, fontSize = 13.sp)
          }
        }
        HorizontalDivider(color = palette.border)

        LazyColumn(
          modifier = Modifier
            .weight(1f)
            .padding(horizontal = 16.dp, vertical = 12.dp),
          verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
          // Appearance
          item {
            SettingsCard(title = "Appearance") {
              Text("Theme", color = palette.mutedForeground, fontSize = 12.sp)
              Spacer(Modifier.height(6.dp))
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                ThemeMode.entries.forEach { mode ->
                  val selected = themeMode == mode
                  Surface(
                    color = if (selected) palette.primary else palette.muted,
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier
                      .weight(1f)
                      .clickable { onThemeModeChange(mode) },
                  ) {
                    Text(
                      text = mode.label,
                      color = if (selected) palette.primaryForeground else palette.foreground,
                      fontSize = 12.sp,
                      fontWeight = FontWeight.Medium,
                      modifier = Modifier.padding(vertical = 9.dp, horizontal = 10.dp),
                    )
                  }
                }
              }
            }
          }

          // Synced UI Preferences
          item {
            SettingsCard(title = "Preferences (Synced)") {
              ToggleSettingRow(
                label = "Default to worktree",
                description = "Start new sessions in a dedicated git worktree",
                checked = uiPrefs.defaultUseWorktree,
                onCheckedChange = { onUpdateUiPref("defaultUseWorktree", it) },
              )
              HorizontalDivider(color = palette.border)
              ToggleSettingRow(
                label = "Show image previews",
                description = "Display attached & tool result images inline",
                checked = uiPrefs.showImagePreviews,
                onCheckedChange = { onUpdateUiPref("showImagePreviews", it) },
              )
              HorizontalDivider(color = palette.border)
              ToggleSettingRow(
                label = "Voice input",
                description = "Show native microphone dictation button",
                checked = uiPrefs.voiceEnabled,
                onCheckedChange = { onUpdateUiPref("voiceEnabled", it) },
              )
              HorizontalDivider(color = palette.border)
              ToggleSettingRow(
                label = "Voice streaming",
                description = "Stream microphone audio continuously",
                checked = uiPrefs.voiceStreaming,
                onCheckedChange = { onUpdateUiPref("voiceStreaming", it) },
              )
            }
          }

          // Phone Control & ADB Tunnel
          item {
            SettingsCard(title = "Phone Control & ADB Tunnel") {
              ToggleSettingRow(
                label = "Allow phone control",
                description = if (phoneActive) "Phone link active" else "Let agents inspect & act on this phone",
                checked = phoneActive,
                onCheckedChange = { enable ->
                  phoneError = null
                  if (enable) {
                    val addrs = buildList {
                      add(PhoneLink.Address(server.origin, server.certificate))
                      server.localOrigin?.let { add(PhoneLink.Address(it, server.localCertificate)) }
                    }
                    val ok = PhoneLink.start(context, addrs, userAgent)
                    if (!ok) phoneError = "Turn on Gajae in Android Accessibility settings first."
                  } else {
                    PhoneLink.stop(context)
                  }
                  refreshPhone()
                },
              )
              Text(
                "Accessibility: ${if (accessibilityReady) "Enabled" else "Disabled"} · Shizuku: $shizukuState",
                color = palette.mutedForeground,
                fontSize = 11.sp,
              )
              phoneError?.let {
                Text(it, color = palette.destructive, fontSize = 11.sp)
              }
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                OutlinedButton(
                  onClick = { context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) },
                  modifier = Modifier.weight(1f),
                ) {
                  Text("Accessibility", fontSize = 11.sp, color = palette.foreground)
                }
                OutlinedButton(
                  onClick = {
                    if (PhoneShell.state(context) == "denied") {
                      PhoneShell.requestPermission(context) { refreshPhone() }
                    } else {
                      PhoneShell.open(context)
                    }
                  },
                  modifier = Modifier.weight(1f),
                ) {
                  Text("Shizuku", fontSize = 11.sp, color = palette.foreground)
                }
              }

              HorizontalDivider(color = palette.border)
              val adb = adbStatus
              Text(
                text = if (adb?.running == true) {
                  "ADB tunnel running on ${adb.host}:${adb.listenPort ?: "?"} → phone:${adb.targetPort} (${adb.activeStreams} streams)"
                } else {
                  "ADB tunnel stopped (phone ${if (adb?.phoneConnected == true) "connected" else "offline"})"
                },
                color = if (adb?.running == true) palette.success else palette.mutedForeground,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
              )
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                Button(
                  onClick = {
                    adbBusy = true
                    api?.startAdbTunnel { res ->
                      adbBusy = false
                      res.onSuccess { adbStatus = it }.onFailure { phoneError = it.message }
                    }
                  },
                  enabled = !adbBusy && api != null,
                  colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
                  modifier = Modifier.weight(1f),
                ) {
                  Text("Start ADB", fontSize = 11.sp)
                }
                OutlinedButton(
                  onClick = {
                    adbBusy = true
                    api?.stopAdbTunnel { res ->
                      adbBusy = false
                      res.onSuccess { adbStatus = it }.onFailure { phoneError = it.message }
                    }
                  },
                  enabled = !adbBusy && adb?.running == true,
                  modifier = Modifier.weight(1f),
                ) {
                  Text("Stop ADB", fontSize = 11.sp, color = palette.foreground)
                }
              }
            }
          }

          // Notifications
          item {
            SettingsCard(title = "Notifications") {
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Column(modifier = Modifier.weight(1f)) {
                  Text(
                    if (notificationsEnabled) "Notifications allowed" else "Notifications blocked",
                    color = palette.foreground,
                    fontSize = 13.sp,
                  )
                  Text(
                    if (PushStore.read(context) != null) "UnifiedPush registered" else "Push endpoint not registered",
                    color = palette.mutedForeground,
                    fontSize = 11.sp,
                  )
                }
                OutlinedButton(
                  onClick = {
                    context.startActivity(
                      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    )
                  },
                ) {
                  Text("Manage", fontSize = 11.sp, color = palette.foreground)
                }
              }
            }
          }

          // App Updates
          item {
            val u = updateJson
            val available = u?.optString("available")?.takeIf { it.isNotBlank() && it != "null" }
            val progress = u?.optDouble("progress", -1.0) ?: -1.0
            val state = u?.optString("state").orEmpty()
            SettingsCard(title = "App Updates") {
              Text("Installed: v${BuildConfig.VERSION_NAME}", color = palette.foreground, fontSize = 13.sp)
              if (progress in 0.0..1.0 && state == "downloading") {
                LinearProgressIndicator(progress = { progress.toFloat() }, modifier = Modifier.fillMaxWidth())
              }
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                OutlinedButton(
                  onClick = {
                    checkingUpdate = true
                    AppUpdater.check(context) { next ->
                      checkingUpdate = false
                      updateJson = next
                    }
                  },
                  enabled = !checkingUpdate,
                  modifier = Modifier.weight(1f),
                ) {
                  Text(if (checkingUpdate) "Checking…" else "Check updates", fontSize = 12.sp, color = palette.foreground)
                }
                if (available != null && available != BuildConfig.VERSION_NAME) {
                  Button(
                    onClick = { AppUpdater.install(context) { updateJson = it } },
                    colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
                    modifier = Modifier.weight(1f),
                  ) {
                    Text("Install v$available", fontSize = 12.sp)
                  }
                }
              }
            }
          }

          // Server & Account
          item {
            SettingsCard(title = "Server & Account") {
              Text(server.origin, color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 12.sp)
              server.localOrigin?.let {
                Text("Local: $it", color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 11.sp)
              }
              userInfo?.let { u ->
                Text(
                  "Signed in as ${u.name ?: u.email ?: u.id}",
                  color = palette.mutedForeground,
                  fontSize = 12.sp,
                )
              }
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                OutlinedButton(onClick = onSwitchServer, modifier = Modifier.weight(1f)) {
                  Text("Switch server", fontSize = 12.sp, color = palette.foreground)
                }
                OutlinedButton(onClick = onSignOut, modifier = Modifier.weight(1f)) {
                  Text("Sign out", fontSize = 12.sp, color = palette.destructive)
                }
              }
              TextButton(onClick = onOpenWebView, modifier = Modifier.fillMaxWidth()) {
                Text("Open legacy WebView", color = palette.mutedForeground, fontSize = 12.sp)
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun SettingsCard(
  title: String,
  content: @Composable () -> Unit,
) {
  val palette = GajaeTheme.palette
  Surface(
    color = palette.card,
    shape = RoundedCornerShape(12.dp),
    modifier = Modifier
      .fillMaxWidth()
      .border(1.dp, palette.border, RoundedCornerShape(12.dp)),
  ) {
    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
      Text(title, color = palette.primary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
      content()
    }
  }
}

@Composable
private fun ToggleSettingRow(
  label: String,
  description: String,
  checked: Boolean,
  onCheckedChange: (Boolean) -> Unit,
) {
  val palette = GajaeTheme.palette
  Row(
    modifier = Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.SpaceBetween,
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
      Text(label, color = palette.foreground, fontSize = 13.sp, fontWeight = FontWeight.Medium)
      Text(description, color = palette.mutedForeground, fontSize = 11.sp)
    }
    Switch(
      checked = checked,
      onCheckedChange = onCheckedChange,
      colors = SwitchDefaults.colors(
        checkedThumbColor = palette.primaryForeground,
        checkedTrackColor = palette.primary,
      ),
    )
  }
}
