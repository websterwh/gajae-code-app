package com.gajae.mobile

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class ImagePasteTest {
  @Test
  fun readsAWholeImageUpToTheLimit() {
    val image = ByteArray(150_000) { (it % 251).toByte() }
    assertArrayEquals(image, ImagePaste.readLimited(image.inputStream(), image.size))
  }

  @Test
  fun refusesAnOversizedOrEmptyImage() {
    assertThrows(IllegalStateException::class.java) { ImagePaste.readLimited(ByteArray(11).inputStream(), 10) }
    assertThrows(IllegalStateException::class.java) { ImagePaste.readLimited(ByteArray(0).inputStream(), 10) }
  }
}
