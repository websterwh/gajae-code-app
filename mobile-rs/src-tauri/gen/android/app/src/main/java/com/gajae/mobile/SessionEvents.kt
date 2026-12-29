package com.gajae.mobile

/** Pushes can be lost, late or out of order, so the oldest sessions are simply forgotten. */
private const val MAX_SESSIONS = 200

/**
 * Decides what a push does to the one notification of its session. The state
 * survives restarts through [encode], because Android may end the process
 * between two pushes.
 */
class SessionEvents(stored: String?) {
  enum class Effect { NONE, PROGRESS, ALERT, REMOVE }

  /**
   * [at] is the newest event handled. [swipedRun] is the start of the run whose
   * status the user swiped away, 0 if it had none. [result] means that the last
   * event was an alert that outlives the run, unlike a question.
   */
  private class Entry(var at: Long = 0, var swipedRun: Long? = null, var result: Boolean = false)

  /** Least recently used first. */
  private val entries = LinkedHashMap<String, Entry>()

  init {
    stored?.lineSequence()?.forEach { line ->
      val fields = line.split(' ')
      if (fields.size == 4) {
        entries[fields[0]] = Entry(fields[1].toLongOrNull() ?: 0, fields[2].toLongOrNull(), fields[3] == "1")
      }
    }
  }

  fun handle(session: String, code: String, at: Long?, startedAt: Long?): Effect {
    val entry = touch(session)
    if (at != null) {
      if (at < entry.at) return Effect.NONE
      entry.at = at
    }
    return when (code) {
      "run.progress" -> when {
        entry.swipedRun != (startedAt ?: 0L) -> {
          entry.swipedRun = null
          entry.result = false
          Effect.PROGRESS
        }
        // The user does not want the status, but an answered question must still go.
        entry.result -> Effect.NONE
        else -> Effect.REMOVE
      }
      "run.dismiss" -> {
        entry.swipedRun = null
        if (entry.result) Effect.NONE else Effect.REMOVE
      }
      else -> {
        if (code == "run.stopped" || code == "run.failed") entry.swipedRun = null
        entry.result = code != "permission.required"
        Effect.ALERT
      }
    }
  }

  fun swiped(session: String, startedAt: Long?) {
    touch(session).swipedRun = startedAt ?: 0L
  }

  fun encode(): String = entries.entries.joinToString("\n") { (session, entry) ->
    "$session ${entry.at} ${entry.swipedRun ?: "-"} ${if (entry.result) 1 else 0}"
  }

  private fun touch(session: String): Entry {
    val entry = entries.remove(session) ?: Entry()
    entries[session] = entry
    if (entries.size > MAX_SESSIONS) entries.remove(entries.keys.first())
    return entry
  }
}

/**
 * Counts the sessions with a notification. Android applies notify and cancel later, so the
 * list it reports right after them is adjusted by what was just (tag, id) posted and cancelled.
 */
fun sessionCount(active: List<Pair<String, Int>>, posted: Pair<String, Int>?, cancelled: Set<Pair<String, Int>>): Int =
  (active - cancelled + listOfNotNull(posted)).map { it.first }.toSet().size
