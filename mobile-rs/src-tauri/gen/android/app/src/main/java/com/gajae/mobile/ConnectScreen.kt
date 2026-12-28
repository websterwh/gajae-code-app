package com.gajae.mobile

import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.concurrent.thread
import org.json.JSONObject

private data class RiskPrompt(
  val origin: String,
  val isLocal: Boolean,
  val fingerprint: String?, // null = plain HTTP
  val changed: Boolean = false,
)

/**
 * Native Jetpack Compose server connect, certificate verification, auth (OIDC
 * SSO + local password), and self-update screen. Replaces the WebView connect page.
 */
@Composable
internal fun ConnectScreen(
  initialServer: SavedServer?,
  userAgent: String,
  requireAuthOnly: Boolean,
  onStartOidc: (OidcAttempt) -> Unit,
  onConnected: (SavedServer) -> Unit,
  onOpenWebView: () -> Unit,
) {
  val context = LocalContext.current
  val palette = GajaeTheme.palette
  val mainHandler = remember { android.os.Handler(android.os.Looper.getMainLooper()) }

  var externalInput by remember(initialServer) { mutableStateOf(initialServer?.origin.orEmpty()) }
  var localInput by remember(initialServer) { mutableStateOf(initialServer?.localOrigin.orEmpty()) }
  var showLocalField by remember { mutableStateOf(!initialServer?.localOrigin.isNullOrBlank()) }
  var busy by remember { mutableStateOf(false) }
  var statusText by remember { mutableStateOf<String?>(null) }
  var errorText by remember { mutableStateOf<String?>(null) }
  var riskPrompt by remember { mutableStateOf<RiskPrompt?>(null) }
  var acceptedCerts by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
  var pendingAcceptCallback by remember { mutableStateOf<((Boolean) -> Unit)?>(null) }

  var connectedServer by remember { mutableStateOf(if (requireAuthOnly) initialServer else null) }
  var authStatus by remember { mutableStateOf<GajaeAuthStatus?>(null) }
  var username by remember { mutableStateOf("") }
  var password by remember { mutableStateOf("") }
  var authBusy by remember { mutableStateOf(false) }

  var updateJson by remember { mutableStateOf<JSONObject?>(null) }
  var checkingUpdate by remember { mutableStateOf(false) }

  fun checkAuthFor(server: SavedServer) {
    busy = true
    errorText = null
    statusText = "Checking sign-in status…"
    val tempClient = GajaeApiClient(server, userAgent) { }
    tempClient.fetchAuthStatus { res ->
      busy = false
      statusText = null
      res.onSuccess { st ->
        if (st.signedIn || !st.oidcEnforced) {
          tempClient.close()
          onConnected(server)
        } else {
          connectedServer = server
          authStatus = st
          if (username.isBlank() && !st.username.isNullOrBlank()) {
            username = st.username
          }
          tempClient.close()
        }
      }.onFailure { err ->
        connectedServer = server
        authStatus = GajaeAuthStatus(
          oidcEnforced = true,
          ssoEnabled = true,
          localEnabled = true,
          mobileSignIn = true,
          signedIn = false,
        )
        errorText = err.message ?: "Could not verify sign-in status."
        tempClient.close()
      }
    }
  }

  LaunchedEffect(Unit) {
    updateJson = AppUpdater.status(context)
    if (requireAuthOnly && initialServer != null) {
      checkAuthFor(initialServer)
    }
  }

  fun probeSingle(
    origin: String,
    isLocal: Boolean,
    acceptedCert: String?,
    onDone: (Result<SavedServer>) -> Unit,
  ) {
    thread(name = "gajae-connect-probe") {
      val reply = ServerProbe.probe(origin, acceptedCert, userAgent)
      val kind = reply.optString("kind")
      mainHandler.post {
        when (kind) {
          "ready" -> {
            val trusted = reply.optBoolean("trusted", false)
            onDone(Result.success(SavedServer(origin = origin, certificate = if (trusted) null else acceptedCert)))
          }
          "plainReady" -> {
            riskPrompt = RiskPrompt(origin = origin, isLocal = isLocal, fingerprint = null)
            pendingAcceptCallback = { allowed ->
              if (allowed) onDone(Result.success(SavedServer(origin = origin, certificate = null)))
              else onDone(Result.failure(IllegalStateException("Plain HTTP connection declined.")))
            }
          }
          "untrusted" -> {
            val fp = reply.optString("fingerprint")
            val previouslyAccepted = if (isLocal) initialServer?.localCertificate else initialServer?.certificate
            riskPrompt = RiskPrompt(
              origin = origin,
              isLocal = isLocal,
              fingerprint = fp,
              changed = previouslyAccepted != null && previouslyAccepted != fp,
            )
            pendingAcceptCallback = { allowed ->
              if (allowed) {
                acceptedCerts = acceptedCerts + (origin to fp)
                onDone(Result.success(SavedServer(origin = origin, certificate = fp)))
              } else {
                onDone(Result.failure(IllegalStateException("Certificate declined.")))
              }
            }
          }
          "redirectsToHttps" -> {
            val httpsOrigin = origin.replaceFirst("http://", "https://")
            probeSingle(httpsOrigin, isLocal, acceptedCerts[httpsOrigin], onDone)
          }
          "refused" -> onDone(Result.failure(IllegalStateException(reply.optString("detail", "Server refused connection."))))
          else -> {
            val detail = reply.optString("detail").ifBlank { "Check the address and your network." }
            onDone(Result.failure(IllegalStateException("Could not reach $origin ($detail)")))
          }
        }
      }
    }
  }

  fun startConnect() {
    val external = normalizeServerOrigin(externalInput)
    if (external == null) {
      errorText = "Enter a valid server address (e.g. https://gjc.example.com)."
      return
    }
    val localRaw = localInput.trim()
    val local = if (localRaw.isNotEmpty()) {
      normalizeServerOrigin(localRaw) ?: run {
        errorText = "Local address is invalid."
        return
      }
    } else null

    busy = true
    errorText = null
    statusText = "Connecting to ${if (local != null) "local or external server" else external}…"

    val extAccepted = acceptedCerts[external] ?: initialServer?.takeIf { it.origin == external }?.certificate
    val localAccepted = local?.let { l ->
      acceptedCerts[l] ?: initialServer?.takeIf { it.localOrigin == l }?.localCertificate
    }

    fun finishSelection(selected: SavedServer) {
      val full = if (local != null && selected.origin == local) {
        selected.copy(localOrigin = external, localCertificate = extAccepted)
      } else {
        selected.copy(localOrigin = local, localCertificate = localAccepted)
      }
      ServerConnectionStore.save(
        context,
        origin = full.origin,
        certificate = full.certificate,
        localOrigin = full.localOrigin,
        localCertificate = full.localCertificate,
      )
      checkAuthFor(full)
    }

    if (local != null && local != external) {
      probeSingle(local, isLocal = true, acceptedCert = localAccepted) { localRes ->
        localRes.onSuccess { finishSelection(it) }
          .onFailure {
            statusText = "Local unavailable, trying $external…"
            probeSingle(external, isLocal = false, acceptedCert = extAccepted) { extRes ->
              extRes.onSuccess { finishSelection(it) }
                .onFailure { err ->
                  busy = false
                  statusText = null
                  errorText = err.message ?: "Could not connect."
                }
            }
          }
      }
    } else {
      probeSingle(external, isLocal = false, acceptedCert = extAccepted) { extRes ->
        extRes.onSuccess { finishSelection(it) }
          .onFailure { err ->
            busy = false
            statusText = null
            errorText = err.message ?: "Could not connect."
          }
      }
    }
  }

  Surface(modifier = Modifier.fillMaxSize(), color = palette.background) {
    Column(
      modifier = Modifier
        .fillMaxSize()
        .statusBarsPadding()
        .navigationBarsPadding()
        .imePadding()
        .verticalScroll(rememberScrollState())
        .padding(horizontal = 24.dp, vertical = 20.dp),
      verticalArrangement = Arrangement.Center,
    ) {
      Text(
        text = "Gajae",
        color = palette.primary,
        fontSize = 30.sp,
        fontWeight = FontWeight.Bold,
      )
      Spacer(Modifier.height(4.dp))
      Text(
        text = if (connectedServer == null) "Connect to your Gajae server" else "Sign in to ${connectedServer!!.origin}",
        color = palette.mutedForeground,
        fontSize = 14.sp,
      )
      Spacer(Modifier.height(22.dp))

      val serverToAuth = connectedServer
      if (serverToAuth == null) {
        Surface(
          color = palette.card,
          shape = RoundedCornerShape(14.dp),
          modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, palette.border, RoundedCornerShape(14.dp)),
        ) {
          Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(
              value = externalInput,
              onValueChange = { externalInput = it; errorText = null },
              label = { Text("Server address") },
              placeholder = { Text("https://gjc.example.com") },
              singleLine = true,
              enabled = !busy,
              keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
              colors = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = palette.primary,
                unfocusedBorderColor = palette.border,
                focusedTextColor = palette.foreground,
                unfocusedTextColor = palette.foreground,
              ),
              modifier = Modifier.fillMaxWidth(),
            )
            if (showLocalField) {
              OutlinedTextField(
                value = localInput,
                onValueChange = { localInput = it },
                label = { Text("Local network address (optional)") },
                placeholder = { Text("http://192.168.1.10:3001") },
                singleLine = true,
                enabled = !busy,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                colors = OutlinedTextFieldDefaults.colors(
                  focusedBorderColor = palette.primary,
                  unfocusedBorderColor = palette.border,
                  focusedTextColor = palette.foreground,
                  unfocusedTextColor = palette.foreground,
                ),
                modifier = Modifier.fillMaxWidth(),
              )
            } else {
              TextButton(
                onClick = { showLocalField = true },
                enabled = !busy,
              ) {
                Text("+ Add local network address", color = palette.primary, fontSize = 13.sp)
              }
            }

            if (!statusText.isNullOrBlank()) {
              Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = palette.primary)
                Text(statusText!!, color = palette.mutedForeground, fontSize = 12.sp)
              }
            }
            if (!errorText.isNullOrBlank()) {
              Text(errorText!!, color = palette.destructive, fontSize = 12.sp)
            }

            Button(
              onClick = { startConnect() },
              enabled = !busy && externalInput.isNotBlank(),
              colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
              modifier = Modifier.fillMaxWidth(),
            ) {
              Text(if (busy) "Connecting…" else "Connect")
            }
          }
        }
      } else {
        Surface(
          color = palette.card,
          shape = RoundedCornerShape(14.dp),
          modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, palette.border, RoundedCornerShape(14.dp)),
        ) {
          Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val st = authStatus
            if (st?.ssoEnabled != false) {
              Button(
                onClick = {
                  errorText = null
                  val attempt = generateOidcAttempt(serverToAuth.origin, "/")
                  onStartOidc(attempt)
                  runCatching {
                    CustomTabsIntent.Builder().setShowTitle(true).build()
                      .launchUrl(context, Uri.parse(attempt.startUrl))
                  }.onFailure {
                    errorText = "Install a web browser to sign in with SSO."
                  }
                },
                enabled = !authBusy,
                colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
                modifier = Modifier.fillMaxWidth(),
              ) {
                Text("Continue with Single Sign-On")
              }
            }

            if (st?.localEnabled != false) {
              if (st?.ssoEnabled != false) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                  HorizontalDivider(modifier = Modifier.weight(1f), color = palette.border)
                  Text("  or password  ", color = palette.mutedForeground, fontSize = 11.sp)
                  HorizontalDivider(modifier = Modifier.weight(1f), color = palette.border)
                }
              }
              OutlinedTextField(
                value = username,
                onValueChange = { username = it; errorText = null },
                label = { Text("Username") },
                singleLine = true,
                enabled = !authBusy,
                modifier = Modifier.fillMaxWidth(),
              )
              OutlinedTextField(
                value = password,
                onValueChange = { password = it; errorText = null },
                label = { Text("Password") },
                singleLine = true,
                enabled = !authBusy,
                visualTransformation = PasswordVisualTransformation(),
                modifier = Modifier.fillMaxWidth(),
              )
              OutlinedButton(
                onClick = {
                  authBusy = true
                  errorText = null
                  val client = GajaeApiClient(serverToAuth, userAgent) { }
                  client.loginLocalPassword(username, password) { res ->
                    authBusy = false
                    client.close()
                    res.onSuccess {
                      onConnected(serverToAuth)
                    }.onFailure { err ->
                      errorText = err.message ?: "Sign-in failed."
                    }
                  }
                },
                enabled = !authBusy && username.isNotBlank() && password.isNotBlank(),
                modifier = Modifier.fillMaxWidth(),
              ) {
                Text(if (authBusy) "Signing in…" else "Sign in with password")
              }
            }

            if (!errorText.isNullOrBlank()) {
              Text(errorText!!, color = palette.destructive, fontSize = 12.sp)
            }

            Row(
              modifier = Modifier.fillMaxWidth(),
              horizontalArrangement = Arrangement.SpaceBetween,
            ) {
              TextButton(onClick = { connectedServer = null; errorText = null; authStatus = null }) {
                Text("Change server", color = palette.mutedForeground, fontSize = 12.sp)
              }
              TextButton(onClick = { checkAuthFor(serverToAuth) }) {
                Text("Retry check", color = palette.primary, fontSize = 12.sp)
              }
            }
          }
        }
      }

      Spacer(Modifier.height(18.dp))

      // App version + self-updater card
      val update = updateJson
      val availableVersion = update?.optString("available")?.takeIf { it.isNotBlank() && it != "null" }
      val progress = update?.optDouble("progress", -1.0) ?: -1.0
      val state = update?.optString("state").orEmpty()
      Surface(
        color = palette.card,
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier
          .fillMaxWidth()
          .border(1.dp, palette.border, RoundedCornerShape(12.dp)),
      ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = "Gajae Mobile v${BuildConfig.VERSION_NAME}",
              color = palette.mutedForeground,
              fontSize = 12.sp,
            )
            TextButton(
              onClick = {
                checkingUpdate = true
                AppUpdater.check(context) { next ->
                  checkingUpdate = false
                  updateJson = next
                }
              },
              enabled = !checkingUpdate,
            ) {
              Text(if (checkingUpdate) "Checking…" else "Check updates", fontSize = 12.sp, color = palette.primary)
            }
          }
          if (progress in 0.0..1.0 && state == "downloading") {
            LinearProgressIndicator(progress = { progress.toFloat() }, modifier = Modifier.fillMaxWidth())
          }
          if (availableVersion != null && availableVersion != BuildConfig.VERSION_NAME) {
            Row(
              modifier = Modifier.fillMaxWidth(),
              horizontalArrangement = Arrangement.SpaceBetween,
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text("Update available: v$availableVersion", color = palette.foreground, fontSize = 12.sp, fontWeight = FontWeight.Medium)
              Button(
                onClick = {
                  AppUpdater.install(context) { next -> updateJson = next }
                },
                colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
              ) {
                Text("Install", fontSize = 12.sp)
              }
            }
          }
        }
      }

      Spacer(Modifier.height(8.dp))
      Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        TextButton(onClick = onOpenWebView) {
          Text("Open legacy WebView instead", color = palette.mutedForeground, fontSize = 12.sp)
        }
      }
    }
  }

  riskPrompt?.let { prompt ->
    AlertDialog(
      onDismissRequest = {
        riskPrompt = null
        pendingAcceptCallback?.invoke(false)
        pendingAcceptCallback = null
      },
      containerColor = palette.card,
      title = {
        Text(
          when {
            prompt.fingerprint == null -> "Connection not encrypted"
            prompt.changed -> "The certificate has changed"
            else -> "Certificate not trusted"
          },
          color = palette.foreground,
          fontWeight = FontWeight.SemiBold,
        )
      },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(prompt.origin, color = palette.primary, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
          Text(
            when {
              prompt.fingerprint == null ->
                "This server uses plain HTTP. Anyone on the network can read and modify traffic. Continue only on a trusted network."
              prompt.changed ->
                "This is not the certificate you accepted before. Someone may be intercepting the connection. Verify the SHA-256 fingerprint:"
              else ->
                "Android cannot confirm this certificate. Continue only if this SHA-256 fingerprint matches your server:"
            },
            color = palette.mutedForeground,
            fontSize = 13.sp,
          )
          if (prompt.fingerprint != null) {
            Surface(color = palette.muted, shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()) {
              Text(
                text = formatCertificateFingerprint(prompt.fingerprint),
                color = palette.foreground,
                fontFamily = FontFamily.Monospace,
                fontSize = 11.sp,
                lineHeight = 16.sp,
                modifier = Modifier.padding(10.dp),
              )
            }
          }
        }
      },
      confirmButton = {
        Button(
          onClick = {
            riskPrompt = null
            pendingAcceptCallback?.invoke(true)
            pendingAcceptCallback = null
          },
          colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.primaryForeground),
        ) {
          Text("Trust & Connect")
        }
      },
      dismissButton = {
        TextButton(
          onClick = {
            riskPrompt = null
            pendingAcceptCallback?.invoke(false)
            pendingAcceptCallback = null
          },
        ) {
          Text("Cancel", color = palette.mutedForeground)
        }
      },
    )
  }
}
