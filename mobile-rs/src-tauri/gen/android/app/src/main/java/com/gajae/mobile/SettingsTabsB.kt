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
import kotlinx.coroutines.delay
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
    api.fetchMcpCatalog { res -> res.onSuccess { catalog = it }.onFailure { error = it.message } }
  }
  fun applied(res: Result<Unit>) {
    res.onSuccess { refresh() }.onFailure { error = it.message }
  }
  LaunchedEffect(Unit) { refresh() }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    notice?.let { GajaeNoticeBanner(it) }
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Add MCP Server") {
      OutlinedTextField(value = newName, onValueChange = { newName = it }, label = { Text("Server name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
      OutlinedTextField(value = newCmdOrUrl, onValueChange = { newCmdOrUrl = it }, label = { Text("Command with arguments, or URL") }, singleLine = true, modifier = Modifier.fillMaxWidth())
      Button(onClick = {
        if (newName.isBlank() || newCmdOrUrl.isBlank()) return@Button
        api.addMcpServer(mcpServerPayload(newName, newCmdOrUrl)) { res ->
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
            Text("${s.scope} · ${s.transport}", color = palette.mutedForeground, fontSize = 10.sp)
          }
          val target = s.url.ifBlank { (listOf(s.command) + s.args).joinToString(" ") }
          if (target.isNotBlank()) Text(target, color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
          Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(if (s.enabled) "Disable" else "Enable", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
              api.patchMcpServer(s.name, JSONObject().put("enabled", !s.enabled), ::applied)
            })
            Text("Verify", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
              api.verifyMcpServer(s.name) { res ->
                res.onSuccess { notice = "Verified ${s.name} ($it tools)" }.onFailure { error = "${s.name}: ${it.message}" }
              }
            })
            if (s.pinned || s.pinnableVersion != null) {
              Text(if (s.pinned) "Unpin" else "Pin", color = palette.foreground, fontSize = 11.sp, modifier = Modifier.clickable {
                api.pinMcpServer(s.name, if (s.pinned) null else s.pinnableVersion, ::applied)
              })
            }
            Text("Delete", color = palette.destructive, fontSize = 11.sp, modifier = Modifier.clickable {
              api.deleteMcpServer(s.name, ::applied)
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
              api.addMcpServer(mcpServerPayload(c)) { res ->
                res.onSuccess {
                  notice = "Installed ${c.name}." +
                    if (c.requiredEnv.isEmpty()) "" else " Set ${c.requiredEnv.joinToString(", ")} in the web app before using it."
                  refresh()
                }.onFailure { error = it.message }
              }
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
  fun applied(res: Result<Unit>) {
    res.onSuccess { refresh() }.onFailure { error = it.message }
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
            Text(s.source, color = palette.mutedForeground, fontSize = 10.sp)
          }
          Text("Install", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
            api.installRegistrySkill(s.registryId ?: return@clickable) { res -> res.onSuccess { notice = "Installed ${s.name}"; refresh() }.onFailure { error = it.message } }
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
              api.toggleSkill(s.name, !s.enabled, ::applied)
            })
            Text("Delete", color = palette.destructive, fontSize = 11.sp, modifier = Modifier.clickable {
              api.deleteSkill(s.name, ::applied)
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
  var installs by remember { mutableStateOf(0) }
  var newName by remember { mutableStateOf("") }
  var notice by remember { mutableStateOf<String?>(null) }
  var error by remember { mutableStateOf<String?>(null) }

  fun refresh() {
    api.fetchPackages { res -> res.onSuccess { pkgs = it }.onFailure { error = it.message } }
  }
  // A queued install answers at once and may write its row a little later, so
  // keep reading the list for a moment and then until nothing is installing.
  LaunchedEffect(installs) {
    refresh()
    if (installs == 0) return@LaunchedEffect
    var reads = 0
    while (reads < 5 || pkgs.any { it.status == "installing" || it.status == "waiting" }) {
      delay(2_000)
      refresh()
      reads++
    }
  }
  fun install(manager: String, spec: String) {
    api.installPackage(manager, spec) { res ->
      res.onSuccess { newName = ""; suggested = emptyList(); notice = "Install of $spec queued."; installs++ }.onFailure { error = it.message }
    }
  }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    notice?.let { GajaeNoticeBanner(it) }
    error?.let { GajaeErrorBanner(it) { error = null } }
    GajaeSectionCard(title = "Install Package") {
      OutlinedTextField(value = newName, onValueChange = { newName = it }, label = { Text("Package name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(enabled = newName.trim().length >= 2, onClick = {
          api.fetchSuggestedPackages(newName) { res ->
            res.onSuccess { suggested = it; notice = if (it.isEmpty()) "No packages found." else null }.onFailure { error = it.message }
          }
        }) { Text("Search") }
        OutlinedButton(enabled = newName.isNotBlank(), onClick = { install("npm", newName.trim()) }) { Text("Install from npm") }
      }
    }
    GajaeSectionCard(title = "Installed Packages (${pkgs.size})") {
      if (pkgs.isEmpty()) Text("No packages installed.", color = palette.mutedForeground, fontSize = 12.sp)
      pkgs.forEach { p ->
        Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween) {
          Column(modifier = Modifier.weight(1f)) {
            Text("${p.name} (${p.manager})", color = palette.foreground, fontSize = 12.sp)
            Text(listOf(p.version, p.status).filter { it.isNotBlank() }.joinToString(" · "), color = palette.mutedForeground, fontFamily = FontFamily.Monospace, fontSize = 10.sp)
            p.error?.let { Text(it, color = palette.destructive, fontSize = 10.sp) }
          }
          Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Upgrade", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable {
              api.upgradePackage(p.manager, p.name) { res -> res.onSuccess { notice = "Upgraded ${p.name}"; refresh() }.onFailure { error = it.message } }
            })
            Text("Remove", color = palette.destructive, fontSize = 11.sp, modifier = Modifier.clickable {
              api.deletePackage(p.manager, p.name) { res -> res.onSuccess { notice = "Removed ${p.name}"; refresh() }.onFailure { error = it.message } }
            })
          }
        }
      }
    }
    if (suggested.isNotEmpty()) {
      GajaeSectionCard(title = "Suggested (${suggested.size})") {
        suggested.forEach { s ->
          Row(modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            Column(modifier = Modifier.weight(1f)) {
              Text("${s.name} (${s.manager})", color = palette.foreground, fontSize = 12.sp)
              if (s.description.isNotBlank()) Text(s.description, color = palette.mutedForeground, fontSize = 10.sp)
            }
            Text("Install", color = palette.primary, fontSize = 11.sp, modifier = Modifier.clickable { install(s.manager, s.spec) })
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

  var path by remember { mutableStateOf("") }
  var running by remember { mutableStateOf(false) }

  fun refresh() {
    api.fetchMemory { res -> res.onSuccess { memory = it }.onFailure { error = it.message } }
  }
  fun run(action: String) {
    running = true
    error = null
    api.memPalaceAction(action, path) { res ->
      running = false
      res.onSuccess { result = it; refresh() }.onFailure { error = it.message }
    }
  }
  LaunchedEffect(Unit) { refresh() }

  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    error?.let { GajaeErrorBanner(it) { error = null } }
    result?.let { GajaeNoticeBanner(it.take(240)) }
    GajaeSectionCard(title = "Memory & MemPalace") {
      memory?.let { m ->
        SelectionContainer { Text(m.toString(2).take(2000), color = palette.foreground, fontFamily = FontFamily.Monospace, fontSize = 10.sp) }
      }
      OutlinedTextField(value = path, onValueChange = { path = it }, label = { Text("Absolute project or notes path on the server") }, singleLine = true, modifier = Modifier.fillMaxWidth())
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val ready = !running && path.trim().startsWith("/")
        OutlinedButton(enabled = ready, onClick = { run("check") }) { Text("Check") }
        OutlinedButton(enabled = ready, onClick = { run("init") }) { Text("Init") }
        OutlinedButton(enabled = ready, onClick = { run("import") }) { Text("Import") }
      }
    }
  }
}
