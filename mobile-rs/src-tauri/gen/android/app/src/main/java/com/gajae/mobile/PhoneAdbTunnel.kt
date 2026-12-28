package com.gajae.mobile

import android.util.Base64
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import org.json.JSONObject

private const val LOOPBACK_HOST = "127.0.0.1"
private const val DEFAULT_TARGET_PORT = 5555
private const val CONNECT_TIMEOUT_MS = 5_000
private const val READ_BUFFER_BYTES = 32 * 1024

/**
 * Multiplexes loopback-only TCP streams over the authenticated /phone WebSocket
 * so standard `adb` commands on the server can reach local `adbd` without a VPN.
 * Strictly restricted to 127.0.0.1 so remote frames cannot reach other LAN hosts.
 */
object PhoneAdbTunnel {
  private class Stream(val socket: Socket, val writer: ExecutorService)

  private val streams = ConcurrentHashMap<String, Stream>()
  private val connector: ExecutorService = Executors.newCachedThreadPool()

  fun open(streamId: String, port: Int, send: (JSONObject) -> Unit) {
    if (streamId.isBlank()) return
    val targetPort = if (port in 1..65535) port else DEFAULT_TARGET_PORT
    close(streamId, notify = false, send = send)

    connector.execute {
      var socket: Socket? = null
      try {
        val client = Socket()
        socket = client
        client.tcpNoDelay = true
        client.connect(InetSocketAddress(LOOPBACK_HOST, targetPort), CONNECT_TIMEOUT_MS)

        val writer = Executors.newSingleThreadExecutor()
        val stream = Stream(client, writer)
        streams[streamId] = stream
        send(JSONObject().put("type", "adb.opened").put("streamId", streamId))

        val input = client.getInputStream()
        val buffer = ByteArray(READ_BUFFER_BYTES)
        while (!client.isClosed) {
          val read = input.read(buffer)
          if (read <= 0) break
          val encoded = Base64.encodeToString(buffer, 0, read, Base64.NO_WRAP)
          send(
            JSONObject()
              .put("type", "adb.data")
              .put("streamId", streamId)
              .put("data", encoded)
          )
        }
        close(streamId, notify = true, send = send)
      } catch (error: IOException) {
        runCatching { socket?.close() }
        streams.remove(streamId)?.writer?.shutdownNow()
        send(
          JSONObject()
            .put("type", "adb.error")
            .put("streamId", streamId)
            .put("error", error.message ?: "Could not connect to $LOOPBACK_HOST:$targetPort")
        )
      }
    }
  }

  fun write(streamId: String, base64Data: String, send: (JSONObject) -> Unit) {
    val stream = streams[streamId] ?: return
    val bytes = try {
      Base64.decode(base64Data, Base64.DEFAULT)
    } catch (_: IllegalArgumentException) {
      close(streamId, notify = true, send = send)
      return
    }
    if (bytes.isEmpty()) return
    stream.writer.execute {
      try {
        val output = stream.socket.getOutputStream()
        output.write(bytes)
        output.flush()
      } catch (_: IOException) {
        close(streamId, notify = true, send = send)
      }
    }
  }

  fun close(streamId: String, notify: Boolean = false, send: ((JSONObject) -> Unit)? = null) {
    val removed = streams.remove(streamId) ?: return
    removed.writer.shutdownNow()
    runCatching { removed.socket.close() }
    if (notify && send != null) {
      send(JSONObject().put("type", "adb.close").put("streamId", streamId))
    }
  }

  fun closeAll() {
    val keys = streams.keys.toList()
    for (id in keys) {
      close(id, notify = false)
    }
  }
}
