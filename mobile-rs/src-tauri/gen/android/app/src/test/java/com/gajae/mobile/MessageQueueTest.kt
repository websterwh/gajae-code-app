package com.gajae.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MessageQueueTest {
  private val plain = QueuedMessage("1", "next turn")
  private val steering = QueuedMessage("2", "change course", steerRequestId = "r1")

  @Test fun `a refused steer stays queued and an accepted one leaves`() {
    val queue = listOf(steering, plain)
    assertEquals(plain, queue.nextToSend())
    assertNull(listOf(steering).nextToSend())
    assertEquals(listOf(plain), queue.settleSteer("r1", steered = true))
    val refused = queue.settleSteer("r1", steered = false)
    assertEquals(listOf("change course", "next turn"), refused.map { it.content })
    assertEquals(refused.first(), refused.nextToSend())
    assertEquals(queue, queue.settleSteer("other", steered = true))
    assertEquals(queue, queue.settleSteer(null, steered = true))
  }

  @Test fun `steering is offered only for text the server can accept`() {
    assertTrue(plain.canSteer)
    assertFalse(steering.canSteer)
    assertFalse(plain.copy(images = listOf(GajaeImageRef("shot.png"))).canSteer)
  }

  @Test fun `reconnecting asks for unanswered steers by request id`() {
    val frame = ChatReplay().subscribeFrame(linkedSetOf("a", "b")) {
      if (it == "a") listOf(plain, steering).pendingSteers() else emptyList()
    }
    val sessions = frame.getJSONArray("sessions")
    assertEquals("r1", sessions.getJSONObject(0).getJSONArray("pendingSteers").getString(0))
    assertFalse(sessions.getJSONObject(1).has("pendingSteers"))
    val answer = parseWsEvent("""{"kind":"chat_steered","sessionId":"a","steered":false,"reason":"refused","content":"change course","requestId":"r1"}""")
    assertEquals("r1", (answer as GajaeWsEvent.ChatSteered).requestId)
  }
}
