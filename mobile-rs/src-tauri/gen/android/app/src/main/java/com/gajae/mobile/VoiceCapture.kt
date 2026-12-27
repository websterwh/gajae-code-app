package com.gajae.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.util.Base64
import app.tauri.plugin.PluginManager
import kotlin.concurrent.thread
import org.json.JSONObject

private const val SAMPLE_RATE = 16_000
/** 50 ms of 16-bit mono. */
private const val CHUNK_BYTES = SAMPLE_RATE / 20 * 2

/**
 * Records the microphone for the page: a WebView offers getUserMedia to secure
 * origins only, and a server may be plain HTTP. Call it on the main thread.
 */
class VoiceCapture(private val activity: Activity) {
  private class Session(val id: String, val send: (JSONObject) -> Unit) {
    @Volatile var active = true
    /** False while Android asks for the permission. */
    var recording = false
  }

  private val main = Handler(Looper.getMainLooper())
  private var current: Session? = null

  fun start(id: String, send: (JSONObject) -> Unit, succeed: () -> Unit, fail: (String) -> Unit) {
    stop()
    val session = Session(id, send)
    current = session
    if (granted()) {
      record(session, succeed, fail)
      return
    }
    PluginManager.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO)) {
      when {
        !session.active -> fail(STOPPED)
        granted() -> record(session, succeed, fail)
        else -> {
          stop(id)
          fail("microphone-denied")
        }
      }
    }
  }

  /** Ends the capture with this id, or any capture. */
  fun stop(id: String? = null) {
    val session = current ?: return
    if (id != null && id != session.id) return
    current = null
    session.active = false
    session.send(event(session, "voice.end"))
  }

  /** The permission dialog pauses the activity too; a capture waiting for it goes on. */
  fun pause() {
    if (current?.recording == true) stop()
  }

  private fun granted() =
    activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

  private fun event(session: Session, name: String) =
    JSONObject().put("event", name).put("capture", session.id)

  private fun record(session: Session, succeed: () -> Unit, fail: (String) -> Unit) {
    session.recording = true
    thread(name = "voice-capture") {
      val recorder = try {
        open()
      } catch (error: Exception) {
        main.post {
          stop(session.id)
          fail(error.message ?: error.javaClass.simpleName)
        }
        return@thread
      }
      try {
        main.post { if (session.active) succeed() else fail(STOPPED) }
        val chunk = ByteArray(CHUNK_BYTES)
        while (session.active) {
          val size = recorder.read(chunk, 0, chunk.size)
          if (size <= 0) break
          val data = Base64.encodeToString(chunk, 0, size, Base64.NO_WRAP)
          main.post { if (session.active) session.send(event(session, "voice.audio").put("data", data)) }
        }
      } finally {
        recorder.release()
        main.post { stop(session.id) }
      }
    }
  }

  @SuppressLint("MissingPermission")
  private fun open(): AudioRecord {
    val channel = AudioFormat.CHANNEL_IN_MONO
    val encoding = AudioFormat.ENCODING_PCM_16BIT
    val buffer = maxOf(AudioRecord.getMinBufferSize(SAMPLE_RATE, channel, encoding), CHUNK_BYTES * 8)
    val recorder =
      AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, channel, encoding, buffer)
    try {
      check(recorder.state == AudioRecord.STATE_INITIALIZED) { UNAVAILABLE }
      recorder.startRecording()
      // Another app, such as a call, can hold the microphone.
      check(recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) { UNAVAILABLE }
    } catch (error: Exception) {
      recorder.release()
      throw error
    }
    return recorder
  }

  private companion object {
    const val STOPPED = "Recording was stopped."
    const val UNAVAILABLE = "Could not open the microphone."
  }
}
