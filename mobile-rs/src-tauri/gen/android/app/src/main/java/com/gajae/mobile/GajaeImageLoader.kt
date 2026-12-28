package com.gajae.mobile

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * In-memory LRU image cache backed by the authenticated GajaeApiClient OkHttp
 * stack (so cookies and pinned self-signed certificates work automatically).
 */
object GajaeImageCache {
  private val cache = object : LruCache<String, Bitmap>(24 * 1024 * 1024) {
    override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
  }

  fun get(key: String): Bitmap? = cache.get(key)
  fun put(key: String, bitmap: Bitmap) {
    cache.put(key, bitmap)
  }
}

@Composable
internal fun GajaeRemoteImage(
  image: GajaeImageRef,
  serverOrigin: String,
  api: GajaeApiClient?,
  onClick: (Bitmap) -> Unit,
  modifier: Modifier = Modifier,
) {
  val palette = GajaeTheme.palette
  val filename = remember(image.path) { assetFilenameFromPath(image.path) }
  val url = remember(filename, serverOrigin) {
    filename?.let { "$serverOrigin/api/assets/images/${URLEncoder.encode(it, "UTF-8")}" }
  }
  var bitmap by remember(url) { mutableStateOf(url?.let(GajaeImageCache::get)) }
  var failed by remember(url) { mutableStateOf(false) }

  LaunchedEffect(url, api) {
    if (url == null || api == null || bitmap != null) return@LaunchedEffect
    failed = false
    val loaded = withContext(Dispatchers.IO) {
      runCatching {
        val req = api.requestBuilder(url).get().build()
        api.httpClient.newCall(req).execute().use { resp ->
          if (!resp.isSuccessful) return@use null
          val bytes = resp.body?.bytes() ?: return@use null
          BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.also {
            GajaeImageCache.put(url, it)
          }
        }
      }.getOrNull()
    }
    if (loaded != null) bitmap = loaded else failed = true
  }

  val bmp = bitmap
  when {
    bmp != null -> {
      Image(
        bitmap = bmp.asImageBitmap(),
        contentDescription = image.name ?: "Image attachment",
        contentScale = ContentScale.Crop,
        modifier = modifier
          .widthIn(max = 260.dp)
          .heightIn(max = 220.dp)
          .clip(RoundedCornerShape(10.dp))
          .clickable { onClick(bmp) },
      )
    }
    failed -> {
      Surface(
        shape = RoundedCornerShape(8.dp),
        color = palette.muted,
        modifier = modifier,
      ) {
        Text(
          text = image.name ?: filename ?: "Image unavailable",
          color = palette.mutedForeground,
          fontSize = 11.sp,
          modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
        )
      }
    }
    else -> {
      Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
          .size(120.dp, 84.dp)
          .clip(RoundedCornerShape(10.dp))
          .background(palette.muted),
      ) {
        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = palette.primary)
      }
    }
  }
}

@Composable
internal fun ImageLightboxDialog(
  bitmap: Bitmap,
  onDismiss: () -> Unit,
) {
  var scale by remember { mutableFloatStateOf(1f) }
  var offsetX by remember { mutableFloatStateOf(0f) }
  var offsetY by remember { mutableFloatStateOf(0f) }

  Dialog(
    onDismissRequest = onDismiss,
    properties = DialogProperties(usePlatformDefaultWidth = false),
  ) {
    Box(
      modifier = Modifier
        .fillMaxSize()
        .background(Color.Black.copy(alpha = 0.94f))
        .pointerInput(Unit) {
          detectTransformGestures { _, pan, zoom, _ ->
            scale = (scale * zoom).coerceIn(1f, 5f)
            if (scale > 1f) {
              offsetX += pan.x
              offsetY += pan.y
            } else {
              offsetX = 0f
              offsetY = 0f
            }
          }
        },
    ) {
      Image(
        bitmap = bitmap.asImageBitmap(),
        contentDescription = "Full size image",
        contentScale = ContentScale.Fit,
        modifier = Modifier
          .fillMaxSize()
          .graphicsLayer(
            scaleX = scale,
            scaleY = scale,
            translationX = offsetX,
            translationY = offsetY,
          ),
      )
      TextButton(
        onClick = onDismiss,
        modifier = Modifier
          .align(Alignment.TopEnd)
          .padding(16.dp),
      ) {
        Text("Close", color = Color.White, fontSize = 15.sp)
      }
    }
  }
}
