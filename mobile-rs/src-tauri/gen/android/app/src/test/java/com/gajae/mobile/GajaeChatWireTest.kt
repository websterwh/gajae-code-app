package com.gajae.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GajaeChatWireTest {
  @Test fun `goal commands bind to the authorized project and snapshot`() {
    val get = goalFrame("s", "p", "r", "get")
    assertEquals("chat.goal", get.getString("type"))
    assertEquals("get", get.getString("operation"))
    assertFalse(get.has("op"))
    assertFalse(get.has("goalId"))
    assertFalse(get.has("runId"))
    val reply = parseWsEvent("""{"kind":"chat_goal","sessionId":"s","requestId":"r","result":{
      "supported":true,"canControl":true,"runId":"run","resumeRequired":false,
      "goal":{"id":"goal","status":"active","objective":"Fix it"}}}""") as GajaeWsEvent.ChatGoal
    val snapshot = requireNotNull(reply.snapshot)
    assertEquals("Fix it", snapshot.objective)
    for (op in listOf("pause", "resume", "complete", "drop")) {
      val frame = goalFrame(reply.sessionId, "p", "r2", op, snapshot)
      assertEquals("s", frame.getString("sessionId"))
      assertEquals("p", frame.getString("projectId"))
      assertEquals("r2", frame.getString("requestId"))
      assertEquals(op, frame.getString("operation"))
      assertEquals("run", frame.getString("runId"))
      assertEquals("goal", frame.getString("goalId"))
      assertFalse(frame.has("objective"))
    }
    assertTrue(runCatching { goalFrame("s", "p", "x", "pause", snapshot.copy(canControl = false)) }.isFailure)
  }

  @Test fun `idle goal creation sends explicit null ids and accepts started or error replies`() {
    val reply = parseWsEvent("""{"kind":"chat_goal","sessionId":"s","requestId":"r","result":{
      "supported":true,"canControl":true,"runId":null,"goal":null,"resumeRequired":false}}""") as GajaeWsEvent.ChatGoal
    val frame = goalFrame("s", "p", "r2", "create", reply.snapshot, "  Ship it  ")
    assertTrue(frame.has("goalId") && frame.isNull("goalId"))
    assertTrue(frame.has("runId") && frame.isNull("runId"))
    assertEquals("Ship it", frame.getString("objective"))
    val started = parseWsEvent("""{"kind":"chat_goal","sessionId":"s","requestId":"r2","result":{"started":true}}""") as GajaeWsEvent.ChatGoal
    assertTrue(started.started)
    assertNull(started.snapshot)
    val error = parseWsEvent("""{"kind":"chat_goal","sessionId":"s","requestId":"r3","error":"Run changed"}""") as GajaeWsEvent.ChatGoal
    assertEquals("Run changed", error.error)
  }

  @Test fun `only received sequence numbers advance session-scoped subscriptions`() {
    val replay = ChatReplay()
    fun cursor(id: String) = replay.subscribeFrame(setOf(id)).getJSONArray("sessions").getJSONObject(0)
    fun ack(generation: String) = parseWsEvent("""{"kind":"chat_subscribed","sessionId":"s","replayGeneration":"$generation","lastSeq":99,"isProcessing":true}""", replay)
    fun delta(generation: String, seq: Int) = parseWsEvent("""{"kind":"stream_delta","sessionId":"s","replayGeneration":"$generation","seq":$seq,"content":"word"}""", replay)
    assertTrue(ack("one") is GajaeWsEvent.ChatSubscribed)
    assertEquals(0L, cursor("s").getLong("lastSeq"))
    assertTrue(delta("one", 2) is GajaeWsEvent.StreamDelta)
    assertNull(delta("one", 2))
    assertNull(delta("one", 1))
    ack("one")
    assertEquals(2L, cursor("s").getLong("lastSeq"))
    assertEquals("one", cursor("s").getString("replayGeneration"))
    assertEquals(0L, cursor("other").getLong("lastSeq"))
    assertTrue((ack("two") as GajaeWsEvent.ChatSubscribed).resetReplay)
    assertTrue(delta("two", 1) is GajaeWsEvent.StreamDelta)
    assertNull(ack("one"))
    assertNull(delta("one", 3))
    assertEquals(1L, cursor("s").getLong("lastSeq"))
    val idle = parseWsEvent("""{"kind":"chat_subscribed","sessionId":"s","replayGeneration":null,"lastSeq":0}""", replay)
    assertTrue((idle as GajaeWsEvent.ChatSubscribed).resetReplay)
    assertTrue(cursor("s").isNull("replayGeneration"))
    assertNull(delta("two", 2))
  }

  @Test fun `only persisted user text parts expose their SDK entry id`() {
    val part = """{"kind":"text","role":"user","id":"original:entry:12:text","sessionId":"s","content":"prompt"}"""
    val history = parseMessages("s", """{"messages":[$part,
      {"kind":"text","role":"assistant","id":"reply:0:text","content":"response"},
      {"kind":"text","role":"user","id":"optimistic","content":"draft"}]}""")
    assertEquals(listOf("original:entry", null, null), history.map { it.entryId })
    assertNull((parseWsEvent(part) as GajaeWsEvent.Message).message.entryId)
  }

  @Test fun `folded tools preserve input output images error and server or local truncation`() {
    val messages = parseMessages("s", """{"messages":[
      {"kind":"tool_use","toolId":"call","toolInput":{"command":"pwd"},"toolResultTruncated":true,
       "toolResult":{"content":[{"text":"failed"}],"isError":true,"images":[{"path":"shot.png"}]}},
      {"kind":"tool_use","toolResult":{"content":"${"x".repeat(8_001)}"}},
      {"kind":"tool_use"},
      {"kind":"tool_result","toolResultTruncated":true,"content":"preview"}]}""")
    val first = messages.first()
    assertEquals("call", first.toolId)
    assertTrue(first.content.contains("pwd"))
    assertEquals("failed", first.toolResultContent)
    assertEquals("shot.png", first.images.single().path)
    assertTrue(first.isError && first.truncated)
    assertEquals(8_000, messages[1].toolResultContent?.length)
    assertTrue(messages[1].truncated)
    assertNull(messages[2].toolResultContent)
    assertTrue(messages[3].truncated)
  }
}
