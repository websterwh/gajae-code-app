package com.gajae.mobile

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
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
import org.json.JSONObject

@Composable
internal fun VoiceSettingsContent(
  api: GajaeApiClient?,
  uiPrefs: GajaeUiPreferences,
  onUpdateUiPref: (String, Boolean) -> Unit,
) {
  val palette = GajaeTheme.palette
  var serverVoiceReady by remember { mutableStateOf<Boolean?>(null) }

  LaunchedEffect(Unit) {
    api?.fetchVoiceHealth { res -> res.onSuccess { serverVoiceReady = it } }
  }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    GajaeSectionCard(title = "Voice Dictation & TTS") {
      SettingsSwitchRow("Enable voice input", "Shows microphone button in composer", uiPrefs.voiceEnabled) {
        onUpdateUiPref("voiceEnabled", it)
      }
      HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
      SettingsSwitchRow("Streaming transcription", "Stream partial text while speaking", uiPrefs.voiceStreaming) {
        onUpdateUiPref("voiceStreaming", it)
      }
      HorizontalDivider(color = palette.border.copy(alpha = 0.4f))
      Text(
        "Server voice backend: ${when (serverVoiceReady) { true -> "Configured"; false -> "Not configured (using Android speech)"; null -> "Checking…" }}",
        color = palette.mutedForeground,
        fontSize = 12.sp,
      )
    }
  }
}

@Composable
internal fun AutomationSettingsContent(api: GajaeApiClient) {
  val palette = GajaeTheme.palette
  var backend by remember { mutableStateOf("builtin") }
  var egoStatus by remember { mutableStateOf<JSONObject?>(null) }
  var computers by remember { mutableStateOf<List<GajaeRemoteComputer>>(emptyList()) }
  var pairing by remember { mutableStateOf<JSONObject?>(null) }
  var notice by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    api.fetchBrowserBackend { res -> res.onSuccess { backend = it } }
    api.fetchEgoReadiness { res -> res.onSuccess { egoStatus = it } }
    api.fetchRemoteComputers { res -> res.onSuccess { computers = it } }
  }
  LaunchedEffect(Unit) { refresh() }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    notice?.let { GajaeNoticeBanner(it) }
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Browser Backend") {
      Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        listOf("builtin", "aside", "ego").forEach { be ->
          GajaeFilterChip(be, selected = backend == be) {
            api.setBrowserBackend(be) { res ->
              res.onSuccess { backend = be; notice = "Set browser backend to $be." }.onFailure { error = it.message }
            }
          }
        }
      }
      egoStatus?.let { e ->
        SelectionContainer { Text(e.toString(2).take(800), color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) }
      }
      OutlinedButton(onClick = {
        api.testEgoReadiness { res ->
          res.onSuccess { egoStatus = it; notice = "Ego test completed." }.onFailure { error = it.message }
        }
      }) { Text("Test Ego connection") }
    }
    GajaeSectionCard(title = "Paired Computers (${computers.size})") {
      if (computers.isEmpty()) Text("No remote computers paired.", color = palette.mutedForeground, fontSize = 12.sp)
      computers.forEach { c ->
        Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
          Column(modifier = Modifier.weight(1f)) {
            Text(c.name, color = palette.foreground, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            Text("${c.platform} · ${if (c.online) "online" else "offline"}", color = palette.mutedForeground, fontSize = 10.sp)
          }
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(if (c.selected) "Selected" else "Select", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
              api.selectRemoteComputer(c.deviceId) { refresh() }
            })
            Text("Delete", color = palette.destructive, fontSize = 11.sp, modifier = Modifier.clickable {
              api.deleteRemoteComputer(c.deviceId) { refresh() }
            })
          }
        }
      }
      pairing?.let { p ->
        SelectionContainer { Text(p.toString(2).take(600), color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) }
      }
      OutlinedButton(onClick = {
        api.createRemotePairing { res ->
          res.onSuccess { pairing = it }.onFailure { error = it.message }
        }
      }) { Text("Create pairing code") }
    }
  }
}

@Composable
internal fun AcpSettingsContent(api: GajaeApiClient) {
  val palette = GajaeTheme.palette
  var settings by remember { mutableStateOf<JSONObject?>(null) }
  var error by remember { mutableStateOf<String?>(null) }
  LaunchedEffect(Unit) { api.fetchAcpSettings { res -> res.onSuccess { settings = it }.onFailure { error = it.message } } }

  GajaeSectionCard(title = "ACP Configuration") {
    error?.let { GajaeErrorBanner(it) }
    val s = settings
    if (s == null) GajaeLoadingRow() else {
      val enabled = s.optBoolean("enabled", false)
      SettingsSwitchRow("Enable ACP runtime", "Allows running external ACP agents", enabled) { next ->
        val updated = JSONObject(s.toString()).put("enabled", next)
        api.saveAcpSettings(updated) { res -> res.onSuccess { settings = updated } }
      }
      SelectionContainer { Text(s.toString(2).take(1500), color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) }
    }
  }
}

@Composable
internal fun HostControlSettingsContent(api: GajaeApiClient) {
  val palette = GajaeTheme.palette
  var status by remember { mutableStateOf<JSONObject?>(null) }
  var discovery by remember { mutableStateOf<JSONObject?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  LaunchedEffect(Unit) {
    api.fetchHostStatus { res -> res.onSuccess { status = it }.onFailure { error = it.message } }
    api.fetchHostDiscovery { res -> res.onSuccess { discovery = it } }
  }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    error?.let { GajaeErrorBanner(it) }
    GajaeSectionCard(title = "Host Control Status") {
      SelectionContainer {
        Text(status?.toString(2)?.take(2000) ?: "Loading…", color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
      }
    }
    discovery?.let { d ->
      GajaeSectionCard(title = "Discovery") {
        SelectionContainer { Text(d.toString(2).take(2000), color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) }
      }
    }
  }
}

@Composable
internal fun PhoneControlSettingsContent(api: GajaeApiClient?) {
  val context = LocalContext.current
  val palette = GajaeTheme.palette
  var phoneActive by remember { mutableStateOf(PhoneLink.active) }
  var shizukuState by remember { mutableStateOf(PhoneShell.state(context)) }
  var accessibilityReady by remember { mutableStateOf(PhoneControlService.available()) }
  var adbStatus by remember { mutableStateOf<GajaeAdbTunnelStatus?>(null) }
  var adbBusy by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    phoneActive = PhoneLink.active
    shizukuState = PhoneShell.state(context)
    accessibilityReady = PhoneControlService.available()
    api?.fetchAdbTunnelStatus { res -> res.onSuccess { adbStatus = it } }
  }
  LaunchedEffect(Unit) { refresh() }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Android Phone Control") {
      SettingsSwitchRow("Allow phone control", "Connects this device to the server's phone tool", phoneActive) { next ->
        if (next && api != null) {
          val ok = PhoneLink.start(
            context,
            listOf(PhoneLink.Address(api.server.origin, api.server.certificate)),
            "GajaeMobile/${BuildConfig.VERSION_NAME}",
          )
          if (!ok) error = "Unable to start phone control."
        } else {
          PhoneLink.stop(context)
        }
        refresh()
      }
      Text("Shizuku root/shell: $shizukuState", color = palette.mutedForeground, fontSize = 12.sp)
      Text("Accessibility service: ${if (accessibilityReady) "Enabled" else "Off"}", color = palette.mutedForeground, fontSize = 12.sp)
      OutlinedButton(onClick = { context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }) {
        Text("Open Accessibility Settings")
      }
    }
    if (api != null) {
      GajaeSectionCard(title = "Loopback ADB TCP Tunnel") {
        val st = adbStatus
        Text(
          when {
            st == null -> "Checking tunnel…"
            st.running -> "Running on ${st.host}:${st.listenPort} → phone:${st.targetPort} (${st.activeStreams} streams)"
            else -> "Stopped (phone ${if (st.phoneConnected) "connected" else "not connected"})"
          },
          color = palette.foreground,
          fontSize = 12.sp,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Button(
            onClick = {
              adbBusy = true
              api.startAdbTunnel { res ->
                adbBusy = false
                res.onSuccess { adbStatus = it }.onFailure { error = it.message }
              }
            },
            enabled = !adbBusy && st?.running != true,
          ) { Text("Start tunnel") }
          OutlinedButton(
            onClick = {
              adbBusy = true
              api.stopAdbTunnel { res ->
                adbBusy = false
                res.onSuccess { adbStatus = it }.onFailure { error = it.message }
              }
            },
            enabled = !adbBusy && st?.running == true,
          ) { Text("Stop") }
        }
      }
    }
  }
}

@Composable
internal fun AboutAndUpdatesSettingsContent(
  api: GajaeApiClient?,
  onOpenWebView: () -> Unit,
) {
  val context = LocalContext.current
  val palette = GajaeTheme.palette
  var updateJson by remember { mutableStateOf<JSONObject?>(null) }
  var serverUpdate by remember { mutableStateOf<JSONObject?>(null) }
  var checking by remember { mutableStateOf(false) }
  var notice by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  LaunchedEffect(Unit) {
    updateJson = AppUpdater.status(context)
    api?.fetchServerUpdates { res -> res.onSuccess { serverUpdate = it } }
  }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    notice?.let { GajaeNoticeBanner(it) }
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Android App Updates") {
      Text("Installed version: ${BuildConfig.VERSION_NAME}", color = palette.foreground, fontSize = 13.sp, fontWeight = FontWeight.Medium)
      updateJson?.let { u ->
        val state = u.optString("state", "idle")
        val latest = u.optString("latest")
        if (latest.isNotBlank()) Text("Latest: $latest ($state)", color = palette.mutedForeground, fontSize = 12.sp)
        if (state == "downloading") LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
      }
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(
          onClick = {
            checking = true
            AppUpdater.check(context) {
              checking = false
              updateJson = AppUpdater.status(context)
            }
          },
          enabled = !checking,
        ) { Text(if (checking) "Checking…" else "Check for update") }
        OutlinedButton(onClick = {
          AppUpdater.install(context) { }
        }) { Text("Install") }
      }
    }
    if (api != null) {
      GajaeSectionCard(title = "Server Updates & Diagnostics") {
        serverUpdate?.let { su ->
          SelectionContainer { Text(su.toString(2).take(800), color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          OutlinedButton(onClick = {
            api.checkServerUpdates { res ->
              res.onSuccess { serverUpdate = it; notice = "Checked server updates." }.onFailure { error = it.message }
            }
          }) { Text("Check server") }
          OutlinedButton(onClick = {
            api.downloadDebugBundle { res ->
              res.onSuccess { (_, bytes) -> notice = "Debug bundle ready (${bytes.size} bytes)." }
                .onFailure { error = it.message }
            }
          }) { Text("Debug bundle") }
        }
      }
    }
    GajaeSectionCard(title = "Legacy WebView Fallback") {
      Text("Opens the embedded WebView shell alongside the native Jetpack Compose client.", color = palette.mutedForeground, fontSize = 12.sp)
      OutlinedButton(onClick = onOpenWebView) { Text("Open legacy WebView") }
    }
  }
}
