package com.gajae.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneControlServiceTest {
  @Test
  fun `only active driving actions have a bubble step, even in a mixed run`() {
    val run = PhoneRun()
    run.approved = true
    for ((index, action) in listOf("open", "tap", "swipe", "back", "home", "type").withIndex()) {
      for (passive in listOf("screen", "shell")) {
        run.start(passive)
        assertTrue(run.running)
        assertNull(run.drivingStep)
        run.finish()
      }
      run.start(action)
      assertEquals(index + 1, run.drivingStep)
      run.finish()
      assertNull(run.drivingStep)
      assertTrue(run.approved)
      assertTrue(run.running)
    }
  }

  private fun listed(enabled: String?) =
    PhoneControlService.isListed(enabled, "com.gajae.mobile", "com.gajae.mobile.PhoneControlService")

  @Test
  fun `an app update keeps the service listed, in either form`() {
    assertTrue(listed("com.gajae.mobile/com.gajae.mobile.PhoneControlService"))
    assertTrue(listed("com.other/.Reader:com.gajae.mobile/.PhoneControlService"))
  }

  @Test
  fun `a service the user turned off is not listed`() {
    assertFalse(listed(null))
    assertFalse(listed(""))
    assertFalse(listed("com.other/.PhoneControlService:com.gajae.mobile/.Other"))
  }
}
