package com.gajae.mobile

/**
 * Shared immutable data models and WebSocket event types for the native
 * Jetpack Compose Gajae Android client.
 */
data class GajaeAdbTunnelStatus(
  val running: Boolean,
  val host: String,
  val listenPort: Int?,
  val targetPort: Int,
  val activeStreams: Int,
  val phoneConnected: Boolean,
)

data class GajaeAuthStatus(
  val oidcEnforced: Boolean,
  val ssoEnabled: Boolean,
  val localEnabled: Boolean,
  val mobileSignIn: Boolean,
  val signedIn: Boolean,
  val username: String? = null,
)

data class GajaeUserInfo(
  val id: String,
  val email: String?,
  val name: String?,
)

data class GajaeUiPreferences(
  val revision: Int = 0,
  val defaultUseWorktree: Boolean = true,
  val showImagePreviews: Boolean = true,
  val voiceEnabled: Boolean = false,
  val voiceStreaming: Boolean = true,
)

data class GajaeImageRef(
  val path: String,
  val name: String? = null,
  val mimeType: String? = null,
  val size: Long = 0L,
)

data class GajaeSessionSummary(
  val id: String,
  val title: String,
  val projectId: String,
  val projectName: String,
  val provider: String,
  val updatedAt: String?,
  val archived: Boolean = false,
)

data class GajaeProject(
  val id: String,
  val name: String,
  val path: String,
  val sessions: List<GajaeSessionSummary>,
)

data class GajaeChatMessage(
  val id: String,
  val sessionId: String,
  val kind: String, // text, thinking, tool_use, tool_result, error, system
  val role: String?, // user, assistant
  val content: String,
  val toolName: String? = null,
  val toolId: String? = null,
  val isError: Boolean = false,
  val timestamp: String? = null,
  val images: List<GajaeImageRef> = emptyList(),
)

data class GajaeModelOption(
  val value: String,
  val label: String,
  val group: String? = null,
  val effortDefault: String? = null,
  val effortValues: List<String> = emptyList(),
)

data class GajaeSlashCommand(
  val name: String,
  val description: String = "",
  val source: String? = null,
)

data class GajaePermissionRequest(
  val requestId: String,
  val sessionId: String,
  val toolName: String,
  val inputSummary: String,
  val context: String? = null,
)

data class GajaeGitFileChange(
  val path: String,
  val status: String,
  val staged: Boolean,
)

data class GajaeGitStatus(
  val branch: String,
  val ahead: Int = 0,
  val behind: Int = 0,
  val files: List<GajaeGitFileChange> = emptyList(),
  val error: String? = null,
)

data class GajaeGitCommit(
  val hash: String,
  val shortHash: String,
  val message: String,
  val author: String,
  val date: String,
)

data class GajaeJob(
  val id: String,
  val status: String,
  val message: String,
  val projectPath: String,
  val branch: String? = null,
  val createdAt: String? = null,
  val updatedAt: String? = null,
  val archived: Boolean = false,
)

sealed interface GajaeWsEvent {
  data object Connected : GajaeWsEvent
  data class Disconnected(val reason: String?) : GajaeWsEvent
  data class StreamDelta(val sessionId: String, val delta: String) : GajaeWsEvent
  data class ThinkingDelta(val sessionId: String, val delta: String) : GajaeWsEvent
  data class Message(val message: GajaeChatMessage) : GajaeWsEvent
  data class Complete(val sessionId: String, val aborted: Boolean, val success: Boolean) : GajaeWsEvent
  data class ProtocolError(val sessionId: String?, val message: String) : GajaeWsEvent
  data class Status(val sessionId: String?, val text: String) : GajaeWsEvent
  data class PermissionRequest(val request: GajaePermissionRequest) : GajaeWsEvent
  data class PermissionCancelled(val sessionId: String?, val requestId: String) : GajaeWsEvent
  data class UiPreferencesChanged(val preferences: GajaeUiPreferences) : GajaeWsEvent
  data object ServerDraining : GajaeWsEvent
}
