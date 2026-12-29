package com.gajae.mobile

import com.gajae.mobile.SessionEvents.Effect
import org.junit.Assert.assertEquals
import org.junit.Test

class SessionEventsTest {
  private var events = SessionEvents(null)

  private fun push(code: String, at: Long? = null, startedAt: Long? = null, session: String = "one") =
    events.handle(session, code, at, startedAt)

  private fun restart() { events = SessionEvents(events.encode()) }

  @Test fun `a late status does not replace the result, also after a restart`() {
    assertEquals(Effect.PROGRESS, push("run.progress", 10, 1))
    assertEquals(Effect.ALERT, push("run.stopped", 30))
    restart()
    assertEquals(Effect.NONE, push("run.progress", 20, 1))
    assertEquals(Effect.NONE, push("run.dismiss", 20))
    assertEquals(Effect.PROGRESS, push("run.progress", 20, 1, session = "two"))
  }

  @Test fun `a new run shows after a result and can be dismissed`() {
    push("run.failed", 30)
    assertEquals(Effect.PROGRESS, push("run.progress", 50, 40))
    assertEquals(Effect.REMOVE, push("run.dismiss", 60))
  }

  @Test fun `a dismissal keeps the result but not an unanswered question`() {
    push("run.stopped", 30)
    assertEquals(Effect.NONE, push("run.dismiss", 40))
    push("permission.required", 50)
    assertEquals(Effect.REMOVE, push("run.dismiss", 60))
  }

  @Test fun `a swiped status stays away for that run only`() {
    push("run.progress", 10, 1)
    events.swiped("one", 1)
    restart()
    assertEquals(Effect.REMOVE, push("run.progress", 20, 1))
    assertEquals(Effect.ALERT, push("permission.required", 30))
    // Removes the answered question without showing the status again.
    assertEquals(Effect.REMOVE, push("run.progress", 40, 1))
    assertEquals(Effect.ALERT, push("run.stopped", 50))
    assertEquals(Effect.PROGRESS, push("run.progress", 70, 60))
  }

  @Test fun `a swipe counts even if the next run starts without a result`() {
    push("run.progress", 10, 1)
    events.swiped("one", 1)
    assertEquals(Effect.PROGRESS, push("run.progress", 70, 60))
  }

  @Test fun `payloads without a time are always handled`() {
    push("run.progress", 100, 1)
    assertEquals(Effect.ALERT, push("run.stopped"))
    assertEquals(Effect.PROGRESS, push("run.progress"))
    assertEquals(Effect.NONE, push("run.progress", 90, 1))
  }

  @Test fun `the store is bounded and forgets the least recent session`() {
    push("run.stopped", 100, session = "old")
    push("run.stopped", 100, session = "kept")
    repeat(198) { push("run.stopped", 100, session = "s$it") }
    push("run.stopped", 101, session = "kept")
    push("run.stopped", 100, session = "new")
    restart()
    assertEquals(200, events.encode().lines().size)
    assertEquals(Effect.NONE, push("run.stopped", 100, session = "kept"))
    assertEquals(Effect.ALERT, push("run.stopped", 1, session = "old"))
  }

  @Test fun `an unreadable store starts empty`() {
    events = SessionEvents("garbage\n\none x y z")
    assertEquals(Effect.ALERT, push("run.stopped", 1))
  }

  @Test fun `the summary counts what Android has not applied yet`() {
    val old = "session:one" to 1
    val other = "session:two" to 0
    assertEquals(2, sessionCount(listOf(other), "session:one" to 0, emptySet()))
    assertEquals(1, sessionCount(listOf(old), "session:one" to 0, setOf(old)))
    assertEquals(1, sessionCount(listOf(old, other), null, setOf(old)))
    assertEquals(0, sessionCount(listOf(old), null, setOf(old)))
    assertEquals(1, sessionCount(listOf(other), other, emptySet()))
  }
}
