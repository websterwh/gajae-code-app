package com.gajae.mobile

import android.content.Context
import android.net.Uri
import android.util.Base64
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.core.view.inputmethod.EditorInfoCompat
import androidx.core.view.inputmethod.InputConnectionCompat
import androidx.core.view.inputmethod.InputContentInfoCompat
import java.io.ByteArrayOutputStream
import java.io.InputStream
import org.json.JSONObject

private const val MAX_BYTES = 20 * 1024 * 1024

/**
 * Images inserted from the keyboard, such as its clipboard row. Android WebView
 * tells keyboards that it accepts text only, so they refuse without this.
 */
object ImagePaste {
  /** Takes an image for the open page; false when no page can receive it. */
  fun interface Handler {
    fun paste(content: InputContentInfoCompat): Boolean
  }

  /** Called by RustWebView; see mobile-rs/.cargo/config.toml. */
  @JvmStatic
  fun connect(view: WebView, connection: InputConnection?, editor: EditorInfo): InputConnection? {
    if (connection == null) return null
    val handler = view.getTag(R.id.image_paste_handler) as? Handler ?: return connection
    EditorInfoCompat.setContentMimeTypes(editor, EditorInfoCompat.getContentMimeTypes(editor) + "image/*")
    return InputConnectionCompat.createWrapper(connection, editor) { content, flags, _ ->
      if (!content.description.hasMimeType("image/*")) return@createWrapper false
      val permission = InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION
      val granted = flags and permission != 0
      if (granted && runCatching { content.requestPermission() }.isFailure) return@createWrapper false
      val accepted = handler.paste(content)
      if (!accepted && granted) content.releasePermission()
      accepted
    }
  }

  /** The `paste.image` event for the page. Reads the image, so not on the main thread. */
  fun event(context: Context, uri: Uri, fallbackMime: String, capture: String): String {
    require(uri.scheme == "content" && !uri.authority.isNullOrBlank())
    require(uri.authority!!.substringAfterLast('@') != "${context.packageName}.fileprovider")
    val resolver = context.contentResolver
    val mime = resolver.getType(uri) ?: fallbackMime
    require(mime.startsWith("image/"))
    val bytes = checkNotNull(resolver.openInputStream(uri)).use { readLimited(it, MAX_BYTES) }
    val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "png"
    return JSONObject()
      .put("event", "paste.image")
      .put("capture", capture)
      .put("name", "pasted-image.$extension")
      .put("mime", mime)
      .put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
      .toString()
  }

  internal fun readLimited(input: InputStream, limit: Int): ByteArray {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(64 * 1024)
    while (true) {
      val count = input.read(buffer)
      if (count < 0) break
      check(output.size() + count <= limit) { "The image is too large." }
      output.write(buffer, 0, count)
    }
    check(output.size() > 0) { "The image is empty." }
    return output.toByteArray()
  }
}
