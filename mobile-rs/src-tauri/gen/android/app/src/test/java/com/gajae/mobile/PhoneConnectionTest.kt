package com.gajae.mobile

import com.gajae.mobile.PhoneConnection.Timer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakePhone : PhoneConnection.Port {
  var time = 1_000_000L
  var unlocked = true
  var watching = false
  val log = mutableListOf<String>()
  val timers = mutableMapOf<Timer, Long>()
  val connection = PhoneConnection(this)

  override fun now() = time
  override fun usable() = unlocked
  override fun open() { log += "open" }
  override fun close(code: Int) { log += "close $code" }
  override fun watchScreen(on: Boolean) { watching = on }
  override fun schedule(timer: Timer, delayMs: Long) { timers[timer] = time + delayMs }
  override fun cancel(timer: Timer) { timers.remove(timer) }

  fun pass(ms: Long) {
    val end = time + ms
    while (true) {
      val (timer, at) = timers.minByOrNull { it.value }?.takeIf { it.value <= end } ?: break
      time = maxOf(time, at)
      timers.remove(timer)
      connection.expired(timer)
    }
    time = end
  }

  fun lock() { unlocked = false; connection.screenChanged() }
  fun unlock() { unlocked = true; connection.screenChanged() }

  fun assertAsleep() {
    assertEquals(emptyMap<Timer, Long>(), timers)
    assertFalse(watching)
  }
}

class PhoneConnectionTest {
  private val phone = FakePhone()
  private val connection = phone.connection

  @Test fun `arming with push holds nothing until a wake`() {
    connection.arm(onDemand = true)
    phone.lock()
    phone.unlock()
    assertEquals(emptyList<String>(), phone.log)
    phone.assertAsleep()
    connection.wake()
    assertEquals(listOf("open"), phone.log)
    assertTrue(phone.watching)
  }

  @Test fun `a release closes and the next wake connects again`() {
    connection.arm(onDemand = true)
    connection.wake()
    connection.opened()
    connection.released()
    phone.assertAsleep()
    phone.unlock()
    connection.wake()
    assertEquals(listOf("open", "close 1000", "open"), phone.log)
  }

  @Test fun `five minutes without an action close the connection`() {
    connection.arm(onDemand = true)
    connection.wake()
    connection.opened()
    phone.pass(4 * 60_000L)
    connection.action()
    phone.pass(4 * 60_000L)
    assertEquals(listOf("open"), phone.log)
    phone.pass(60_000L)
    assertEquals(listOf("open", "close 1000"), phone.log)
    phone.assertAsleep()
  }

  @Test fun `a locked phone reports the lock and connects when unlocked in time`() {
    phone.unlocked = false
    connection.arm(onDemand = true)
    connection.wake()
    connection.opened()
    assertEquals(listOf("open", "close 4001"), phone.log)
    phone.pass(119_000L)
    phone.unlock()
    assertEquals(listOf("open", "close 4001", "open"), phone.log)
  }

  @Test fun `unlocking later than two minutes after the wake does not connect`() {
    phone.unlocked = false
    connection.arm(onDemand = true)
    connection.wake()
    connection.opened()
    phone.pass(120_000L)
    phone.assertAsleep()
    phone.unlock()
    assertEquals(listOf("open", "close 4001"), phone.log)
  }

  @Test fun `an expired wake is noticed although timers stood still while asleep`() {
    phone.unlocked = false
    connection.arm(onDemand = true)
    connection.wake()
    connection.opened()
    phone.time += 60 * 60_000L
    phone.unlock()
    assertEquals(listOf("open", "close 4001"), phone.log)
    phone.assertAsleep()
  }

  @Test fun `locking during use closes after ten seconds and waits for a new wake`() {
    connection.arm(onDemand = true)
    connection.wake()
    connection.opened()
    phone.pass(3 * 60_000L)
    phone.lock()
    phone.pass(9_000L)
    assertEquals(listOf("open"), phone.log)
    phone.pass(1_000L)
    assertEquals(listOf("open", "close 4001"), phone.log)
    phone.assertAsleep()
  }

  @Test fun `a screen turned straight back on keeps the connection`() {
    connection.arm(onDemand = true)
    connection.wake()
    connection.opened()
    phone.lock()
    phone.pass(5_000L)
    phone.unlock()
    phone.pass(60_000L)
    assertEquals(listOf("open"), phone.log)
  }

  @Test fun `a wake that started the process connects once armed`() {
    connection.wake()
    assertEquals(emptyList<String>(), phone.log)
    phone.pass(3_000L)
    connection.arm(onDemand = true)
    assertEquals(listOf("open"), phone.log)
  }

  @Test fun `a lost connection is retried with growing delays only while needed`() {
    connection.arm(onDemand = true)
    connection.wake()
    connection.lost()
    phone.pass(1_000L)
    connection.lost()
    phone.pass(1_999L)
    assertEquals(listOf("open", "open"), phone.log)
    phone.pass(1L)
    assertEquals(3, phone.log.size)
    connection.lost()
    phone.pass(5 * 60_000L)
    phone.assertAsleep()
  }

  @Test fun `a wake replaces a connection the server no longer has`() {
    connection.arm(onDemand = true)
    connection.wake()
    connection.opened()
    connection.wake()
    assertEquals(listOf("open"), phone.log)
    phone.pass(31_000L)
    connection.wake()
    assertEquals(listOf("open", "close 1000", "open"), phone.log)
  }

  @Test fun `without push the phone stays connected and returns after an unlock`() {
    connection.arm(onDemand = false)
    connection.opened()
    phone.pass(60 * 60_000L)
    connection.released()
    assertEquals(listOf("open"), phone.log)
    phone.lock()
    phone.pass(60 * 60_000L)
    assertEquals(listOf("open", "close 4001"), phone.log)
    assertEquals(emptyMap<Timer, Long>(), phone.timers)
    phone.unlock()
    assertEquals(listOf("open", "close 4001", "open"), phone.log)
  }

  @Test fun `a new subscription lets go and a lost one connects`() {
    connection.arm(onDemand = false)
    connection.opened()
    connection.setOnDemand(true)
    phone.pass(5 * 60_000L)
    phone.assertAsleep()
    connection.setOnDemand(false)
    assertEquals(listOf("open", "close 1000", "open"), phone.log)
    phone.pass(60 * 60_000L)
    assertEquals(3, phone.log.size)
  }

  @Test fun `nothing connects after disarming`() {
    connection.arm(onDemand = true)
    connection.wake()
    connection.disarm()
    phone.assertAsleep()
    connection.wake()
    connection.setOnDemand(false)
    phone.unlock()
    phone.pass(60 * 60_000L)
    assertEquals(listOf("open", "close 1000"), phone.log)
  }
}
