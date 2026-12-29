package com.gajae.mobile

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneControlServiceTest {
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
