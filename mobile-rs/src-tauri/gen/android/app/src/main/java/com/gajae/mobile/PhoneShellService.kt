package com.gajae.mobile

import android.content.ComponentName
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.system.exitProcess
import org.json.JSONObject

private const val MAX_OUTPUT_BYTES = 48 * 1024
// Android may freeze the app before it stops this process, so it also stops itself.
private const val IDLE_EXIT_MS = 60_000L
private const val SETTINGS_TIMEOUT_MS = 5_000L
private const val INSTALL_TIMEOUT_MS = 120_000L
private const val MAX_APK_BYTES = 150L * 1024L * 1024L
private const val ENABLED_SERVICES = "enabled_accessibility_services"
private const val MARK = "GAJAE_COMMAND"
private val NOTHING = File("/dev/null")

/**
 * Runs in its own process as the shell user. Shizuku creates it by name through
 * the constructor without arguments, so R8 must keep both (proguard-rules.pro).
 * [PhoneShell] starts and stops it.
 */
class PhoneShellService : IPhoneShell.Stub() {
  private val executions = ConcurrentHashMap<String, Execution>()
  private val main = Handler(Looper.getMainLooper())
  private val idle = Runnable { exitProcess(0) }
  private var running = 0

  init {
    main.postDelayed(idle, IDLE_EXIT_MS)
    // Also covers Shizuku itself stopping, which exits this process.
    Runtime.getRuntime().addShutdownHook(Thread { executions.values.forEach { it.stop() } })
  }

  override fun run(id: String, command: String, timeoutMs: Long): String {
    val reply = try {
      val outcome = execute(id, listOf("/system/bin/sh", "-c", command), timeoutMs, mergeErrors = true)
      when (outcome) {
        is Outcome.Exited -> JSONObject().put("ok", true).put(
          "result",
          JSONObject()
            .put("exitCode", outcome.code)
            .put("output", outcome.output)
            .put("truncated", outcome.truncated)
        )
        Outcome.TimedOut -> failure("The command was stopped after $timeoutMs ms.")
        Outcome.Stopped -> failure("The command was cancelled.")
      }
    } catch (error: IOException) {
      failure("The command could not start: ${error.message}")
    }
    return reply.toString()
  }

  /** The cancellation can overtake the command, so it may be the one to create the entry. */
  override fun cancel(id: String) {
    executions.getOrPut(id) { Execution() }.stop()
  }

  override fun enableAccessibility(component: String, userId: Int): Boolean {
    val wanted = ComponentName.unflattenFromString(component) ?: return false
    val user = userId.toString()
    val current = settings("get", "--user", user, "secure", ENABLED_SERVICES) ?: return false
    // An unset value is printed as "null".
    val services = current.trim().split(':').filter { it.isNotBlank() && it != "null" }
    if (services.none { ComponentName.unflattenFromString(it) == wanted }) {
      val value = (services + component).joinToString(":")
      settings("put", "--user", user, "secure", ENABLED_SERVICES, value) ?: return false
    }
    return settings("put", "--user", user, "secure", "accessibility_enabled", "1") != null
  }

  override fun installApk(apk: ParcelFileDescriptor, sizeBytes: Long, userId: Int): String {
    if (sizeBytes <= 0L || sizeBytes > MAX_APK_BYTES) {
      runCatching { apk.close() }
      return failure("Invalid APK size.").toString()
    }
    var sessionId: String? = null
    try {
      ParcelFileDescriptor.AutoCloseInputStream(apk).use { input ->
        val created = packageCmd("install-create", "-r", "--user", userId.toString(), "-S", sizeBytes.toString())
        if (created.code != 0) {
          return failure(created.output.trim().ifEmpty { "Could not create install session." }).toString()
        }
        sessionId = UpdateLogic.parseInstallSessionId(created.output)
          ?: return failure("Could not read install session id: ${created.output.trim()}").toString()

        val written = packageWrite(sessionId!!, sizeBytes, input)
        if (written.code != 0) {
          packageCmd("install-abandon", sessionId!!)
          sessionId = null
          return failure(written.output.trim().ifEmpty { "Could not write APK to install session." }).toString()
        }

        val committed = packageCmd("install-commit", sessionId!!)
        if (committed.code != 0) {
          packageCmd("install-abandon", sessionId!!)
          sessionId = null
          return failure(committed.output.trim().ifEmpty { "Package installation failed." }).toString()
        }
        sessionId = null
        return JSONObject().put("ok", true).toString()
      }
    } catch (error: Exception) {
      sessionId?.let { runCatching { packageCmd("install-abandon", it) } }
      return failure(error.message ?: "Shizuku installation failed.").toString()
    }
  }

  private fun packageCmd(vararg arguments: String): Outcome.Exited {
    val command = listOf("/system/bin/cmd", "package") + arguments
    val outcome = execute(UUID.randomUUID().toString(), command, INSTALL_TIMEOUT_MS, mergeErrors = true)
    return when (outcome) {
      is Outcome.Exited -> outcome
      Outcome.TimedOut -> Outcome.Exited(1, "Package installer timed out.", truncated = false)
      Outcome.Stopped -> Outcome.Exited(1, "Package installation was cancelled.", truncated = false)
    }
  }

  private fun packageWrite(sessionId: String, sizeBytes: Long, input: InputStream): Outcome.Exited {
    val command = listOf("/system/bin/cmd", "package", "install-write", "-S", sizeBytes.toString(), sessionId, "base", "-")
    val builder = ProcessBuilder(command).redirectErrorStream(true)
    builder.environment().remove("CLASSPATH")
    val process = builder.start()
    val output = Output(process.inputStream)
    val writer = thread(name = "apk-write") {
      try {
        process.outputStream.use { out -> input.copyTo(out, bufferSize = 32 * 1024) }
      } catch (_: IOException) {
        // Process exited early; its output carries the reason.
      }
    }
    val exited = try {
      process.waitFor(INSTALL_TIMEOUT_MS, TimeUnit.MILLISECONDS)
    } finally {
      if (process.isAlive) process.destroyForcibly()
      writer.join(2_000)
    }
    output.finish()
    return if (exited) {
      Outcome.Exited(process.exitValue(), output.text(), output.truncated)
    } else {
      Outcome.Exited(1, "Timed out writing APK to install session.", truncated = false)
    }
  }

  override fun destroy() {
    exitProcess(0)
  }

  /** Arguments go to the program directly; no shell parses them. */
  private fun settings(vararg arguments: String): String? {
    val command = listOf("/system/bin/cmd", "settings") + arguments
    val outcome = try {
      execute(UUID.randomUUID().toString(), command, SETTINGS_TIMEOUT_MS, mergeErrors = false)
    } catch (_: IOException) {
      return null
    }
    // Writing back a truncated list would switch off other services.
    return (outcome as? Outcome.Exited)?.takeIf { it.code == 0 && !it.truncated }?.output
  }

  private fun execute(id: String, command: List<String>, timeoutMs: Long, mergeErrors: Boolean): Outcome {
    val execution = executions.getOrPut(id) { Execution() }
    synchronized(idle) {
      running++
      main.removeCallbacks(idle)
    }
    try {
      return execution.run(command, timeoutMs, mergeErrors)
    } finally {
      executions.remove(id)
      synchronized(idle) {
        if (--running == 0) main.postDelayed(idle, IDLE_EXIT_MS)
      }
    }
  }

  private fun failure(error: String) = JSONObject().put("ok", false).put("error", error)
}

private sealed interface Outcome {
  class Exited(val code: Int, val output: String, val truncated: Boolean) : Outcome
  object TimedOut : Outcome
  object Stopped : Outcome
}

private class Execution {
  // Every descendant inherits this variable, even one that left the process group.
  private val token = UUID.randomUUID().toString()
  private var process: Process? = null
  private var stopped = false

  fun run(command: List<String>, timeoutMs: Long, mergeErrors: Boolean): Outcome {
    val started = synchronized(this) {
      if (stopped) return Outcome.Stopped
      start(command, mergeErrors).also { process = it }
    }
    val output = Output(started.inputStream)
    val exited = try {
      started.waitFor(timeoutMs, TimeUnit.MILLISECONDS)
    } finally {
      // Also after a normal exit: background children would run on unnoticed and hold the pipe open.
      kill(started)
    }
    output.finish()
    return when {
      synchronized(this) { stopped } -> Outcome.Stopped
      !exited -> Outcome.TimedOut
      else -> Outcome.Exited(started.exitValue(), output.text(), output.truncated)
    }
  }

  fun stop() {
    val running = synchronized(this) {
      stopped = true
      process
    }
    running?.let(::kill)
  }

  private fun start(command: List<String>, mergeErrors: Boolean): Process {
    val builder = ProcessBuilder(command).redirectInput(NOTHING)
    if (mergeErrors) builder.redirectErrorStream(true) else builder.redirectError(NOTHING)
    // Shizuku's own class path, which would leak into app_process commands.
    builder.environment().remove("CLASSPATH")
    builder.environment()[MARK] = token
    return builder.start()
  }

  /** Repeats because a process can fork between the scan and the signal. */
  private fun kill(root: Process) {
    repeat(50) {
      val found = descendants()
      found.forEach { pid -> runCatching { Os.kill(pid, OsConstants.SIGKILL) } }
      // Covers a first process that changed its environment.
      root.destroyForcibly()
      if (found.isEmpty() && !root.isAlive) return
      Thread.sleep(20)
    }
  }

  private fun descendants(): Set<Int> {
    val pids = File("/proc").list().orEmpty().mapNotNull { it.toIntOrNull() }
    val mark = "$MARK=$token"
    val found = pids.filterTo(mutableSetOf()) { pid ->
      runCatching { File("/proc/$pid/environ").readText(Charsets.ISO_8859_1).contains(mark) }.getOrDefault(false)
    }
    if (found.isEmpty()) return found
    // A child started with a cleared environment is still found through its parent.
    val children = pids.groupBy(::parent)
    val pending = ArrayDeque(found)
    while (pending.isNotEmpty()) {
      children[pending.removeFirst()]?.forEach { if (found.add(it)) pending.add(it) }
    }
    return found
  }

  private fun parent(pid: Int): Int? = runCatching {
    // "pid (name) state ppid ...", where the name may contain spaces and parentheses.
    File("/proc/$pid/stat").readText().substringAfterLast(')').trim().split(' ')[1].toInt()
  }.getOrNull()
}

/** Keeps the start of the stream and drains the rest, so the command never blocks on a full pipe. */
private class Output(private val stream: InputStream) {
  // One byte more than the limit shows whether the cut splits a character.
  private val kept = ByteArray(MAX_OUTPUT_BYTES + 1)
  private var size = 0
  private val reader = thread(isDaemon = true) {
    val chunk = ByteArray(8 * 1024)
    try {
      while (true) {
        val count = stream.read(chunk)
        if (count < 0) break
        synchronized(kept) {
          val room = minOf(count, kept.size - size)
          chunk.copyInto(kept, size, 0, room)
          size += room
        }
      }
    } catch (_: IOException) {
      // The process was killed. What arrived so far still counts.
    }
  }

  val truncated: Boolean get() = synchronized(kept) { size > MAX_OUTPUT_BYTES }

  /**
   * A child of another user (run-as, su) cannot be killed and may keep the pipe
   * open. Closing the stream could then block, so the reader is left behind.
   */
  fun finish() = reader.join(1_000)

  fun text(): String = synchronized(kept) {
    var end = minOf(size, MAX_OUTPUT_BYTES)
    if (size > MAX_OUTPUT_BYTES) {
      // A UTF-8 character has at most three continuation bytes.
      repeat(3) { if (kept[end].toInt() and 0xC0 == 0x80) end-- }
    }
    // One byte per invalid byte keeps binary output within the limit.
    Charsets.UTF_8.newDecoder()
      .onMalformedInput(CodingErrorAction.REPLACE)
      .onUnmappableCharacter(CodingErrorAction.REPLACE)
      .replaceWith("?")
      .decode(ByteBuffer.wrap(kept, 0, end))
      .toString()
  }
}
