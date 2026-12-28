package com.gajae.mobile

import java.io.IOException

internal class SessionTabsConflict(val current: GajaeSessionTabsState) : IOException("Session tabs changed on another device.")

// Same three-way merge as src/components/main-content/sessionTabsSync.ts.
internal fun mergeSessionTabs(
  base: GajaeSessionTabsState?, local: GajaeSessionTabsState, remote: GajaeSessionTabsState,
): GajaeSessionTabsState {
  val before = base?.tabs.orEmpty().associateBy { it.id }
  val mine = local.tabs.associateBy { it.id }
  val kept = remote.tabs.mapNotNull { tab ->
    val old = before[tab.id] ?: return@mapNotNull tab
    val now = mine[tab.id] ?: return@mapNotNull null
    tab.copy(
      title = if (now.title != old.title) now.title else tab.title,
      project = if (now.project != old.project) now.project else tab.project,
      pinned = if (now.pinned != old.pinned) now.pinned else tab.pinned,
    )
  }
  val retained = kept.mapTo(mutableSetOf()) { it.id }
  val combined = kept + mine.values.filter {
    it.id !in before && it.id !in retained && (base != null || it.id !in remote.closed)
  }
  val open = combined.associateBy { it.id }
  val reordered = before.keys.filter { it in mine } != mine.keys.filter { it in before }
  val tabs = if (reordered) {
    val order = mine.keys.mapNotNull { open[it] }.iterator()
    combined.map { if (it.id in mine) order.next() else it }
  } else combined
  val closed = (remote.closed + (local.closed - base?.closed.orEmpty().toSet()))
    .distinct().filterNot { it in open }.takeLast(300)
  return remote.copy(tabs = tabs, closed = closed)
}
