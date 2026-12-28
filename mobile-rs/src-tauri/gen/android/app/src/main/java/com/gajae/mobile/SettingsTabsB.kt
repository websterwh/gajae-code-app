package com.gajae.mobile

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject

@Composable
internal fun McpSettingsContent(api: GajaeApiClient) {
  val palette = GajaeTheme.palette
  var servers by remember { mutableStateOf<List<GajaeMcpServer>>(emptyList()) }
  var catalog by remember { mutableStateOf<List<GajaeMcpServer>>(emptyList()) }
  var newName by remember { mutableStateOf("") }
  var newCmdOrUrl by remember { mutableStateOf("") }
  var notice by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    api.fetchMcpServers { res -> res.onSuccess { servers = it }.onFailure { error = it.message } }
    api.fetchMcpCatalog { res -> res.onSuccess { catalog = it } }
  }
  LaunchedEffect(Unit) { refresh() }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    notice?.let { GajaeNoticeBanner(it) }
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Add MCP Server") {
      OutlinedTextField(value = newName, onValueChange = { newName = it }, label = { Text("Server name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
      OutlinedTextField(value = newCmdOrUrl, onValueChange = { newCmdOrUrl = it }, label = { Text("Command or URL") }, singleLine = true, modifier = Modifier.fillMaxWidth())
      Button(onClick = {
        if (newName.isBlank() || newCmdOrUrl.isBlank()) return@Button
        val isUrl = newCmdOrUrl.startsWith("http://") || newCmdOrUrl.startsWith("https://")
        val payload = JSONObject().put("name", newName.trim()).apply {
          if (isUrl) put("url", newCmdOrUrl.trim()) else put("command", newCmdOrUrl.trim())
        }
        api.addMcpServer(payload) { res ->
          res.onSuccess { newName = ""; newCmdOrUrl = ""; notice = "Added MCP server."; refresh() }
            .onFailure { error = it.message }
        }
      }) { Text("Add server") }
    }
    GajaeSectionCard(title = "Configured Servers (${servers.size})") {
      if (servers.isEmpty()) Text("No MCP servers configured.", color = palette.mutedForeground, fontSize = 12.sp)
      servers.forEach { s ->
        Column(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
          Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text(s.name, color = palette.foreground, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
            Text("${s.scope} · ${s.status}", color = palette.mutedForeground, fontSize = 10.sp)
          }
          val target = s.url.ifBlank { s.command }
          if (target.isNotBlank()) Text(target, color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
          Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(if (s.enabled) "Disable" else "Enable", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
              api.patchMcpServer(s.name, JSONObject().put("enabled", !s.enabled)) { refresh() }
            })
            Text("Verify", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
              api.verifyMcpServer(s.name) { res ->
                res.onSuccess { notice = "Verified ${s.name}" }.onFailure { error = it.message }
              }
            })
            Text(if (s.pinned) "Unpin" else "Pin", color = palette.foreground, fontSize = 11.sp, modifier = Modifier.clickable {
              api.pinMcpServer(s.name, !s.pinned) { refresh() }
            })
            Text("Delete", color = palette.destructive, fontSize = 11.sp, modifier = Modifier.clickable {
              api.deleteMcpServer(s.name) { refresh() }
            })
          }
        }
        HorizontalDivider(color = palette.border.copy(alpha = 0.35f))
      }
    }
    if (catalog.isNotEmpty()) {
      GajaeSectionCard(title = "MCP Catalog (${catalog.size})") {
        catalog.take(20).forEach { c ->
          Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(c.name, color = palette.foreground, fontSize = 12.sp)
            Text("Install", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
              api.addMcpServer(JSONObject().put("name", c.name).apply {
                if (c.url.isNotBlank()) put("url", c.url) else put("command", c.command)
              }) { res -> res.onSuccess { notice = "Installed ${c.name}"; refresh() }.onFailure { error = it.message } }
            })
          }
        }
      }
    }
  }
}

@Composable
internal fun SkillsSettingsContent(api: GajaeApiClient) {
  val palette = GajaeTheme.palette
  var skills by remember { mutableStateOf<List<GajaeSkillItem>>(emptyList()) }
  var regQuery by remember { mutableStateOf("") }
  var regResults by remember { mutableStateOf<List<GajaeSkillItem>>(emptyList()) }
  var notice by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    api.fetchSkills { res -> res.onSuccess { skills = it }.onFailure { error = it.message } }
  }
  LaunchedEffect(Unit) { refresh() }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    notice?.let { GajaeNoticeBanner(it) }
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Skill Registry") {
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(value = regQuery, onValueChange = { regQuery = it }, label = { Text("Search registry") }, singleLine = true, modifier = Modifier.weight(1f))
        Button(onClick = {
          api.searchSkillRegistry(regQuery) { res ->
            res.onSuccess { regResults = it }.onFailure { error = it.message }
          }
        }) { Text("Search") }
      }
      regResults.forEach { s ->
        Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween) {
          Column(modifier = Modifier.weight(1f)) {
            Text(s.name, color = palette.foreground, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            if (s.description.isNotBlank()) Text(s.description, color = palette.mutedForeground, fontSize = 10.sp)
          }
          Text("Install", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
            api.installRegistrySkill(s.name) { res -> res.onSuccess { notice = "Installed ${s.name}"; refresh() }.onFailure { error = it.message } }
          })
        }
      }
    }
    GajaeSectionCard(title = "Installed Skills (${skills.size})") {
      if (skills.isEmpty()) Text("No skills installed.", color = palette.mutedForeground, fontSize = 12.sp)
      skills.forEach { s ->
        Row(modifier = Modifier.fillMaxWidth().padding(vertical = 5.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
          Column(modifier = Modifier.weight(1f)) {
            Text(s.name, color = palette.foreground, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            if (s.description.isNotBlank()) Text(s.description, color = palette.mutedForeground, fontSize = 10.sp)
          }
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(if (s.enabled) "Disable" else "Enable", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
              api.toggleSkill(s.name, !s.enabled) { refresh() }
            })
            Text("Delete", color = palette.destructive, fontSize = 11.sp, modifier = Modifier.clickable {
              api.deleteSkill(s.name) { refresh() }
            })
          }
        }
        HorizontalDivider(color = palette.border.copy(alpha = 0.35f))
      }
    }
  }
}

@Composable
internal fun PackagesSettingsContent(api: GajaeApiClient) {
  val palette = GajaeTheme.palette
  var pkgs by remember { mutableStateOf<List<GajaePackageItem>>(emptyList()) }
  var suggested by remember { mutableStateOf<List<GajaePackageItem>>(emptyList()) }
  var newName by remember { mutableStateOf("") }
  var notice by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    api.fetchPackages { res -> res.onSuccess { pkgs = it }.onFailure { error = it.message } }
    api.fetchSuggestedPackages { res -> res.onSuccess { suggested = it } }
  }
  LaunchedEffect(Unit) { refresh() }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    notice?.let { GajaeNoticeBanner(it) }
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Install Package") {
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(value = newName, onValueChange = { newName = it }, label = { Text("Package name") }, singleLine = true, modifier = Modifier.weight(1f))
        Button(onClick = {
          if (newName.isBlank()) return@Button
          api.installPackage("npm", newName) { res ->
            res.onSuccess { newName = ""; notice = "Installed."; refresh() }.onFailure { error = it.message }
          }
        }) { Text("Install") }
      }
    }
    GajaeSectionCard(title = "Installed Packages (${pkgs.size})") {
      if (pkgs.isEmpty()) Text("No packages installed.", color = palette.mutedForeground, fontSize = 12.sp)
      pkgs.forEach { p ->
        Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween) {
          Column(modifier = Modifier.weight(1f)) {
            Text("${p.name} (${p.manager})", color = palette.foreground, fontSize = 12.sp)
            Text(p.version, color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
          }
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Upgrade", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
              api.upgradePackage(p.manager, p.name) { res -> res.onSuccess { notice = "Upgraded ${p.name}"; refresh() }.onFailure { error = it.message } }
            })
            Text("Remove", color = palette.destructive, fontSize = 11.sp, modifier = Modifier.clickable {
              api.deletePackage(p.manager, p.name) { refresh() }
            })
          }
        }
      }
    }
    if (suggested.isNotEmpty()) {
      GajaeSectionCard(title = "Suggested (${suggested.size})") {
        suggested.forEach { s ->
          Row(modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(s.name, color = palette.foreground, fontSize = 12.sp)
            Text("Install", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
              api.installPackage(s.manager, s.name) { refresh() }
            })
          }
        }
      }
    }
  }
}

@Composable
internal fun MemorySettingsContent(api: GajaeApiClient) {
  val palette = GajaeTheme.palette
  var memory by remember { mutableStateOf<JSONObject?>(null) }
  var result by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  LaunchedEffect(Unit) { api.fetchMemory { res -> res.onSuccess { memory = it }.onFailure { error = it.message } } }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    error?.let { GajaeErrorBanner(it) }
    result?.let { GajaeNoticeBanner(it.take(240)) }
    GajaeSectionCard(title = "Memory & MemPalace") {
      memory?.let { m ->
        SelectionContainer { Text(m.toString(2).take(2000), color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) }
      }
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(onClick = { api.memPalaceAction("check") { res -> res.onSuccess { result = it }.onFailure { error = it.message } } }) { Text("Check") }
        OutlinedButton(onClick = { api.memPalaceAction("init") { res -> res.onSuccess { result = it }.onFailure { error = it.message } } }) { Text("Init") }
        OutlinedButton(onClick = { api.memPalaceAction("import") { res -> res.onSuccess { result = it }.onFailure { error = it.message } } }) { Text("Import") }
      }
    }
  }
}
