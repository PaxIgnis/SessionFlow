import { Tree } from '@/services/background-tree'
import { emitTreeDelta } from '@/services/runtime-port-service'
import { State, Tab, TreeItemType, Window } from '@/types/session-tree'

/** Whether a window child is an open or discarded tab. */
export function isLiveTab(item: Window['children'][number]): item is Tab {
  return (
    item.type === TreeItemType.TAB &&
    (item.state === State.OPEN || item.state === State.DISCARDED)
  )
}

/**
 * The window's live tree tabs in Firefox's tab order. Firefox tabs the tree
 * does not know yet are skipped, as are live tree tabs Firefox no longer has.
 */
function liveTabsInBrowserOrder(
  window: Window,
  browserTabs: browser.tabs.Tab[],
): Tab[] {
  const liveTabsById = new Map(
    window.children.filter(isLiveTab).map((tab) => [tab.id, tab] as const),
  )
  const ordered: Tab[] = []
  for (const browserTab of [...browserTabs].sort(
    (left, right) => left.index - right.index,
  )) {
    const tab =
      browserTab.id === undefined ? undefined : liveTabsById.get(browserTab.id)
    if (!tab) continue
    ordered.push(tab)
    liveTabsById.delete(tab.id)
  }
  return ordered
}

/** Whether the window's live tree tabs are already in Firefox's order. */
export function liveTabsMatchBrowserOrder(
  window: Window,
  browserTabs: browser.tabs.Tab[],
): boolean {
  const positions = new Map(
    window.children.map((item, index) => [item.uid, index] as const),
  )
  const ordered = liveTabsInBrowserOrder(window, browserTabs)
  return ordered.every(
    (tab, index) =>
      index === 0 ||
      positions.get(ordered[index - 1].uid)! < positions.get(tab.uid)!,
  )
}

/**
 * Picks the tabs that can stay where they are: the largest set already in
 * Firefox's relative order. Tabs Firefox did not report as moved count far
 * more than reported ones, so the reported tabs are the ones that move when
 * either choice would reach Firefox's order.
 *
 * This is a maximum-weight increasing subsequence over tree positions, with a
 * Fenwick tree for the best chain ending before each position.
 */
function tabsToKeepInPlace(
  ordered: Tab[],
  treePositions: Map<UID, number>,
  reportedTabIds: ReadonlySet<number>,
): Set<UID> {
  const unreportedWeight = ordered.length + 1
  const size = treePositions.size
  const bestEndingAt = new Array<number>(size + 1).fill(-1)
  const score = new Array<number>(ordered.length).fill(0)
  const previous = new Array<number>(ordered.length).fill(-1)
  const better = (candidate: number, current: number) =>
    current < 0 || score[candidate] > score[current]

  for (const [index, tab] of ordered.entries()) {
    const position = treePositions.get(tab.uid)!
    let best = -1
    for (let node = position; node > 0; node -= node & -node) {
      const candidate = bestEndingAt[node]
      if (candidate >= 0 && better(candidate, best)) best = candidate
    }
    score[index] =
      (reportedTabIds.has(tab.id) ? 1 : unreportedWeight) +
      (best >= 0 ? score[best] : 0)
    previous[index] = best
    for (let node = position + 1; node <= size; node += node & -node) {
      if (better(index, bestEndingAt[node])) bestEndingAt[node] = index
    }
  }

  let last = -1
  for (const index of score.keys()) {
    if (better(index, last)) last = index
  }
  const kept = new Set<UID>()
  for (let index = last; index >= 0; index = previous[index]) {
    kept.add(ordered[index].uid)
  }
  return kept
}

/**
 * Moves the window's live tree tabs into Firefox's order, changing only the
 * tree's own data: it emits no tree updates and does not recompute the tree.
 *
 * Every tab that moves follows the rule a single Firefox move has always
 * used: its children move up to its parent, and it goes directly before the
 * tab to its right in Firefox, as that tab's sibling, or to the end of the
 * window when it is the last tab. Pinned tabs stay before unpinned tabs.
 * Saved tabs, notes and separators are never moved.
 *
 * @param window - The tree window to reorder.
 * @param browserTabs - Firefox's tabs for the window, after the move.
 * @param reportedTabIds - Tabs that Firefox reported as moved.
 * @returns The UIDs of items whose children changed, for
 *   refreshParentFlags().
 */
export function moveLiveTabsToBrowserOrder(
  window: Window,
  browserTabs: browser.tabs.Tab[],
  reportedTabIds: ReadonlySet<number>,
): Set<UID> {
  const ordered = liveTabsInBrowserOrder(window, browserTabs)
  const treePositions = new Map<UID, number>()
  for (const tab of window.children.filter(isLiveTab)) {
    treePositions.set(tab.uid, treePositions.size)
  }
  const kept = tabsToKeepInPlace(ordered, treePositions, reportedTabIds)
  const affectedParentUids = new Set<UID>()
  const children = window.children
  const lastPinnedIndex = () =>
    children.findLastIndex(
      (item) => item.type === TreeItemType.TAB && item.pinned,
    )

  // Right to left: each moved tab's right-hand neighbour is already in its
  // final place relative to the tabs after it.
  for (let index = ordered.length - 1; index >= 0; index--) {
    const tab = ordered[index]
    if (kept.has(tab.uid)) continue

    children.splice(children.indexOf(tab), 1)
    for (const child of children) {
      if (child.parentUid !== tab.uid) continue
      child.parentUid = tab.parentUid
    }
    affectedParentUids.add(tab.uid)
    if (tab.parentUid !== undefined) affectedParentUids.add(tab.parentUid)

    const rightTab = ordered[index + 1] as Tab | undefined
    let insertAt: number
    let parentUid: UID | undefined
    if (!rightTab && !tab.pinned) {
      insertAt = children.length
    } else {
      insertAt =
        rightTab && (!tab.pinned || rightTab.pinned)
          ? children.indexOf(rightTab)
          : lastPinnedIndex() + 1
      parentUid = children[insertAt]?.parentUid
      if (!tab.pinned && insertAt <= lastPinnedIndex()) {
        insertAt = lastPinnedIndex() + 1
        parentUid = undefined
      }
    }

    const parent = parentUid
      ? children.find((item) => item.uid === parentUid)
      : undefined
    tab.parentUid = parent?.uid
    tab.indentLevel = parent ? (parent.indentLevel ?? 1) + 1 : 1
    if (parent) affectedParentUids.add(parent.uid)
    children.splice(insertAt, 0, tab)
  }
  return affectedParentUids
}

/**
 * Sets isParent on the given tabs and notes to whether they still have
 * children in the window.
 *
 * @returns Whether any flag changed.
 */
export function refreshParentFlags(
  window: Window,
  parentUids: Iterable<UID>,
): boolean {
  let changed = false
  for (const parentUid of parentUids) {
    const parent = window.children.find((item) => item.uid === parentUid)
    if (!parent || parent.type === TreeItemType.SEPARATOR) continue
    const isParent = window.children.some(
      (item) => item.parentUid === parentUid,
    )
    if (Boolean(parent.isParent) === isParent) continue
    parent.isParent = isParent
    changed = true
  }
  return changed
}

/**
 * Recomputes visibility and indentation without per-item updates, then sends
 * the reordered window as one tree update.
 */
export function publishWindowOrder(window: Window): void {
  Tree.recomputeSessionTree(false)
  emitTreeDelta({
    op: 'windowUpdated',
    window: structuredClone(window),
  })
}
