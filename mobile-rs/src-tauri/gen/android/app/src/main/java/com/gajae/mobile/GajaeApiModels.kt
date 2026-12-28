package com.gajae.mobile

/**
 * Shared immutable data models and WebSocket event types for the full 1:1
 * native Jetpack Compose Gajae Android client.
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
  val voiceStreaming: Boolean = false,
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
  val isStarred: Boolean = false,
  val messageCount: Int = 0,
  val worktreePath: String? = null,
)

data class GajaeProject(
  val id: String,
  val name: String,
  val path: String,
  val sessions: List<GajaeSessionSummary>,
  val isStarred: Boolean = false,
  val isArchived: Boolean = false,
  val origin: String = "explicit",
  val hasMoreSessions: Boolean = false,
  val totalSessions: Int = 0,
  val fullPath: String = path,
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
  val toolInputJson: String? = null,
  val entryId: String? = null,
  val truncated: Boolean = false,
  val toolResultContent: String? = null,
)

data class GajaeGoalSnapshot(
  val supported: Boolean,
  val canControl: Boolean,
  val runId: String?,
  val goalId: String?,
  val objective: String?,
  val status: String?,
  val resumeRequired: Boolean,
)

data class GajaeMessagePage(
  val messages: List<GajaeChatMessage>,
  val hasMore: Boolean = false,
  val total: Int = 0,
  val offset: Int = 0,
  val nextOffset: Int = offset + messages.size,
)

data class GajaeModelOption(
  val value: String,
  val label: String,
  val group: String? = null,
  val effortDefault: String? = null,
  val effortValues: List<String> = emptyList(),
  val contextWindow: Long? = null,
  /** The model a preset runs its default role on. */
  val defaultSelector: String? = null,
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
  val questions: List<GajaeAskQuestion> = emptyList(),
)

data class GajaeAskQuestion(
  val id: String,
  val question: String,
  val options: List<String> = emptyList(),
  val multi: Boolean = false,
)

data class GajaeGitFileChange(
  val path: String,
  val status: String,
  val staged: Boolean,
  val oldPath: String? = null,
  val additions: Int = 0,
  val deletions: Int = 0,
)

data class GajaeGitStatus(
  val branch: String,
  val ahead: Int = 0,
  val behind: Int = 0,
  val files: List<GajaeGitFileChange> = emptyList(),
  val error: String? = null,
  val worktreeEligible: Boolean = false,
  val hasCommits: Boolean = true,
  val hasRemotes: Boolean = true,
  val isRepository: Boolean = true,
)

data class GajaeGitCommit(
  val hash: String,
  val shortHash: String,
  val message: String,
  val author: String,
  val date: String,
  val stats: String = "",
  val refs: List<String> = emptyList(),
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
  val sessionId: String? = null,
  val prUrl: String? = null,
  val error: String? = null,
)

data class GajaeJobEvent(
  val seq: Long,
  val type: String,
  val summary: String,
  val timestamp: String? = null,
)

data class GajaeSessionTab(
  val id: String,
  val title: String,
  val project: String,
  val pinned: Boolean = false,
)

data class GajaeSessionTabsState(
  val revision: Int = 0,
  val tabs: List<GajaeSessionTab> = emptyList(),
  val closed: List<String> = emptyList(),
)

data class GajaeSearchHit(
  val sessionId: String,
  val projectId: String,
  val projectName: String,
  val title: String,
  val provider: String,
  val snippet: String,
  val matchCount: Int = 1,
)

data class GajaeFsEntry(
  val name: String,
  val path: String,
  val isDirectory: Boolean,
  val size: Long = 0L,
)

data class GajaeProviderQuota(
  val provider: String,
  val label: String,
  val usedPercent: Double,
  val resetAt: String? = null,
  val summary: String = "",
  val status: String = "ok",
)

data class GajaeScheduleItem(
  val id: String,
  val sessionId: String?,
  val projectId: String?,
  val prompt: String,
  val status: String,
  val mode: String = "time",
  val intervalMs: Long? = null,
  val runAt: String? = null,
  val cron: String? = null,
  val lastError: String? = null,
)

data class GajaeBtwExchange(
  val question: String,
  val answer: String,
  val timestamp: String? = null,
)

data class GajaePermissionRule(
  val projectId: String,
  val projectName: String,
  val mode: String,
  val alwaysAllow: List<String> = emptyList(),
)

/** Null fields are unknown, not zero: the server reports only a token estimate, or nothing. */
data class GajaeContextPreview(
  val usedTokens: Long?,
  val maxTokens: Long?,
  val percent: Double?,
)

data class GajaeStatsOverview(
  val totalSessions: Int = 0,
  val totalMessages: Int = 0,
  val totalInputTokens: Long = 0L,
  val totalOutputTokens: Long = 0L,
  val totalCostUsd: Double = 0.0,
  val rawJson: String = "",
  val byModel: List<GajaeModelUsage> = emptyList(),
  val byProject: List<GajaeProjectUsage> = emptyList(),
  val totalTokens: Long = 0L,
)

data class GajaeModelUsage(
  val model: String,
  val inputTokens: Long,
  val outputTokens: Long,
  val costUsd: Double,
  val turns: Int = 0,
  val totalTokens: Long = 0L,
)

data class GajaeProjectUsage(
  val name: String,
  val tokens: Long,
  val costUsd: Double,
  val sessions: Int = 0,
)

data class GajaeMcpServer(
  val name: String,
  val command: String = "",
  val url: String = "",
  val transport: String = "stdio",
  val enabled: Boolean = true,
  val scope: String = "user",
  val status: String = "unknown",
  val pinned: Boolean = false,
  val toolCount: Int = 0,
  val error: String? = null,
  val args: List<String> = emptyList(),
  /** The version a pin would keep; null when this server cannot be pinned. */
  val pinnableVersion: String? = null,
  val requiredEnv: List<String> = emptyList(),
)

data class GajaeSkillItem(
  val name: String,
  val description: String = "",
  val source: String = "user",
  val enabled: Boolean = true,
  val path: String? = null,
  val registryId: String? = null,
)

data class GajaePackageItem(
  val manager: String,
  val name: String,
  val version: String = "",
  val latestVersion: String? = null,
  val enabled: Boolean = true,
  val description: String = "",
  val spec: String = "",
  val status: String = "",
  val error: String? = null,
)

data class GajaeApiKeyItem(
  val id: String,
  val name: String,
  val prefix: String = "",
  val enabled: Boolean = true,
  val createdAt: String? = null,
)

data class GajaeCredentialItem(
  val id: String,
  val name: String,
  val type: String = "",
  val enabled: Boolean = true,
  val provider: String = "",
)

data class GajaeGitHubRepo(
  val name: String,
  val fullName: String,
  val cloneUrl: String,
  val isPrivate: Boolean = false,
  val description: String = "",
)

data class GajaeRemoteComputer(
  val deviceId: String,
  val name: String,
  val platform: String = "",
  val online: Boolean = false,
  val selected: Boolean = false,
  val shellEnabled: Boolean = false,
  val lastSeen: String? = null,
  /** False until the owner trusts a newly paired computer. */
  val enabled: Boolean = true,
)

data class GajaeAcpAgent(
  val id: String,
  val name: String,
  val description: String = "",
  val installed: Boolean = true,
  val source: String = "",
  val version: String = "",
  val choices: List<GajaeAcpChoice> = emptyList(),
)

data class GajaeAcpChoice(val kind: String, val packageName: String)

data class GajaeAcpPermission(val id: String, val title: String, val options: List<Pair<String, String>>)

data class GajaeAcpSession(
  val id: String,
  val title: String,
  val agentId: String,
  val cwd: String,
  val status: String,
  val archived: Boolean = false,
  val updatedAt: String? = null,
)

data class GajaeNotificationEndpoint(
  val id: String,
  val channel: String,
  val label: String,
  val enabled: Boolean = true,
  val detail: String = "",
)

enum class ToolOutputDensity { COMPACT, NORMAL, VERBOSE }

data class GajaeSessionDraft(
  val sessionId: String,
  val input: String,
  val revision: Int,
  val updatedAt: Long,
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
  data class PermissionAlwaysFailed(val sessionId: String?, val requestId: String, val message: String) : GajaeWsEvent
  data class UiPreferencesChanged(val preferences: GajaeUiPreferences) : GajaeWsEvent
  data class SessionTabsChanged(val revision: Int) : GajaeWsEvent
  data class SessionDraftChanged(val sessionId: String, val revision: Int, val updatedAt: Long) : GajaeWsEvent
  data class ChatSubscribed(
    val sessionId: String,
    val isProcessing: Boolean,
    val pendingPermissions: List<GajaePermissionRequest>,
    val resetReplay: Boolean = false,
  ) : GajaeWsEvent
  data class ChatSteered(val sessionId: String, val steered: Boolean, val reason: String?, val content: String, val requestId: String? = null) : GajaeWsEvent
  data class ChatGoal(
    val sessionId: String,
    val requestId: String,
    val snapshot: GajaeGoalSnapshot?,
    val started: Boolean,
    val error: String?,
  ) : GajaeWsEvent
  data object ServerDraining : GajaeWsEvent
}
