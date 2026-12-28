package com.gajae.mobile

/** A message waiting for its turn. `steerRequestId` is set until the server answers a steer. */
data class QueuedMessage(
  val id: String,
  val content: String,
  val images: List<GajaeImageRef> = emptyList(),
  val steerRequestId: String? = null,
) {
  val awaitingSteer: Boolean get() = steerRequestId != null

  // chat.steer carries text only.
  val canSteer: Boolean get() = !awaitingSteer && images.isEmpty() && content.isNotBlank()
}

/** The next message to send as a turn; one offered as a steer may already have been delivered. */
internal fun List<QueuedMessage>.nextToSend(): QueuedMessage? = firstOrNull { !it.awaitingSteer }

internal fun List<QueuedMessage>.pendingSteers(): List<String> = mapNotNull { it.steerRequestId }

/** An accepted steer leaves the queue; a refused one stays as an ordinary queued message. */
internal fun List<QueuedMessage>.settleSteer(requestId: String?, steered: Boolean): List<QueuedMessage> {
  if (requestId == null) return this
  return if (steered) filterNot { it.steerRequestId == requestId }
  else map { if (it.steerRequestId == requestId) it.copy(steerRequestId = null) else it }
}
