package com.gajae.mobile

import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.net.Uri
import android.os.DeadObjectException
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.Process
import java.io.File
import java.util.UUID
import kotlin.concurrent.thread
import org.json.JSONObject
import rikka.shizuku.Shizuku

private const val SHIZUKU = "moe.shizuku.privileged.api"
private const val DOWNLOAD_PAGE = "https://shizuku.rikka.app/download/"
// Older versions keep the service running after the app is gone.
private const val MIN_SHIZUKU_API = 12
private const val PERMISSION_REQUEST = 1
private const val IDLE_MS = 30_000L
private const val BIND_TIMEOUT_MS = 30_000L
private const val REPLY_GRACE_MS = 10_000L
private const val ACCESSIBILITY_TIMEOUT_MS = 15_000L
private const val INSTALL_TIMEOUT_MS = 120_000L

/**
 * Runs commands as the shell user through Shizuku. [PhoneShellService] does the
 * work in its own process, which exists only while it is needed. Everything here
 * runs on the main thread, including the callbacks.
 */
object PhoneShell {
  private val main = Handler(Looper.getMainLooper())
  private val idle = Runnable { release() }
  private val jobs = mutableSetOf<Job<*>>()
  private val permissionCallbacks = mutableListOf<() -> Unit>()
  private var command: Job<*>? = null
  private var binding: Binding? = null

  private val permissionResult = Shizuku.OnRequestPermissionResultListener { code, _ ->
    if (code == PERMISSION_REQUEST) answerPermission()
  }
  private val shizukuStopped = Shizuku.OnBinderDeadListener { answerPermission() }

  fun state(context: Context): String {
    val granted = try {
      if (Shizuku.pingBinder() && !Shizuku.isPreV11() && Shizuku.getVersion() >= MIN_SHIZUKU_API) {
        Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
      } else {
        null
      }
    } catch (_: RuntimeException) {
      // Shizuku stopped between the calls, or has not finished connecting.
      null
    }
    return when {
      granted == true -> "ready"
      granted == false -> "denied"
      context.packageManager.getLaunchIntentForPackage(SHIZUKU) != null -> "stopped"
      else -> "missing"
    }
  }

  fun requestPermission(context: Context, done: (String) -> Unit) {
    val app = context.applicationContext
    val answer = { done(state(app)) }
    if (state(app) != "denied") {
      main.post(answer)
      return
    }
    try {
      if (Shizuku.shouldShowRequestPermissionRationale()) {
        // "Don't ask again": only the Shizuku app can change it now.
        open(context)
        main.post(answer)
        return
      }
      if (permissionCallbacks.isEmpty()) {
        Shizuku.addRequestPermissionResultListener(permissionResult)
        Shizuku.addBinderDeadListener(shizukuStopped)
      }
      permissionCallbacks += answer
      // Asks again even if a request is open: a dismissed dialog may never answer.
      Shizuku.requestPermission(PERMISSION_REQUEST)
    } catch (_: RuntimeException) {
      if (answer in permissionCallbacks) main.post { answerPermission() } else main.post(answer)
    }
  }

  private fun answerPermission() {
    Shizuku.removeRequestPermissionResultListener(permissionResult)
    Shizuku.removeBinderDeadListener(shizukuStopped)
    val waiting = permissionCallbacks.toList()
    permissionCallbacks.clear()
    waiting.forEach { it() }
  }

  fun open(context: Context) {
    val intent = context.packageManager.getLaunchIntentForPackage(SHIZUKU)
      ?: Intent(Intent.ACTION_VIEW, Uri.parse(DOWNLOAD_PAGE))
    try {
      context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: ActivityNotFoundException) {
      // No browser is installed.
    }
  }

  fun run(context: Context, command: String, timeoutMs: Long, done: (JSONObject) -> Unit) {
    if (this.command != null) {
      main.post { done(failure("Another command is still running.")) }
      return
    }
    val id = UUID.randomUUID().toString()
    val job = Job(id, timeoutMs, { it.run(id, command, timeoutMs) }) { result ->
      done(result.fold(::JSONObject) { failure(it.message ?: it.javaClass.simpleName) })
    }
    this.command = job
    submit(context, job)
  }

  fun cancel() {
    val job = command ?: return
    runCatching { binding?.service?.cancel(job.id) }
    finish(job, Result.failure(ShellException("The command was cancelled.")))
  }

  fun enableAccessibility(context: Context, done: (Boolean) -> Unit) {
    val component = ComponentName(context, PhoneControlService::class.java).flattenToShortString()
    val userId = Process.myUid() / 100_000
    val job = Job(UUID.randomUUID().toString(), ACCESSIBILITY_TIMEOUT_MS, {
      it.enableAccessibility(component, userId)
    }) { result -> done(result.getOrDefault(false)) }
    submit(context, job)
  }

  fun installApk(context: Context, apkFile: File, done: (Result<Unit>) -> Unit) {
    val descriptor = try {
      ParcelFileDescriptor.open(apkFile, ParcelFileDescriptor.MODE_READ_ONLY)
    } catch (error: Exception) {
      main.post { done(Result.failure(error)) }
      return
    }
    val sizeBytes = apkFile.length()
    val userId = Process.myUid() / 100_000
    val job = Job(UUID.randomUUID().toString(), INSTALL_TIMEOUT_MS, { service ->
      service.installApk(descriptor, sizeBytes, userId)
    }) { result ->
      runCatching { descriptor.close() }
      val outcome = result.fold(
        onSuccess = { raw ->
          val reply = runCatching { JSONObject(raw) }.getOrNull()
          if (reply?.optBoolean("ok") == true) {
            Result.success(Unit)
          } else {
            Result.failure(ShellException(reply?.optString("error").orEmpty().ifEmpty { "Shizuku installation failed." }))
          }
        },
        onFailure = { error -> Result.failure(error) }
      )
      done(outcome)
    }
    submit(context, job)
  }

  fun release() = release("The shell connection was closed.")

  private fun release(reason: String) {
    main.removeCallbacks(idle)
    val old = binding ?: return
    binding = null
    main.removeCallbacks(old.expired)
    // The first call stops the service. The second makes the library forget this
    // connection; otherwise the death of the old service would end the next one.
    runCatching { Shizuku.unbindUserService(old.arguments, old, true) }
    runCatching { Shizuku.unbindUserService(old.arguments, old, false) }
    jobs.toList().forEach { finish(it, Result.failure(ShellException(reason))) }
  }

  private fun submit(context: Context, job: Job<*>) {
    jobs += job
    main.removeCallbacks(idle)
    val state = state(context)
    if (state != "ready") {
      val reason = when (state) {
        "missing" -> "Shizuku is not installed on the phone."
        "stopped" -> "Shizuku is not running on the phone."
        else -> "Shizuku has not given Gajae permission."
      }
      main.post { finish(job, Result.failure(ShellException(reason))) }
      return
    }
    binding?.let {
      it.start(job)
      return
    }
    val created = Binding(context.applicationContext)
    binding = created
    created.start(job)
    main.postDelayed(created.expired, BIND_TIMEOUT_MS)
    try {
      Shizuku.bindUserService(created.arguments, created)
    } catch (error: RuntimeException) {
      main.post { created.lost("Shizuku could not start the shell: ${error.message}") }
    }
  }

  private fun finish(job: Job<*>, result: Result<Nothing>) = finish(job) { job.done(result) }

  /** The first answer counts; later ones for the same job are dropped. */
  private fun finish(job: Job<*>, answer: () -> Unit) {
    if (!jobs.remove(job)) return
    if (command === job) command = null
    main.removeCallbacks(job.expired)
    if (jobs.isEmpty() && binding != null) main.postDelayed(idle, IDLE_MS)
    answer()
  }

  private fun failure(error: String) = JSONObject().put("ok", false).put("error", error)

  private class ShellException(message: String) : Exception(message)

  private class Job<T>(
    val id: String,
    val timeoutMs: Long,
    val call: (IPhoneShell) -> T,
    val done: (Result<T>) -> Unit
  ) {
    /** The service enforces the time limit; this only catches one that no longer responds. */
    val expired = Runnable { release("The shell did not respond.") }

    fun start(service: IPhoneShell, owner: Binding) {
      main.postDelayed(expired, timeoutMs + REPLY_GRACE_MS)
      // The call blocks until the command ends, and fails if the service dies.
      thread(name = "phone-shell") {
        val result = runCatching { call(service) }
        main.post {
          if (result.exceptionOrNull() is DeadObjectException) owner.lost("The shell stopped unexpectedly.")
          finish(this) { done(result) }
        }
      }
    }
  }

  private class Binding(context: Context) : ServiceConnection {
    val arguments: Shizuku.UserServiceArgs =
      Shizuku.UserServiceArgs(ComponentName(context, PhoneShellService::class.java))
        .daemon(false)
        .tag("phone-shell")
        .processNameSuffix("shell")
        .version(BuildConfig.VERSION_CODE)
    val expired = Runnable { lost("Shizuku did not start the shell in time.") }
    var service: IPhoneShell? = null
      private set
    private val waiting = mutableListOf<Job<*>>()

    fun start(job: Job<*>) {
      service?.let { job.start(it, this) } ?: waiting.add(job)
    }

    fun lost(reason: String) {
      if (binding === this) release(reason)
    }

    override fun onServiceConnected(name: ComponentName, binder: IBinder) {
      if (binding !== this || service != null) return
      main.removeCallbacks(expired)
      val connected = IPhoneShell.Stub.asInterface(binder)
      service = connected
      waiting.filter { it in jobs }.forEach { it.start(connected, this) }
      waiting.clear()
    }

    override fun onServiceDisconnected(name: ComponentName) {
      // Later, because the library is still iterating over its connections.
      main.post { lost("The shell stopped unexpectedly.") }
    }
  }
}
