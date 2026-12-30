import { i18n, formatNumber } from '@/services/i18n'
import { STORAGE_KEY } from '@/defaults/constants'
import { OnCreatedQueue } from '@/services/background-on-created-queue'
import { Tree } from '@/services/background-tree'
import { Settings } from '@/services/settings'
import {
  normalizeStoredSessionTree,
  projectStoredSessionTree,
} from '@/services/session-tree-storage'
import * as Utils from '@/services/utils'
import {
  State,
  Tab,
  TreeItem,
  TreeItemType,
  TopLevelTreeItem,
  Window,
} from '@/types/session-tree'
import { emitTreeDelta } from './runtime-port-service'

/** Pages Firefox shows in the window it opens at launch. */
const LAUNCH_PAGES = new Set([
  'about:home',
  'about:newtab',
  'about:blank',
  'chrome://browser/content/blanktab.html',
])
const LAUNCH_PAGE_LOAD_TIMEOUT_MS = 3_000
const LAUNCH_PAGE_LOAD_POLL_MS = 100

const startupOpenTabUids = new Set<UID>()
const pendingStartupTabUids = new Set<UID>()
let launchWindowId: number | undefined
let sessionTreePersistenceQueue = Promise.resolve()

/**
 * A window counts as the Session Tree window when it is a popup showing the
 * session tree. With sessionTreeWindowDetection set to 'popup-and-single-tab',
 * any window whose only tab is the session tree counts too. That covers Firefox
 * Web App (taskbar tab) windows, which report type 'normal' (#73).
 */
export function isSessionTreeWindow(window: browser.windows.Window): boolean {
  const sessionTreeUrl = browser.runtime.getURL('/sessiontree.html')
  const isSessionTreeTab = (tab: browser.tabs.Tab) =>
    tab.url === sessionTreeUrl || tab.url?.startsWith(`${sessionTreeUrl}?`)
  if (window.type === 'popup') {
    return Boolean(window.tabs?.some(isSessionTreeTab))
  }
  if (Settings.values.sessionTreeWindowDetection !== 'popup-and-single-tab') {
    return false
  }
  return window.tabs?.length === 1 && Boolean(isSessionTreeTab(window.tabs[0]))
}

/**
 * Initializes the session tree by first loading the save tree from storage,
 * and then updating it with the current state of the browser.
 *
 * @returns {Promise<void>} A promise that resolves when the session tree has been initialized.
 */
export async function initializeWindows(): Promise<void> {
  try {
    await Tree.loadSessionTreeFromStorage()
    Tree.refreshTreeContainerSnapshots()
    const currentWindows = await browser.windows.getAll({ populate: true })
    const matchedWindowUids = new Set<UID>()
    const openWindowUIDs = new Set<UID>()
    const tabUIDsToOpenOnStartup = new Set<UID>()
    launchWindowId = undefined
    Tree.Items.filter(Tree.isWindow).forEach((w) => {
      if (w.state !== State.SAVED) {
        openWindowUIDs.add(w.uid)
      }
    })
    currentWindows.forEach((win) => {
      if (isSessionTreeWindow(win)) {
        if (win.id !== undefined) {
          Tree.sessionTreeWindowId = win.id
          const persistedPopup = Tree.Items.filter(Tree.isWindow).find(
            (window) => window.id === win.id,
          )
          if (persistedPopup) Tree.removeWindow(persistedPopup.uid)
        }
        return
      }
      let bestMatch = undefined
      if (Settings.values.matchOpenedWindowsWithSavedWindowsOnStartup) {
        // Reuse a saved window when the current browser window looks like a restored session window.
        bestMatch = findBestSavedWindowMatch(win, matchedWindowUids)
      }
      if (
        Settings.values.matchOpenedWindowsWithSavedWindowsOnStartup &&
        bestMatch
      ) {
        matchedWindowUids.add(bestMatch.uid)
        const tabsToOpen = reconcileSavedWindowWithOpenWindow(bestMatch, win)
        // track tabs to restore later if the setting is enabled, since they were not matched to open tabs
        if (tabsToOpen) {
          tabsToOpen.forEach((uid) => tabUIDsToOpenOnStartup.add(uid))
        }
      } else {
        const windowUid = Utils.createUid(Tree.existingUidsSet)
        const newWindow: Window = {
          uid: windowUid,
          id: win.id!,
          selected: false,
          state: State.OPEN,
          active: win.focused,
          activeTabId: win.tabs?.find((tab) => tab.active)?.id,
          incognito: win.incognito,
          indentLevel: 0,
          type: TreeItemType.WINDOW,
          children: win.tabs!.map((tab) => {
            const identity = Utils.storedTabIdentity(tab.url, tab.title)
            return {
              type: TreeItemType.TAB,
              uid: Utils.createUid(Tree.existingUidsSet),
              active: tab.active,
              id: tab.id!,
              selected: false,
              state: tab.discarded ? State.DISCARDED : State.OPEN,
              title: identity.title || i18n.t('untitled'),
              url: identity.url || '',
              windowUid: windowUid,
              indentLevel: 1,
              pinned: tab.pinned || false,
              container: Tree.containerForCookieStore(tab.cookieStoreId),
            }
          }),
        }
        Tree.Items.push(newWindow)
        if (currentWindows.length === 1 && isBlankLaunchWindow(win)) {
          launchWindowId = win.id
        }
      }
    })
    // collect uids for session restore and cleanup states
    for (const uid of openWindowUIDs) {
      if (matchedWindowUids.has(uid)) {
        continue
      }

      const orphanedWindow = Tree.windowsByUid.get(uid)
      if (!orphanedWindow) {
        continue
      }

      if (Settings.values.restorePreviousSessionOnStartup) {
        const tabsToOpen = Tree.getTabs(orphanedWindow.children).filter((tab) =>
          startupOpenTabUids.has(tab.uid),
        )

        if (tabsToOpen.length === 0) {
          markWindowSavedAfterStartup(orphanedWindow)
          continue
        }

        markWindowSavedAfterStartup(orphanedWindow)
        for (const tab of tabsToOpen) {
          tabUIDsToOpenOnStartup.add(tab.uid)
        }
      } else {
        markWindowSavedAfterStartup(orphanedWindow)
      }
    }
    startupOpenTabUids.clear()
    rebuildUIDMaps()
    Tree.recomputeSessionTree()
    Tree.initialized = true
    await Tree.syncOpenTabGroups()
    // Hand the unmatched tabs to restoreStartupTabs rather than opening them
    // here: opening a tab whose window is saved creates a browser window, and
    // that handshake only completes once the browser event listeners exist.
    pendingStartupTabUids.clear()
    if (Settings.values.restorePreviousSessionOnStartup) {
      for (const tabUid of tabUIDsToOpenOnStartup) {
        pendingStartupTabUids.add(tabUid)
      }
    }
  } catch (error) {
    console.error('Error initializing windows:', error)
  }
}

/**
 * Opens the tabs that startup matching could not account for.
 *
 * Must run after the browser event listeners are registered. Restoring a tab
 * whose window is saved goes through OnCreatedQueue.createWindowAndWait, which
 * waits for windows.onCreated to acknowledge the new window; with no listener
 * registered that wait can only end in the creation timeout.
 *
 * @returns {Promise<void>} A promise that resolves once restoration finishes.
 */
export async function restoreStartupTabs(): Promise<void> {
  if (pendingStartupTabUids.size === 0) return
  const tabUids = [...pendingStartupTabUids]
  pendingStartupTabUids.clear()
  const blankWindowId = launchWindowId
  launchWindowId = undefined
  let closingLaunchWindow: Promise<void> | undefined
  for (const tabUid of tabUids) {
    const tab = Tree.tabsByUid.get(tabUid)
    if (!tab) {
      continue
    }
    await Tree.openTab({
      tabUid: tab.uid,
      windowUid: tab.windowUid,
      discarded: Settings.values.openWindowWithTabsDiscarded,
      url: tab.url,
    }).catch((error) => {
      console.error('Error restoring startup tab:', error)
    })
    // Close the blank window once a saved one is open, without holding up the
    // remaining tabs.
    if (
      blankWindowId !== undefined &&
      Tree.tabsByUid.get(tabUid)?.state !== State.SAVED
    ) {
      closingLaunchWindow ??= closeLaunchWindow(blankWindowId)
    }
  }
  await closingLaunchWindow
}

/** Whether a window looks like the one Firefox opens at launch, still unused. */
function isBlankLaunchWindow(window: browser.windows.Window): boolean {
  const [tab, ...otherTabs] = window.tabs ?? []
  return (
    window.type === 'normal' &&
    !window.incognito &&
    tab !== undefined &&
    otherTabs.length === 0 &&
    !tab.pinned &&
    LAUNCH_PAGES.has(tab.url ?? '')
  )
}

/**
 * Closes the blank window Firefox opened at launch, now that a saved window has
 * been restored. Keeps it if it has been used or is the only window left, since
 * closing that one would quit Firefox.
 */
async function closeLaunchWindow(windowId: number): Promise<void> {
  const deadline = Date.now() + LAUNCH_PAGE_LOAD_TIMEOUT_MS
  try {
    while (true) {
      const windows = await browser.windows.getAll({
        populate: true,
        windowTypes: ['normal'],
      })
      const launchWindow = windows.find((window) => window.id === windowId)
      if (!launchWindow || windows.length < 2) return
      if (!isBlankLaunchWindow(launchWindow)) return
      // A loading tab still reports its old page, so it may be on its way to an
      // address the user entered or to a link that started Firefox.
      if (launchWindow.tabs?.[0].status !== 'loading') break
      if (Date.now() >= deadline) return
      await new Promise((resolve) =>
        setTimeout(resolve, LAUNCH_PAGE_LOAD_POLL_MS),
      )
    }
    const treeWindow = Tree.Items.filter(Tree.isWindow).find(
      (window) => window.id === windowId,
    )
    if (treeWindow) {
      await Tree.closeWindow({ windowId, windowUid: treeWindow.uid })
    }
  } catch (error) {
    console.error('Error closing the Firefox launch window:', error)
  }
}

/**
 * Finds the best matching non-saved window in the session tree for the given browser window.
 *
 * @param {browser.windows.Window} openWindow - The currently open browser window.
 * @param {Set<UID>} matchedWindowUids - The set of session tree window UIDs that were already matched.
 * @returns {Window | undefined} The best matching window, or undefined if no match is good enough.
 */
function findBestSavedWindowMatch(
  openWindow: browser.windows.Window,
  matchedWindowUids: Set<UID>,
): Window | undefined {
  let bestMatch: Window | undefined
  let bestScore = -1

  for (const savedWindow of Tree.Items.filter(Tree.isWindow)) {
    if (matchedWindowUids.has(savedWindow.uid)) {
      continue
    }
    if (savedWindow.state === State.SAVED) {
      continue
    }

    const score = scoreWindowMatch(savedWindow, openWindow)
    if (score > bestScore) {
      bestScore = score
      bestMatch = savedWindow
    }
  }

  // conservative threshold: require at least one meaningful tab match
  return bestScore >= 3 ? bestMatch : undefined
}

/**
 * Scores how well a saved window matches an open browser window.
 *
 * Only tabs that are not already saved are considered, because saved tabs were not open at shutdown.
 *
 * @param {Window} savedWindow - The candidate session tree window.
 * @param {browser.windows.Window} openWindow - The currently open browser window.
 * @returns {number} A higher score indicates a better match.
 */
function scoreWindowMatch(
  savedWindow: Window,
  openWindow: browser.windows.Window,
): number {
  if (savedWindow.incognito !== openWindow.incognito) return -1

  const openTabs = openWindow.tabs ?? []
  const candidateTabs = Tree.getTabs(savedWindow.children).filter((tab) =>
    startupOpenTabUids.has(tab.uid),
  )
  if (candidateTabs.length === 0) {
    return -1
  }

  const matchedOpenTabs = matchSavedTabsToOpenTabs(candidateTabs, openTabs)
  let score = 0
  for (const savedTab of candidateTabs) {
    const openTab = matchedOpenTabs.get(savedTab.uid)
    if (openTab) score += scoreTabMatch(savedTab, openTab)
  }

  score -= Math.abs(candidateTabs.length - openTabs.length) * 2
  return score
}

/**
 * Reconciles an open browser window with an existing saved session tree window.
 *
 * Tabs that match by URL/title/pinned state are reused, and any remaining open tabs are appended as new open tabs.
 *
 * @param {Window} savedWindow - The saved session tree window to update.
 * @param {browser.windows.Window} openWindow - The currently open browser window.
 */
function reconcileSavedWindowWithOpenWindow(
  savedWindow: Window,
  openWindow: browser.windows.Window,
): UID[] | void {
  const openTabs = openWindow.tabs ?? []

  // Mark the saved window as currently open and refresh the browser-facing fields.
  savedWindow.id = openWindow.id ?? savedWindow.id
  savedWindow.state = State.OPEN
  savedWindow.active = openWindow.focused
  savedWindow.activeTabId = openTabs.find((tab) => tab.active)?.id
  savedWindow.incognito = openWindow.incognito
  savedWindow.selected = false

  // Only tabs that were open at shutdown participate in matching.
  const tabsToOpen: UID[] = []
  const candidateTabs = Tree.getTabs(savedWindow.children).filter((tab) =>
    startupOpenTabUids.has(tab.uid),
  )
  const matchedOpenTabs = matchSavedTabsToOpenTabs(candidateTabs, openTabs)
  const usedOpenTabIds = new Set(
    [...matchedOpenTabs.values()]
      .map((tab) => tab.id)
      .filter((id): id is number => id !== undefined),
  )
  for (const savedTab of candidateTabs) {
    // Try to pair each saved open tab with a browser tab that looks like the same tab.
    // The match is intentionally conservative to avoid reusing the wrong tab.
    const matchedOpenTab = matchedOpenTabs.get(savedTab.uid)

    if (!matchedOpenTab) {
      // If no match is found, keep the saved tab in the tree but leave it saved.
      // This means it was not restored as an open browser tab during startup.
      savedTab.id = 0
      savedTab.state = State.SAVED
      savedTab.active = false
      savedTab.selected = false
      savedTab.windowUid = savedWindow.uid

      // track uid to open it later if the setting is enabled, since it was not matched to an open tab
      if (Settings.values.restorePreviousSessionOnStartup) {
        tabsToOpen.push(savedTab.uid)
      }
      continue
    }

    // Rehydrate the saved tab with the live browser tab state.
    savedTab.id = matchedOpenTab.id ?? 0
    savedTab.state = matchedOpenTab.discarded ? State.DISCARDED : State.OPEN
    savedTab.active = matchedOpenTab.active
    savedTab.selected = false
    const identity = Utils.storedTabIdentity(
      matchedOpenTab.url,
      matchedOpenTab.title,
    )
    savedTab.title = identity.title || savedTab.title || i18n.t('untitled')
    savedTab.url = identity.url || savedTab.url || ''
    savedTab.pinned = matchedOpenTab.pinned || false
    savedTab.windowUid = savedWindow.uid
    savedTab.container = Tree.containerForCookieStore(
      matchedOpenTab.cookieStoreId,
    )
  }

  // Any browser tabs that were not matched to saved tabs are treated as new open tabs.
  for (const openTab of openTabs) {
    if (openTab.id === undefined || usedOpenTabIds.has(openTab.id)) {
      continue
    }

    // Create a new open session tree tab for each unmatched browser tab.
    savedWindow.children.push({
      type: TreeItemType.TAB,
      uid: Utils.createUid(Tree.existingUidsSet),
      active: openTab.active,
      id: openTab.id,
      selected: false,
      state: openTab.discarded ? State.DISCARDED : State.OPEN,
      title: openTab.title || i18n.t('untitled'),
      url: openTab.url || '',
      windowUid: savedWindow.uid,
      indentLevel: 1,
      pinned: openTab.pinned || false,
      container: Tree.containerForCookieStore(openTab.cookieStoreId),
    })
  }
  if (tabsToOpen.length > 0) {
    return tabsToOpen
  }
}

/**
 * Finds the best matching non-saved tab for a saved tab.
 *
 * @param {Tab} savedTab - The saved session tree tab.
 * @param {browser.tabs.Tab[]} openTabs - The currently open tabs in the browser window.
 * @param {Set<number>} usedOpenTabIds - The browser tab IDs that were already matched.
 * @returns {browser.tabs.Tab | undefined} The best matching tab, or undefined if no match is good enough.
 */
function findBestOpenTabMatch(
  savedTab: Tab,
  openTabs: browser.tabs.Tab[],
  usedOpenTabIds: Set<number>,
): browser.tabs.Tab | undefined {
  let bestMatch: browser.tabs.Tab | undefined
  let bestScore = -1

  for (const openTab of openTabs) {
    if (openTab.id === undefined || usedOpenTabIds.has(openTab.id)) {
      continue
    }
    const score = scoreTabMatch(savedTab, openTab)
    if (score > bestScore) {
      bestScore = score
      bestMatch = openTab
    }
  }

  return bestScore >= 2 ? bestMatch : undefined
}

function matchSavedTabsToOpenTabs(
  savedTabs: Tab[],
  openTabs: browser.tabs.Tab[],
): Map<UID, browser.tabs.Tab> {
  const orderedSavedTabs = savedTabs
    .map((tab, index) => ({
      tab,
      index,
      viableMatches: openTabs.filter(
        (openTab) =>
          openTab.id !== undefined && scoreTabMatch(tab, openTab) >= 2,
      ).length,
    }))
    .sort(
      (left, right) =>
        left.viableMatches - right.viableMatches || left.index - right.index,
    )
  const matches = new Map<UID, browser.tabs.Tab>()
  const usedOpenTabIds = new Set<number>()

  for (const { tab } of orderedSavedTabs) {
    const openTab = findBestOpenTabMatch(tab, openTabs, usedOpenTabIds)
    if (!openTab || openTab.id === undefined) continue
    matches.set(tab.uid, openTab)
    usedOpenTabIds.add(openTab.id)
  }

  return matches
}

/**
 * Scores how well a saved tab matches an open browser tab.
 *
 * @param {Tab} savedTab - The candidate session tree tab.
 * @param {browser.tabs.Tab} openTab - The currently open browser tab.
 * @returns {number} A higher score indicates a better match.
 */
function scoreTabMatch(savedTab: Tab, openTab: browser.tabs.Tab): number {
  if (!tabContainersMatch(savedTab, openTab)) {
    return -1
  }
  let score = 0
  // Compare against the page a redirect tab stands in for, since that is the
  // identity the saved tab holds.
  const openIdentity = Utils.storedTabIdentity(openTab.url, openTab.title)
  if (savedTab.url && openIdentity.url && savedTab.url === openIdentity.url) {
    score += 3
  }
  if (
    savedTab.title &&
    openIdentity.title &&
    savedTab.title === openIdentity.title
  ) {
    score += 1
  }
  if ((savedTab.pinned || false) === (openTab.pinned || false)) {
    score += 1
  }
  return score
}

function tabContainersMatch(savedTab: Tab, openTab: browser.tabs.Tab): boolean {
  const savedStoreId = savedTab.container?.cookieStoreId
  if (!savedStoreId) return true
  const openStoreId = Tree.containerForCookieStore(
    openTab.cookieStoreId,
  )?.cookieStoreId
  return savedStoreId === openStoreId
}

let treeReplacedHolds = 0
let treeReplacedPending = false

/**
 * Sends the whole session tree to the session tree views. Inside
 * holdTreeReplaced, the tree is sent once when the outermost hold ends.
 */
export function publishTreeReplaced(): void {
  if (treeReplacedHolds > 0) {
    treeReplacedPending = true
    return
  }
  emitTreeDelta({
    op: 'treeReplaced',
    treeItems: structuredClone(Tree.Items),
  })
}

/**
 * Runs `action` and publishes the whole tree at most once, after it ends.
 * Commands that move items one at a time would otherwise copy and send the
 * whole tree, and the views re-render it, after every item. Other deltas are
 * still sent as they happen; the final tree supersedes them.
 *
 * @param action - The tree edits to publish together.
 */
export async function holdTreeReplaced<T>(
  action: () => Promise<T>,
): Promise<T> {
  treeReplacedHolds += 1
  try {
    return await action()
  } finally {
    treeReplacedHolds -= 1
    if (treeReplacedHolds === 0 && treeReplacedPending) {
      treeReplacedPending = false
      publishTreeReplaced()
    }
  }
}

let recomputeDeferrals = 0
let deferredRecompute: { emitDelta: boolean } | undefined

/**
 * Runs `action` with session tree recomputes held back, then recomputes once.
 * Each tree edit recomputes the whole tree, so a bulk command that makes
 * hundreds of edits would otherwise repeat that work for every one.
 *
 * @param action - Synchronous tree edits. Edits after an `await` are not held.
 */
export function deferRecompute<T>(action: () => T): T {
  recomputeDeferrals += 1
  try {
    return action()
  } finally {
    recomputeDeferrals -= 1
    if (recomputeDeferrals === 0 && deferredRecompute) {
      const { emitDelta } = deferredRecompute
      deferredRecompute = undefined
      recomputeSessionTree(emitDelta)
    }
  }
}

/**
 * Verifys visibility and indent levels of tree items.
 *
 * @param {boolean = true} emitDelta - Whether to emit tree delta events for each tab updated.
 */
export function recomputeSessionTree(emitDelta: boolean = true): void {
  if (recomputeDeferrals > 0) {
    deferredRecompute = {
      emitDelta: (deferredRecompute?.emitDelta ?? false) || emitDelta,
    }
    return
  }
  computeVisibility(emitDelta)
  setIndentLevel(emitDelta)
}

/**
 * Sets visibility of tree items based on collapsed state.
 *
 * @param {boolean = true} emitDelta - Whether to emit tree delta events for each tab updated.
 */
function computeVisibility(emitDelta: boolean = true): void {
  setItemVisibilityInList(Tree.Items as TreeItem[], true, emitDelta)
}

/**
 * Sets the visibility of a tree item's children.
 *
 * @param itemUid - The UID of the parent tree item.
 * @param items - The list of all tree items.
 * @param visible - Whether the children should be visible.
 * @param emitDelta - Whether to emit tree delta events for each item updated.
 */
export function setItemChildrenVisibility(
  itemUid: UID,
  items: TreeItem[],
  visible: boolean,
  emitDelta: boolean,
): void {
  const childrenMap = Tree.buildChildrenMap(items)
  const roots = items.filter((item) => item.parentUid === itemUid)
  for (const item of roots) {
    setItemVisibilityRecursively(item, childrenMap, visible, emitDelta)
  }
}

/**
 * Sets the visibility of tree items in a list starting from the root items.
 *
 * @param items - The list of tree items.
 * @param parentVisible - Whether the parent items should be visible.
 * @param emitDelta - Whether to emit tree delta events for each item updated.
 */
export function setItemVisibilityInList(
  items: TreeItem[],
  parentVisible: boolean,
  emitDelta: boolean,
): void {
  const childrenMap = Tree.buildChildrenMap(items)
  const roots = items.filter((item) => item.parentUid === undefined)
  for (const item of roots) {
    setItemVisibilityRecursively(item, childrenMap, parentVisible, emitDelta)
  }
}

function setItemVisibilityRecursively(
  item: TreeItem,
  childrenMap: Map<UID, TreeItem[]>,
  parentVisible: boolean,
  emitDelta: boolean,
): void {
  const visible = parentVisible
  updateItemVisibility(item, visible, emitDelta)

  const childrenVisible = visible && !item.collapsed
  if (item.type === TreeItemType.WINDOW) {
    setItemVisibilityInList(
      item.children as TreeItem[],
      childrenVisible,
      emitDelta,
    )
  }

  const children = childrenMap.get(item.uid) || []
  for (const child of children) {
    setItemVisibilityRecursively(child, childrenMap, childrenVisible, emitDelta)
  }
}

function updateItemVisibility(
  item: TreeItem,
  isVisible: boolean,
  emitDelta: boolean,
): void {
  if (item.isVisible === isVisible) return
  if (item.type === TreeItemType.TAB) {
    Tree.updateTab({ tabUid: item.uid }, { isVisible }, emitDelta)
  } else if (item.type === TreeItemType.NOTE) {
    Tree.updateNote(item.uid, { isVisible }, emitDelta)
  } else if (item.type === TreeItemType.SEPARATOR) {
    Tree.updateSeparator(item.uid, { isVisible }, emitDelta)
  } else if (item.type === TreeItemType.WINDOW) {
    Tree.updateWindow(item.uid, { isVisible }, emitDelta)
  }
}

/**
 * Sets indent levels for windows and tabs if not already set.
 *
 * @param {boolean = true} emitDelta - Whether to emit tree delta events for each tab updated.
 */
function setIndentLevel(emitDelta: boolean = true): void {
  setIndentLevelsInList(Tree.Items as TreeItem[], undefined, emitDelta)
}

function setIndentLevelsInList(
  items: TreeItem[],
  containerParent: TreeItem | undefined,
  emitDelta: boolean,
): void {
  const byUid = new Map(items.map((item) => [item.uid, item] as const))
  for (const item of items) {
    const parent = item.parentUid ? byUid.get(item.parentUid) : containerParent
    const indentLevel = parent ? (parent.indentLevel ?? 0) + 1 : 0
    if (item.indentLevel !== indentLevel) {
      updateItemIndentLevel(item, indentLevel, emitDelta)
    }

    if (item.type === TreeItemType.WINDOW) {
      setIndentLevelsInList(item.children as TreeItem[], item, emitDelta)
    }
  }
}

function updateItemIndentLevel(
  item: TreeItem,
  indentLevel: number,
  emitDelta: boolean,
): void {
  if (item.type === TreeItemType.TAB) {
    Tree.updateTab({ tabUid: item.uid }, { indentLevel }, emitDelta)
  } else if (item.type === TreeItemType.NOTE) {
    Tree.updateNote(item.uid, { indentLevel }, emitDelta)
  } else if (item.type === TreeItemType.SEPARATOR) {
    Tree.updateSeparator(item.uid, { indentLevel }, emitDelta)
  } else {
    Tree.updateWindow(item.uid, { indentLevel }, emitDelta)
  }
}

/**
 * Loads the session tree from local storage.
 *
 * @returns {Promise<void>} A promise that resolves when the session tree has been loaded.
 */
export async function loadSessionTreeFromStorage(): Promise<void> {
  startupOpenTabUids.clear()
  try {
    const sessionTree = await browser.storage.local.get(STORAGE_KEY)
    console.debug('Session Tree from storage:', sessionTree)
    Tree.existingUidsSet.clear()
    const normalized = normalizeStoredSessionTree(
      sessionTree[STORAGE_KEY],
      Tree.existingUidsSet,
    )
    Tree.Items.splice(0, Tree.Items.length, ...normalized.items)
    normalized.startupOpenTabUids.forEach((uid) => startupOpenTabUids.add(uid))
    rebuildUIDMaps()
  } catch (error) {
    console.error('Error loading session tree from storage:', error)
  }
}

/**
 * Saves the session tree to local storage.
 *
 * @returns {Promise<void>} A promise that resolves when the session tree has been saved.
 */
export async function saveSessionTreeToStorage(): Promise<void> {
  await serializeSessionTreePersistence(async () => {
    const persistedItems = projectStoredSessionTree(
      Tree.Items,
      Settings.values.retainPrivateWindows,
    )
    await browser.storage.local.set({ [STORAGE_KEY]: persistedItems })
  })
}

/**
 * Persists restored items and appends them to the live tree only if the tree
 * remained unchanged throughout the asynchronous storage write.
 *
 * @param {TopLevelTreeItem[]} restoredItems - Items projected from the snapshot.
 * @param {readonly TopLevelTreeItem[]} expectedCurrentItems - Tree state used to build the projection.
 * @returns {Promise<void>} Resolves after storage and in-memory tree state are updated.
 * @throws {Error} If the live tree changes while the restore is being persisted.
 */
export async function appendTreeItemsAfterPersist(
  restoredItems: TopLevelTreeItem[],
  expectedCurrentItems: readonly TopLevelTreeItem[],
): Promise<void> {
  await serializeSessionTreePersistence(async () => {
    assertCurrentTreeUnchanged(expectedCurrentItems)
    const persistedRestoredItems = structuredClone(restoredItems)
    const persistedItems = [
      ...structuredClone(Tree.Items),
      ...persistedRestoredItems,
    ]
    await browser.storage.local.set({
      [STORAGE_KEY]: projectStoredSessionTree(
        persistedItems,
        Settings.values.retainPrivateWindows,
      ),
    })
    assertCurrentTreeUnchanged(expectedCurrentItems)

    Tree.Items.push(...persistedRestoredItems)
    rebuildUIDMaps()
    Tree.recomputeSessionTree(false)
    publishTreeReplaced()
  })
}

/**
 * Serializes all session-tree storage writes so saves and restores cannot
 * overwrite each other with stale snapshots. A failed operation does not
 * poison the queue; later operations still run.
 */
function serializeSessionTreePersistence<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const result = sessionTreePersistenceQueue.then(operation, operation)
  sessionTreePersistenceQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

/**
 * Verifies that the live tree still matches the tree used to build a pending
 * persistence operation.
 *
 * @param {readonly TopLevelTreeItem[]} expectedItems - Expected live tree state.
 * @throws {Error} If the live tree has changed since it was captured.
 */
function assertCurrentTreeUnchanged(
  expectedItems: readonly TopLevelTreeItem[],
): void {
  if (JSON.stringify(Tree.Items) === JSON.stringify(expectedItems)) return
  const error = new Error('The session tree changed during persistence')
  error.name = 'SessionTreeChangedDuringPersistError'
  throw error
}

/**
 * Opens Session Tree popup window
 */
export async function openSessionTree(): Promise<void> {
  const openWindows = await browser.windows.getAll({ populate: true })
  const existingSessionTreeWindow =
    openWindows.find(
      (window) =>
        window.id === Tree.sessionTreeWindowId && isSessionTreeWindow(window),
    ) ?? openWindows.find(isSessionTreeWindow)
  if (existingSessionTreeWindow?.id !== undefined) {
    Tree.sessionTreeWindowId = existingSessionTreeWindow.id
    await browser.windows.update(existingSessionTreeWindow.id, {
      focused: true,
    })
    return
  }
  Tree.sessionTreeWindowId = undefined
  // properties to pass to browser.windows.create
  const properties: browser.windows._CreateCreateData = {
    type: 'popup' as browser.windows.CreateType,
    url: 'sessiontree.html',
  }

  if (Settings.values.openSessionTreeInSameLocation) {
    let bounds
    // get last window position and size from storage
    const sessionTreeWindowConfigLocal = localStorage.getItem(
      'sessionTreeWindowConfig',
    )
    if (sessionTreeWindowConfigLocal) {
      bounds = JSON.parse(sessionTreeWindowConfigLocal)
    } else {
      const { sessionTreeWindowConfig } = await browser.storage.local.get({
        sessionTreeWindowConfig: {
          width: 300,
          height: 700,
          top: 50,
          left: 50,
        },
      })

      bounds = sessionTreeWindowConfig
    }
    properties.width = bounds.width
    properties.height = bounds.height
    properties.top = bounds.top
    properties.left = bounds.left
  }

  const sessionTreeWindow = await OnCreatedQueue.createWindowAndWait(properties)
  Tree.sessionTreeWindowId = sessionTreeWindow.id
}

/**
 * Registers a verified Session Tree window.
 * Removes the window from the session tree if it was indexed as a user window.
 *
 */
export async function registerSessionTreeWindow(
  windowId: number,
): Promise<void> {
  let browserWindow: browser.windows.Window
  try {
    browserWindow = await browser.windows.get(windowId, { populate: true })
  } catch {
    return
  }
  if (!isSessionTreeWindow(browserWindow)) return

  Tree.sessionTreeWindowId = windowId
  // remove windowId from session tree if it exists there as a saved window, since it's now the live session tree window
  const existingWindow = Tree.Items.find(
    (w) => w.type === TreeItemType.WINDOW && w.id === windowId,
  ) as Window | undefined
  if (existingWindow) {
    Tree.removeWindow(existingWindow.uid)
    await saveSessionTreeToStorage().catch((error) => {
      console.error('Failed to persist session tree:', error)
    })
  }
}

/**
 * Resets the session tree id variable.
 */
export async function removeSessionWindowId(windowId: number): Promise<void> {
  if (windowId === Tree.sessionTreeWindowId) {
    Tree.sessionTreeWindowId = undefined
  }
}

/**
 * Deselects all windows and tabs in the session tree.
 */
export function deselectAllItems(): void {
  Tree.walkTreeItems(Tree.Items, (item) => {
    item.selected = false
  })
}

/**
 * Rebuilds the windowsByUid and tabsByUid maps and existingUidsSet based on the current TreeItems.
 */
function rebuildUIDMaps(): void {
  // Rebuild lookup maps and existing UID set to match the new contents.
  Tree.windowsByUid.clear()
  Tree.tabsByUid.clear()
  Tree.notesByUid.clear()
  Tree.separatorsByUid.clear()
  Tree.existingUidsSet.clear()
  Tree.walkTreeItems(Tree.Items, (item) => indexTreeItem(item))
}

function markWindowSavedAfterStartup(window: Window): void {
  window.state = State.SAVED
  window.active = false
  window.activeTabId = undefined
  Tree.getTabs(window.children).forEach((tab) => {
    tab.state = State.SAVED
    tab.active = false
    tab.selected = false
    tab.id = 0
    tab.tabGroup = Tree.savedTabGroup(tab.tabGroup)
  })
}

function indexTreeItem(item: TreeItem): void {
  Tree.existingUidsSet.add(item.uid)
  if (item.type === TreeItemType.WINDOW) Tree.windowsByUid.set(item.uid, item)
  else if (item.type === TreeItemType.NOTE) Tree.notesByUid.set(item.uid, item)
  else if (item.type === TreeItemType.SEPARATOR)
    Tree.separatorsByUid.set(item.uid, item)
  else {
    Tree.tabsByUid.set(item.uid, item)
    if (item.tabGroup) Tree.existingUidsSet.add(item.tabGroup.uid)
  }
}

export function printSessionTree(): void {
  console.log('Background Session Tree:', Tree.Items)
}

interface ItemLocation {
  item: TreeItem
  children: TreeItem[]
  index: number
}

interface MoveBlock {
  root: TreeItem
  children: TreeItem[]
  startIndex: number
  items: TreeItem[]
}

/**
 * Gets the item list that should contain new or moved items for a target parent.
 * Handles top-level items, window children, and nested tab or note parents.
 *
 * @param {UID} [parentUid] - Optional UID of the parent window, tab, or note.
 * @param {UID} [targetWindowUid] - Optional UID of the target window when inserting at the window root.
 * @returns {{ children: TreeItem[]; parent?: TreeItem }} The containing item list and resolved parent item.
 */
export function getContainerForParent(
  parentUid?: UID,
  targetWindowUid?: UID,
): {
  children: TreeItem[]
  parent?: TreeItem
} {
  if (!parentUid && targetWindowUid) {
    const window = Tree.windowsByUid.get(targetWindowUid)
    if (window) {
      return { children: window.children as TreeItem[], parent: window }
    }
  }

  if (!parentUid) return { children: Tree.Items as TreeItem[] }

  const parent = getItemByUid(parentUid)
  if (!parent) return { children: Tree.Items as TreeItem[] }

  if (parent.type === TreeItemType.WINDOW) {
    return { children: parent.children as TreeItem[], parent }
  }

  if (parent.type === TreeItemType.TAB) {
    const window = Tree.windowsByUid.get(parent.windowUid)
    return { children: (window?.children ?? []) as TreeItem[], parent }
  }

  if (parent.windowUid) {
    const window = Tree.windowsByUid.get(parent.windowUid)
    return { children: (window?.children ?? []) as TreeItem[], parent }
  }

  return { children: Tree.Items as TreeItem[], parent }
}

/**
 * Finds a tree item by UID across all background lookup maps.
 *
 * @param {UID} uid - The UID of the window, tab, or note to find.
 * @returns {TreeItem | undefined} The matching tree item, or undefined when no item exists.
 */
export function getItemByUid(uid: UID): TreeItem | undefined {
  return (
    Tree.windowsByUid.get(uid) ??
    Tree.tabsByUid.get(uid) ??
    Tree.notesByUid.get(uid) ??
    Tree.separatorsByUid.get(uid)
  )
}

/**
 * Gets the window UID that should be assigned to a child under the given parent.
 *
 * @param {TreeItem} [parent] - Optional parent window, tab, or note.
 * @returns {UID | undefined} The containing window UID, or undefined for top-level items.
 */
export function getWindowUidForParent(parent?: TreeItem): UID | undefined {
  if (!parent) return undefined
  if (parent.type === TreeItemType.WINDOW) return parent.uid
  if (parent.type === TreeItemType.TAB) return parent.windowUid
  return parent.windowUid
}

/**
 * Calculates the insertion index for a new or moved item in a containing list.
 * If no explicit index is provided, inserts after the parent's full descendant subtree.
 *
 * @param {TreeItem[]} children - The containing item list.
 * @param {TreeItem | undefined} parent - Optional parent item for the insertion.
 * @param {number} [index] - Optional requested insertion index.
 * @returns {number} The clamped insertion index in the containing list.
 */
export function getTargetIndex(
  children: TreeItem[],
  parent: TreeItem | undefined,
  index: number | undefined,
): number {
  if (index !== undefined) return Math.max(0, Math.min(index, children.length))
  if (!parent) return children.length

  const parentIndex = children.findIndex((item) => item.uid === parent.uid)
  if (parentIndex === -1) return children.length
  return getSubtreeEndIndex(children, parentIndex)
}

function buildUidMap(children: TreeItem[]): Map<UID, TreeItem> {
  return new Map(children.map((item) => [item.uid, item] as const))
}

/**
 * Returns each container's uid map, building it once. Use it within one
 * operation that does not add or remove items, so the maps stay current.
 */
function createUidMapLookup(): (children: TreeItem[]) => Map<UID, TreeItem> {
  const maps = new Map<TreeItem[], Map<UID, TreeItem>>()
  return (children) => {
    let byUid = maps.get(children)
    if (!byUid) {
      byUid = buildUidMap(children)
      maps.set(children, byUid)
    }
    return byUid
  }
}

function getSubtreeEndIndex(
  children: TreeItem[],
  parentIndex: number,
  byUid: Map<UID, TreeItem> = buildUidMap(children),
): number {
  const parent = children[parentIndex]
  let index = parentIndex + 1
  while (
    index < children.length &&
    isDescendantOf(children[index], parent.uid, byUid)
  ) {
    index++
  }
  return index
}

function isDescendantOf(
  item: TreeItem,
  ancestorUid: UID,
  byUid: Map<UID, TreeItem>,
): boolean {
  let parentUid = item.parentUid
  while (parentUid !== undefined) {
    if (parentUid === ancestorUid) return true
    parentUid = byUid.get(parentUid)?.parentUid
  }
  return false
}

/**
 * Checks whether an item has children in the provided containing list.
 *
 * @param {TreeItem} parent - The window, tab, or note to check.
 * @param {TreeItem[]} children - The containing item list to inspect.
 * @returns {boolean} Whether the item currently has child items.
 */
export function hasChildrenInContainer(
  parent: TreeItem,
  children: TreeItem[],
): boolean {
  if (parent.type === TreeItemType.WINDOW) return children.length > 0
  return children.some((item) => item.parentUid === parent.uid)
}

/**
 * Moves one or more tree items to a target list position.
 * Handles windows, tabs, notes, mixed descendants, top-level moves, and window child moves.
 *
 * @param {UID[]} itemUIDs - UIDs of the items to move.
 * @param {number} targetIndex - Index in the target containing list where the items will be inserted.
 * @param {UID} [parentUid] - Optional UID of the parent window, tab, or note.
 * @param {UID} [targetWindowUid] - Optional UID of the target window when moving to the window root.
 * @param {boolean} [copy=false] - Whether to copy the items instead of moving.
 * @param {boolean} [includeDescendants=true] - Whether to move selected items with their descendants.
 * @param {boolean} [preserveTabGroups=false] - Whether moved tabs keep their tab groups.
 * @param {boolean} [matchCopiedTabStates=false] - Whether copied tabs open when their originals are open.
 */
export async function moveTreeItems(
  itemUIDs: UID[],
  targetIndex: number,
  parentUid?: UID,
  targetWindowUid?: UID,
  copy: boolean = false,
  includeDescendants: boolean = true,
  preserveTabGroups: boolean = false,
  matchCopiedTabStates: boolean = false,
): Promise<void> {
  itemUIDs = distinctExistingItemUids(itemUIDs)
  if (itemUIDs.length === 0) return

  if (copy) {
    const clonedTabPairs: ClonedTabPair[] = []
    copyTreeItems(
      itemUIDs,
      targetIndex,
      parentUid,
      targetWindowUid,
      includeDescendants,
      true,
      clonedTabPairs,
    )
    if (matchCopiedTabStates) await restoreClonedTabStates(clonedTabPairs)
    return
  }

  if (
    isEffectiveTreeMoveNoOp(
      itemUIDs,
      targetIndex,
      parentUid,
      targetWindowUid,
      includeDescendants,
    )
  ) {
    return
  }

  const privateBoundaryTargetWindow = targetWindowUid
    ? Tree.windowsByUid.get(targetWindowUid)
    : undefined
  if (
    privateBoundaryTargetWindow &&
    moveCrossesPrivateWindowBoundary(
      itemUIDs,
      privateBoundaryTargetWindow,
      includeDescendants,
    )
  ) {
    throw new Error(i18n.t('privateWindowMoveUnsupported'))
  }

  if (moveIncludesBrowserBackedTabs(itemUIDs, includeDescendants)) {
    const preparedMove = prepareItemsForBrowserBackedTreeMove(
      itemUIDs,
      parentUid,
      targetWindowUid,
      includeDescendants,
    )
    if (preparedMove.items.length === 0) return
    if (itemsContainBrowserBackedTabs(preparedMove.items)) {
      await moveTreeItemsIncludingTabs(
        preparedMove.items,
        targetIndex,
        preparedMove.parentUid,
        targetWindowUid,
        preserveTabGroups,
      )
    } else {
      moveNonTabTreeItems(
        itemUIDs,
        targetIndex,
        preparedMove.parentUid,
        targetWindowUid,
        includeDescendants,
      )
    }
    return
  }

  const moveBlocks = buildMoveBlocks(itemUIDs, includeDescendants)
  const requestedItems = moveBlocks.flatMap((block) => block.items)
  const movedItemUids = new Set(requestedItems.map((item) => item.uid))
  const movedTabUids = requestedItems
    .filter((item): item is Tab => item.type === TreeItemType.TAB)
    .map((tab) => tab.uid)
  const targetWindow = targetWindowUid
    ? Tree.windowsByUid.get(targetWindowUid)
    : undefined
  const targetTabGroup = targetWindow
    ? Tree.getDropTabGroup(targetWindow.children, targetIndex, movedItemUids)
    : undefined
  const moved = moveNonTabTreeItems(
    itemUIDs,
    targetIndex,
    parentUid,
    targetWindowUid,
    includeDescendants,
  )
  if (
    moved &&
    targetWindowUid &&
    movedTabUids.length > 0 &&
    !preserveTabGroups
  ) {
    await Tree.applyDropTabGroup(movedTabUids, targetWindowUid, targetTabGroup)
  }
}

function distinctExistingItemUids(itemUids: UID[]): UID[] {
  const seen = new Set<UID>()
  return itemUids.filter((uid) => {
    if (seen.has(uid) || !getItemByUid(uid)) return false
    seen.add(uid)
    return true
  })
}

function isEffectiveTreeMoveNoOp(
  itemUids: UID[],
  targetIndex: number,
  parentUid: UID | undefined,
  targetWindowUid: UID | undefined,
  includeDescendants: boolean,
): boolean {
  const blocks = buildMoveBlocks(itemUids, includeDescendants)
  if (blocks.length !== 1) return false

  const block = blocks[0]
  const destination = getContainerForParent(parentUid, targetWindowUid)
  if (block.children !== destination.children) return false
  if (
    !includeDescendants &&
    getSubtreeEndIndex(block.children, block.startIndex) > block.startIndex + 1
  ) {
    return false
  }

  const expectedParentUid =
    destination.parent?.type === TreeItemType.WINDOW
      ? undefined
      : destination.parent?.uid
  if (block.root.parentUid !== expectedParentUid) return false

  const expectedWindowUid = destination.parent
    ? getWindowUidForParent(destination.parent)
    : targetWindowUid
  if (
    block.root.type !== TreeItemType.WINDOW &&
    block.root.windowUid !== expectedWindowUid
  ) {
    return false
  }

  const movedTabs = block.items.filter(
    (item): item is Tab => item.type === TreeItemType.TAB,
  )
  if (movedTabs.length > 0 && expectedWindowUid) {
    const targetWindow = Tree.windowsByUid.get(expectedWindowUid)
    const targetGroup = targetWindow
      ? Tree.getDropTabGroup(
          targetWindow.children,
          targetIndex,
          new Set(movedTabs.map((tab) => tab.uid)),
        )
      : undefined
    if (movedTabs.some((tab) => tab.tabGroup?.uid !== targetGroup?.uid)) {
      return false
    }
  }

  let adjustedTargetIndex = Math.max(
    0,
    Math.min(targetIndex, destination.children.length),
  )
  if (block.startIndex < adjustedTargetIndex) {
    adjustedTargetIndex -= block.items.length
  }
  return adjustedTargetIndex === block.startIndex
}

/**
 * Checks whether a move would ask Firefox to move a live tab across the
 * normal/private window boundary. Firefox rejects those native tab moves.
 */
function moveCrossesPrivateWindowBoundary(
  itemUIDs: UID[],
  targetWindow: Window,
  includeDescendants: boolean,
): boolean {
  return buildMoveBlocks(itemUIDs, includeDescendants).some((block) =>
    block.items.some((item) => {
      if (
        item.type !== TreeItemType.TAB ||
        (item.state !== State.OPEN && item.state !== State.DISCARDED)
      ) {
        return false
      }

      const sourceWindow = Tree.windowsByUid.get(item.windowUid)
      return (
        sourceWindow !== undefined &&
        sourceWindow.incognito !== targetWindow.incognito
      )
    }),
  )
}

/**
 * Copies tree item blocks into a destination without touching browser state.
 * Browser-backed tabs and windows become saved clones with fresh identities.
 *
 * @param {UID[]} itemUIDs - UIDs of the requested copy roots.
 * @param {number} targetIndex - Destination insertion index.
 * @param {UID} [parentUid] - Optional destination parent UID.
 * @param {UID} [targetWindowUid] - Optional destination window UID.
 * @param {boolean} [includeDescendants=true] - Whether to include descendants.
 * @param {boolean} [emitDelta=true] - Whether to emit a tree replacement.
 * @param {ClonedTabPair[]} [clonedTabPairs] - Receives each copied tab with its source.
 * @returns {UID[]} UIDs of the copied root items.
 */
export function copyTreeItems(
  itemUIDs: UID[],
  targetIndex: number,
  parentUid?: UID,
  targetWindowUid?: UID,
  includeDescendants: boolean = true,
  emitDelta: boolean = true,
  clonedTabPairs?: ClonedTabPair[],
): UID[] {
  const targetWindow = targetWindowUid
    ? Tree.windowsByUid.get(targetWindowUid)
    : undefined
  if (targetWindowUid && !targetWindow) return []

  const requestedParent = parentUid ? getItemByUid(parentUid) : undefined
  if (parentUid && !requestedParent) return []
  if (
    targetWindow &&
    requestedParent &&
    getWindowUidForParent(requestedParent) !== targetWindow.uid
  ) {
    return []
  }

  const destination = getContainerForParent(parentUid, targetWindowUid)
  const moveBlocks = buildMoveBlocks(itemUIDs, includeDescendants)
  if (moveBlocks.length === 0) return []

  const copyingToTopLevel = !destination.parent && !targetWindowUid
  const plannedBlocks = moveBlocks.map((block) => {
    let items = block.items
    if (copyingToTopLevel && blockHasInvalidTopLevelDescendants(block)) {
      items = [block.root]
    }
    const sourceSubtreeSize =
      getSubtreeEndIndex(block.children, block.startIndex) - block.startIndex
    return {
      root: block.root,
      items,
      copiedWithoutDescendants: items.length < sourceSubtreeSize,
    }
  })
  const copiedItems = plannedBlocks.flatMap((block) => block.items)
  if (!canContainTreeItems(destination.parent, copiedItems)) return []

  const effectiveTargetWindowUid = destination.parent
    ? getWindowUidForParent(destination.parent)
    : targetWindowUid
  const effectiveTargetWindow = effectiveTargetWindowUid
    ? Tree.windowsByUid.get(effectiveTargetWindowUid)
    : undefined
  const targetTabGroup = effectiveTargetWindow
    ? Tree.savedTabGroup(
        Tree.getDropTabGroup(
          effectiveTargetWindow.children,
          targetIndex,
          new Set(),
        ),
      )
    : undefined
  const clonedBlocks = cloneTreeItemBlocks(
    plannedBlocks.map((block) => block.items),
  )
  const cloneBySourceUid = new Map<UID, TreeItem>()
  plannedBlocks.forEach((block, blockIndex) => {
    block.items.forEach((sourceItem, itemIndex) => {
      const clone = clonedBlocks[blockIndex]?.[itemIndex]
      if (!clone) return
      cloneBySourceUid.set(sourceItem.uid, clone)
      if (clonedTabPairs) {
        collectClonedTabPairs(sourceItem, clone, clonedTabPairs)
      }
    })
  })
  const copiedRoots = new Set(plannedBlocks.map((block) => block.root.uid))
  let insertionIndex = Math.max(
    0,
    Math.min(targetIndex, destination.children.length),
  )
  const copiedRootUids: UID[] = []
  const replacedCloneGroupUids = new Set<UID>()

  clonedBlocks.forEach((clonedItems, blockIndex) => {
    const root = clonedItems[0]
    if (!root) return
    const sourceRoot = plannedBlocks[blockIndex].root
    const preservesSelectedChild =
      !includeDescendants &&
      Settings.values.tryToMaintainHierarchyOfDraggedItems &&
      plannedBlocks.some((block) => block.root.parentUid === sourceRoot.uid)
    if (
      plannedBlocks[blockIndex].copiedWithoutDescendants &&
      root.type !== TreeItemType.WINDOW &&
      !preservesSelectedChild
    ) {
      root.isParent = false
      root.collapsed = false
    }

    const selectedParent =
      !includeDescendants &&
      Settings.values.tryToMaintainHierarchyOfDraggedItems &&
      sourceRoot.parentUid &&
      copiedRoots.has(sourceRoot.parentUid)
        ? cloneBySourceUid.get(sourceRoot.parentUid)
        : undefined

    updateMovedBlockHierarchy(
      clonedItems,
      selectedParent ?? destination.parent,
      effectiveTargetWindowUid,
    )
    if (selectedParent) selectedParent.isParent = true
    if (targetTabGroup) {
      for (const item of clonedItems) {
        if (item.type === TreeItemType.TAB) {
          if (item.tabGroup) replacedCloneGroupUids.add(item.tabGroup.uid)
          item.tabGroup = Tree.savedTabGroup(targetTabGroup)
        }
      }
    }
    destination.children.splice(insertionIndex, 0, ...clonedItems)
    insertionIndex += clonedItems.length
    copiedRootUids.push(root.uid)
  })

  for (const groupUid of replacedCloneGroupUids) {
    const groupStillUsed = [...Tree.tabsByUid.values()].some(
      (tab) => tab.tabGroup?.uid === groupUid,
    )
    if (!groupStillUsed) Tree.existingUidsSet.delete(groupUid)
  }

  if (destination.parent) destination.parent.isParent = true
  Tree.recomputeSessionTree(false)
  if (emitDelta) {
    publishTreeReplaced()
  }
  return copiedRootUids
}

/**
 * Checks whether a requested tree item move includes live browser-backed tabs.
 *
 * @param {UID[]} itemUIDs - UIDs of the requested move roots.
 * @param {boolean} includeDescendants - Whether descendants should be included in the check.
 * @returns {boolean} Whether the move includes an open or discarded tab.
 */
function moveIncludesBrowserBackedTabs(
  itemUIDs: UID[],
  includeDescendants: boolean,
): boolean {
  const moveBlocks = buildMoveBlocks(itemUIDs, includeDescendants)
  return moveBlocks.some((block) => itemsContainBrowserBackedTabs(block.items))
}

/**
 * Checks whether a list of tree items contains open or discarded tabs.
 *
 * @param {TreeItem[]} items - Tree items to inspect.
 * @returns {boolean} Whether any item is backed by a live browser tab.
 */
function itemsContainBrowserBackedTabs(items: TreeItem[]): boolean {
  return items.some(
    (item) =>
      item.type === TreeItemType.TAB &&
      (item.state === State.OPEN || item.state === State.DISCARDED),
  )
}

/**
 * Prepares a browser-backed tree item move without mutating until validation passes.
 * Handles descendant drops, self drops, top-level restrictions, and root-only moves.
 *
 * @param {UID[]} itemUIDs - UIDs of the requested move roots.
 * @param {UID | undefined} parentUid - Requested parent UID for the move.
 * @param {UID | undefined} targetWindowUid - Target window UID for window child moves.
 * @param {boolean} includeDescendants - Whether selected roots should move with descendants.
 * @returns {{ items: TreeItem[]; parentUid: UID | undefined }} Prepared items and effective parent UID.
 */
function prepareItemsForBrowserBackedTreeMove(
  itemUIDs: UID[],
  parentUid: UID | undefined,
  targetWindowUid: UID | undefined,
  includeDescendants: boolean,
): { items: TreeItem[]; parentUid: UID | undefined } {
  let effectiveParentUid = parentUid
  let destination = getContainerForParent(effectiveParentUid, targetWindowUid)
  const moveBlocks = buildMoveBlocks(itemUIDs, includeDescendants)
  if (moveBlocks.length === 0)
    return { items: [], parentUid: effectiveParentUid }
  const ancestryBlocks = includeDescendants
    ? moveBlocks
    : buildMoveBlocks(itemUIDs)
  const blocksToMoveWithoutDescendants = new Set<MoveBlock>()

  const movingToTopLevel = !destination.parent && !targetWindowUid
  const destinationParent = destination.parent
  const blocksDroppedOntoDescendants = destinationParent
    ? blocksContainingDestination(destinationParent, ancestryBlocks)
    : []
  const blocksDroppedOntoMovedRoots = destinationParent
    ? moveBlocks.filter((block) => destinationParent.uid === block.root.uid)
    : []

  if (
    blocksDroppedOntoDescendants.length > 0 &&
    !Settings.values.allowDropOntoDescendantItems
  ) {
    return { items: [], parentUid: effectiveParentUid }
  }

  if (!includeDescendants) {
    for (const block of moveBlocks) {
      if (destinationParent?.uid === block.root.uid) {
        // Dropping relative to a detached root should use the root's old parent
        // because the root will no longer be a parent of its former children.
        effectiveParentUid = block.root.parentUid
      }
      blocksToMoveWithoutDescendants.add(block)
    }
  } else if (movingToTopLevel) {
    for (const block of moveBlocks) {
      if (blockHasInvalidTopLevelDescendants(block)) {
        // Tabs cannot live at the top level, so keep invalid descendants in
        // their current container and move only the requested root.
        blocksToMoveWithoutDescendants.add(block)
      }
    }
  }
  if (includeDescendants) {
    for (const block of [
      ...blocksDroppedOntoDescendants,
      ...blocksDroppedOntoMovedRoots,
    ]) {
      if (destinationParent?.uid === block.root.uid) {
        // Dropping onto the root itself means "drop relative to where the root
        // used to be" after descendants are detached.
        effectiveParentUid = block.root.parentUid
      }
      blocksToMoveWithoutDescendants.add(block)
    }
  }
  destination = getContainerForParent(effectiveParentUid, targetWindowUid)
  // Validate against the planned root-only blocks before mutating live parent
  // metadata. Rejected browser-backed moves must leave the tree untouched.
  const preparedMoveBlocks = moveBlocks.map((block) =>
    blocksToMoveWithoutDescendants.has(block)
      ? { ...block, items: [block.root] }
      : block,
  )
  const rootsMovedWithoutDescendants = new Set(
    [...blocksToMoveWithoutDescendants].map((block) => block.root.uid),
  )
  if (
    !isValidDestination(
      destination.parent,
      preparedMoveBlocks,
      rootsMovedWithoutDescendants,
    )
  ) {
    return { items: [], parentUid: effectiveParentUid }
  }
  if (includeDescendants) {
    for (const block of blocksToMoveWithoutDescendants) {
      prepareBlockForMoveWithoutDescendants(block)
    }
  } else {
    prepareExplicitItemsForMoveWithoutDescendants(itemUIDs)
  }

  return {
    items: preparedMoveBlocks.flatMap((block) => block.items),
    parentUid: effectiveParentUid,
  }
}

/**
 * Moves tree items that do not require browser tab movement.
 * Handles top-level moves, window child moves, and parent metadata updates.
 *
 * @param {UID[]} itemUIDs - UIDs of the items to move.
 * @param {number} targetIndex - Index in the destination list where items should be inserted.
 * @param {UID} [parentUid] - Optional destination parent UID.
 * @param {UID} [targetWindowUid] - Optional target window UID for window child moves.
 * @param {boolean} [includeDescendants=true] - Whether to move roots with their descendants.
 */
function moveNonTabTreeItems(
  itemUIDs: UID[],
  targetIndex: number,
  parentUid?: UID,
  targetWindowUid?: UID,
  includeDescendants: boolean = true,
): boolean {
  let effectiveParentUid = parentUid
  let destination = getContainerForParent(effectiveParentUid, targetWindowUid)
  const moveBlocks = buildMoveBlocks(itemUIDs, includeDescendants)
  if (moveBlocks.length === 0) return false
  const ancestryBlocks = includeDescendants
    ? moveBlocks
    : buildMoveBlocks(itemUIDs)
  const originalParentUidByUid = new Map(
    moveBlocks.map((block) => [block.root.uid, block.root.parentUid] as const),
  )
  const movingToTopLevel = !destination.parent && !targetWindowUid
  const destinationParent = destination.parent
  const blocksDroppedOntoDescendants = destinationParent
    ? blocksContainingDestination(destinationParent, ancestryBlocks)
    : []

  if (
    blocksDroppedOntoDescendants.length > 0 &&
    !Settings.values.allowDropOntoDescendantItems
  ) {
    return false
  }

  if (!includeDescendants) {
    for (const block of moveBlocks) {
      if (destinationParent?.uid === block.root.uid) {
        // Dropping relative to a detached root should use the root's old parent
        // because the root will no longer be a parent of its former children.
        effectiveParentUid = block.root.parentUid
      }
    }
  } else if (movingToTopLevel) {
    for (const block of moveBlocks) {
      if (blockHasInvalidTopLevelDescendants(block)) {
        prepareBlockForMoveWithoutDescendants(block)
      }
    }
  }
  if (includeDescendants) {
    for (const block of blocksDroppedOntoDescendants) {
      if (destinationParent?.uid === block.root.uid) {
        effectiveParentUid = block.root.parentUid
      }
      prepareBlockForMoveWithoutDescendants(block)
    }
  }
  destination = getContainerForParent(effectiveParentUid, targetWindowUid)
  const rootsMovedWithoutDescendants = includeDescendants
    ? new Set<UID>()
    : new Set(moveBlocks.map((block) => block.root.uid))
  if (
    !isValidDestination(
      destination.parent,
      moveBlocks,
      rootsMovedWithoutDescendants,
    )
  ) {
    return false
  }
  if (!includeDescendants) {
    prepareExplicitItemsForMoveWithoutDescendants(itemUIDs)
  }

  let adjustedTargetIndex = Math.max(
    0,
    Math.min(targetIndex, destination.children.length),
  )

  const removalBlocks = [...moveBlocks].sort((a, b) => {
    if (a.children === b.children) return b.startIndex - a.startIndex
    return 0
  })
  const emptiedSourceWindows = new Set<Window>()

  for (const block of removalBlocks) {
    const sourceWindow =
      block.root.type !== TreeItemType.WINDOW && block.root.windowUid
        ? Tree.windowsByUid.get(block.root.windowUid)
        : undefined
    if (
      block.children === destination.children &&
      block.startIndex < adjustedTargetIndex
    ) {
      adjustedTargetIndex -= block.items.length
    }
    block.children.splice(block.startIndex, block.items.length)
    const oldParent = block.root.parentUid
      ? getItemByUid(block.root.parentUid)
      : undefined
    if (oldParent)
      oldParent.isParent = hasChildrenInContainer(oldParent, block.children)
    if (
      sourceWindow &&
      sourceWindow.children !== destination.children &&
      sourceWindow.children.length === 0
    ) {
      emptiedSourceWindows.add(sourceWindow)
    }
  }

  const orderedMoveBlocks = orderTabMoveBlocksByPinnedState(moveBlocks)
  const movingItems = orderedMoveBlocks.flatMap((block) => block.items)
  const pinnedBoundaryIndex = pinnedBoundaryInsertionIndex(
    destination.children,
    adjustedTargetIndex,
    movingItems,
  )
  if (pinnedBoundaryIndex !== adjustedTargetIndex) {
    adjustedTargetIndex = pinnedBoundaryIndex
    destination = getContainerForParent(undefined, targetWindowUid)
  }
  const movedItemUids = new Set(movingItems.map((item) => item.uid))
  destination.children.splice(adjustedTargetIndex, 0, ...movingItems)

  for (const block of moveBlocks) {
    const originalParentUid = originalParentUidByUid.get(block.root.uid)
    const selectedParent =
      Settings.values.tryToMaintainHierarchyOfDraggedItems &&
      originalParentUid &&
      movedItemUids.has(originalParentUid)
        ? getItemByUid(originalParentUid)
        : undefined
    updateMovedBlockHierarchy(
      block.items,
      selectedParent ?? destination.parent,
      targetWindowUid,
    )
    if (selectedParent) selectedParent.isParent = true
  }
  if (destination.parent) destination.parent.isParent = true
  for (const window of emptiedSourceWindows) {
    Tree.removeWindow(window.uid)
  }

  Tree.recomputeSessionTree(false)
  publishTreeReplaced()
  return true
}

function pinnedBoundaryInsertionIndex(
  destinationItems: TreeItem[],
  requestedIndex: number,
  movingItems: TreeItem[],
): number {
  const movingTabs = movingItems.filter(
    (item): item is Tab => item.type === TreeItemType.TAB,
  )
  if (movingTabs.length === 0) return requestedIndex

  if (movingTabs.some((tab) => !tab.pinned)) {
    const lastPinnedIndex = destinationItems.findLastIndex(
      (item) => item.type === TreeItemType.TAB && item.pinned,
    )
    return Math.max(requestedIndex, lastPinnedIndex + 1)
  }

  const firstUnpinnedIndex = destinationItems.findIndex(
    (item) => item.type === TreeItemType.TAB && !item.pinned,
  )
  return firstUnpinnedIndex === -1
    ? requestedIndex
    : Math.min(requestedIndex, firstUnpinnedIndex)
}

function orderTabMoveBlocksByPinnedState(moveBlocks: MoveBlock[]): MoveBlock[] {
  const tabBlocks = moveBlocks
    .filter(
      (block): block is MoveBlock & { root: Tab } =>
        block.root.type === TreeItemType.TAB,
    )
    .sort((a, b) => Number(!a.root.pinned) - Number(!b.root.pinned))
  let tabBlockIndex = 0

  return moveBlocks.map((block) =>
    block.root.type === TreeItemType.TAB ? tabBlocks[tabBlockIndex++] : block,
  )
}

/**
 * Moves tree items when the requested move includes live browser-backed tabs.
 * Uses browser tab movement for tabs and then replays non-tab items into place.
 *
 * @param {TreeItem[]} requestedItems - Prepared items to move.
 * @param {number} targetIndex - Index in the target window child list.
 * @param {UID | undefined} parentUid - Effective parent UID for moved root items.
 * @param {UID | undefined} targetWindowUid - Target window UID for the move.
 */
async function moveTreeItemsIncludingTabs(
  requestedItems: TreeItem[],
  targetIndex: number,
  parentUid: UID | undefined,
  targetWindowUid: UID | undefined,
  preserveTabGroups: boolean = false,
): Promise<void> {
  if (requestedItems.length === 0) return
  if (!targetWindowUid) {
    console.error('moveTreeItems: target window is required when moving tabs')
    return
  }

  const targetWindow = Tree.windowsByUid.get(targetWindowUid)
  if (!targetWindow) {
    console.error(
      `moveTreeItems: Target window with UID ${targetWindowUid} not found`,
    )
    return
  }

  let tabTargetIndex = targetIndex
  if (tabTargetIndex < 0 || tabTargetIndex > targetWindow.children.length) {
    console.error(
      `moveTreeItems: Invalid target index ${targetIndex} for window ${targetWindowUid}`,
    )
    tabTargetIndex = targetWindow.children.length
  }

  const movedItemUids = new Set(requestedItems.map((item) => item.uid))
  const targetTabGroup = Tree.getDropTabGroup(
    targetWindow.children,
    tabTargetIndex,
    movedItemUids,
  )
  const originalParentUidByUid = new Map(
    requestedItems.map((item) => [item.uid, item.parentUid] as const),
  )
  const originalOrderByUid = new Map(
    requestedItems.map((item, index) => [item.uid, index] as const),
  )
  const tabs = requestedItems
    .filter((item): item is Tab => item.type === TreeItemType.TAB)
    .sort(compareTabsByTreeOrder)
  const originalTabGroupsByUid = new Map(
    tabs.map(
      (tab) =>
        [
          tab.uid,
          tab.tabGroup ? structuredClone(tab.tabGroup) : undefined,
        ] as const,
    ),
  )
  const nonTabItems = requestedItems.filter(
    (item) => item.type !== TreeItemType.TAB,
  )

  const newUidMapping: Map<UID, UID> = new Map()
  const updatedWindows: Set<UID> = new Set([targetWindowUid])

  for (const tab of tabs) {
    updatedWindows.add(tab.windowUid)
    const isPinned = tab.pinned || false
    let originalTargetIndex = tabTargetIndex
    let targetIndexAdjusted = false
    if (isPinned) {
      const lastPinnedIndex = targetWindow.children.findLastIndex(
        (item) => item.type === TreeItemType.TAB && item.pinned,
      )
      if (lastPinnedIndex + 1 < tabTargetIndex) {
        tabTargetIndex = lastPinnedIndex + 1
        targetIndexAdjusted = true
      }
    } else {
      const lastPinnedIndex = targetWindow.children.findLastIndex(
        (item) => item.type === TreeItemType.TAB && item.pinned,
      )
      if (lastPinnedIndex !== -1 && tabTargetIndex <= lastPinnedIndex) {
        tabTargetIndex = lastPinnedIndex + 1
        targetIndexAdjusted = true
      }
    }

    const sourceIndex = targetWindow.children.findIndex(
      (item) => item.uid === tab.uid,
    )
    if (tab.windowUid === targetWindowUid && sourceIndex < tabTargetIndex) {
      // Moving downward inside the same window shifts the browser target left
      // once the source tab is removed.
      tabTargetIndex--
    }

    let newParentUid: UID | undefined = undefined
    if (
      Settings.values.tryToMaintainHierarchyOfDraggedItems &&
      originalParentUidByUid.get(tab.uid) &&
      newUidMapping.has(originalParentUidByUid.get(tab.uid) as UID)
    ) {
      newParentUid = newUidMapping.get(
        originalParentUidByUid.get(tab.uid) as UID,
      )
    }

    const newTabUid = await Tree.moveTab(
      tab.uid,
      targetWindowUid,
      tabTargetIndex,
      targetIndexAdjusted ? undefined : (newParentUid ?? parentUid),
      false,
      false,
    )
    if (newTabUid) newUidMapping.set(tab.uid, newTabUid)
    if (targetIndexAdjusted) {
      if (tabTargetIndex <= originalTargetIndex) originalTargetIndex++
      if (
        tab.windowUid === targetWindowUid &&
        sourceIndex < originalTargetIndex
      ) {
        originalTargetIndex--
      }
      tabTargetIndex = originalTargetIndex
    } else {
      tabTargetIndex++
    }
  }

  Tree.recomputeSessionTree(false)

  if (Settings.values.tryToMaintainCollapsedStateOfDraggedItems) {
    for (const tab of tabs) {
      if (!tab.collapsed) continue
      const newTabUid = newUidMapping.get(tab.uid)
      if (!newTabUid) continue
      const newTab = Tree.tabsByUid.get(newTabUid)
      if (!newTab) continue
      if (newTab.isParent) Tree.toggleCollapseTab(newTabUid, false)
    }
  }

  nonTabItems.forEach((item, index) => {
    const currentItem = getItemByUid(item.uid)
    if (!currentItem) return
    // Tabs are moved first through the browser API. Non-tabs are replayed
    // afterward at their original relative positions in the requested block.
    moveNonTabTreeItems(
      [currentItem.uid],
      targetIndex + (originalOrderByUid.get(item.uid) ?? tabs.length + index),
      getMovedTreeItemParentUid(
        originalParentUidByUid.get(currentItem.uid),
        movedItemUids,
        parentUid,
      ),
      targetWindowUid,
      false,
    )
  })

  const movedTabUids = tabs.map((tab) => newUidMapping.get(tab.uid) ?? tab.uid)
  const movedTabSourceGroups = new Map(
    tabs.map(
      (tab, index) =>
        [movedTabUids[index], originalTabGroupsByUid.get(tab.uid)] as const,
    ),
  )
  if (!preserveTabGroups) {
    await Tree.applyDropTabGroup(
      movedTabUids,
      targetWindowUid,
      targetTabGroup,
      movedTabSourceGroups,
    )
  }

  for (const windowUid of updatedWindows) {
    const window = Tree.windowsByUid.get(windowUid)
    if (window) {
      emitTreeDelta({
        op: 'windowUpdated',
        window: structuredClone(window),
      })
    }
  }
}

/**
 * Resolves the parent UID for a moved non-tab item after tab roots are moved.
 *
 * @param {UID | undefined} originalParentUid - The item's parent UID before the move.
 * @param {Set<UID>} movedItemUids - UIDs included in the current move.
 * @param {UID | undefined} dropParentUid - Parent UID requested by the drop target.
 * @returns {UID | undefined} The parent UID to use for the moved item.
 */
function getMovedTreeItemParentUid(
  originalParentUid: UID | undefined,
  movedItemUids: Set<UID>,
  dropParentUid: UID | undefined,
): UID | undefined {
  return originalParentUid && movedItemUids.has(originalParentUid)
    ? originalParentUid
    : dropParentUid
}

/**
 * Compares tabs by their current order in the session tree.
 * Tabs in earlier top-level windows sort before tabs in later windows.
 *
 * @param {Tab} a - First tab to compare.
 * @param {Tab} b - Second tab to compare.
 * @returns {number} Sort order by window and child index.
 */
function compareTabsByTreeOrder(a: Tab, b: Tab): number {
  const winIndexA = Tree.Items.findIndex((item) => item.uid === a.windowUid)
  const winIndexB = Tree.Items.findIndex((item) => item.uid === b.windowUid)
  if (winIndexA === -1 || winIndexB === -1) return 0
  if (winIndexA !== winIndexB) return winIndexA - winIndexB

  const window = Tree.windowsByUid.get(a.windowUid)
  if (!window) return 0
  const indexA = window.children.findIndex((item) => item.uid === a.uid)
  const indexB = window.children.findIndex((item) => item.uid === b.uid)
  if (indexA === -1 || indexB === -1) return 0
  return indexA - indexB
}

export async function duplicateTreeItems(
  itemUIDs: UID[],
  includeDescendants = false,
): Promise<void> {
  const moveBlocks = buildMoveBlocks(itemUIDs, includeDescendants)
  if (moveBlocks.length === 0) return

  const insertionBlocks = [...moveBlocks].sort((a, b) => {
    if (a.children === b.children) return b.startIndex - a.startIndex
    return 0
  })
  const clonedBlocks = cloneTreeItemBlocks(
    insertionBlocks.map((block) => block.items),
  )
  const clonedParentUids = new Set(
    clonedBlocks
      .flat()
      .map((item) => item.parentUid)
      .filter((uid): uid is UID => uid !== undefined),
  )
  const clonedTabPairs: ClonedTabPair[] = []

  insertionBlocks.forEach((block, blockIndex) => {
    const insertionIndex =
      includeDescendants || block.root.type === TreeItemType.WINDOW
        ? block.startIndex + block.items.length
        : getSubtreeEndIndex(block.children, block.startIndex)
    const duplicates = clonedBlocks[blockIndex]
    if (
      !includeDescendants &&
      block.root.type !== TreeItemType.WINDOW &&
      !clonedParentUids.has(duplicates[0].uid)
    ) {
      duplicates[0].isParent = false
      duplicates[0].collapsed = false
    }
    block.children.splice(insertionIndex, 0, ...duplicates)
    block.items.forEach((source, index) => {
      collectClonedTabPairs(source, duplicates[index], clonedTabPairs)
    })
  })

  Tree.recomputeSessionTree(false)
  publishTreeReplaced()

  if (Settings.values.duplicatedItemState === 'match-original') {
    await restoreClonedTabStates(clonedTabPairs)
  }
}

export async function deleteTreeItems(itemUIDs: UID[]): Promise<void> {
  const selectedUids = new Set(itemUIDs)
  const selectedWindowUids = new Set(
    itemUIDs.filter((uid) => Tree.windowsByUid.has(uid)),
  )
  const items = [...selectedUids]
    .map((uid) => Tree.getItemByUid(uid))
    .filter((item): item is TreeItem => Boolean(item))
    .filter(
      (item) =>
        item.type === TreeItemType.WINDOW ||
        !item.windowUid ||
        !selectedWindowUids.has(item.windowUid),
    )
    .sort((left, right) => (right.indentLevel ?? 0) - (left.indentLevel ?? 0))

  if (items.length === 0) return

  let failedCount = 0
  for (const item of items) {
    try {
      const current = Tree.getItemByUid(item.uid)
      if (!current) continue
      if (current.type === TreeItemType.WINDOW) {
        await Tree.closeWindow(
          { windowId: current.id, windowUid: current.uid },
          false,
          false,
        )
      } else if (current.type === TreeItemType.TAB) {
        await Tree.closeTab(
          { tabId: current.id, tabUid: current.uid },
          false,
          false,
        )
      } else if (current.type === TreeItemType.NOTE) {
        Tree.removeNote(current.uid, false, false)
      } else {
        Tree.removeSeparator(current.uid, false, false)
      }
    } catch (error) {
      failedCount += 1
      console.error(`Failed to delete tree item ${item.uid}:`, error)
    }
  }

  Tree.recomputeSessionTree(false)
  publishTreeReplaced()

  if (failedCount > 0) {
    throw new Error(
      i18n.t('treeDeleteFailed', [
        formatNumber(failedCount),
        formatNumber(items.length),
      ]),
    )
  }
}

export interface ClonedTabPair {
  source: Tab
  clone: Tab
  fromDuplicatedWindow: boolean
}

function collectClonedTabPairs(
  source: TreeItem,
  clone: TreeItem,
  pairs: ClonedTabPair[],
  fromDuplicatedWindow: boolean = false,
): void {
  if (source.type === TreeItemType.TAB && clone.type === TreeItemType.TAB) {
    pairs.push({ source, clone, fromDuplicatedWindow })
    return
  }
  if (
    source.type !== TreeItemType.WINDOW ||
    clone.type !== TreeItemType.WINDOW
  ) {
    return
  }

  source.children.forEach((sourceChild, index) => {
    collectClonedTabPairs(sourceChild, clone.children[index], pairs, true)
  })
}

async function restoreClonedTabStates(pairs: ClonedTabPair[]): Promise<void> {
  const orderedPairs = [...pairs].sort((a, b) => {
    if (
      a.fromDuplicatedWindow &&
      b.fromDuplicatedWindow &&
      a.clone.windowUid === b.clone.windowUid
    ) {
      const statePriority =
        clonedWindowRestorePriority(a.source) -
        clonedWindowRestorePriority(b.source)
      if (statePriority !== 0) return statePriority
    }
    return compareTabsByTreeOrder(a.clone, b.clone)
  })
  const restoredDuplicatedWindowUids = new Set<UID>()
  const blockedDuplicatedWindowUids = new Set<UID>()
  let firstError: unknown

  for (const { source, clone, fromDuplicatedWindow } of orderedPairs) {
    if (source.state !== State.OPEN && source.state !== State.DISCARDED) {
      continue
    }
    if (
      fromDuplicatedWindow &&
      blockedDuplicatedWindowUids.has(clone.windowUid)
    ) {
      continue
    }
    if (
      fromDuplicatedWindow &&
      source.state === State.DISCARDED &&
      !restoredDuplicatedWindowUids.has(clone.windowUid)
    ) {
      blockedDuplicatedWindowUids.add(clone.windowUid)
      firstError ??= new Error(i18n.t('duplicatedWindowNotOpened'))
      continue
    }
    try {
      await Tree.openTab({
        tabUid: clone.uid,
        windowUid: clone.windowUid,
        url: clone.url,
        discarded: source.state === State.DISCARDED,
        active: isActiveOpenTab(source),
      })
      if (clone.state !== source.state) {
        throw new Error(i18n.t('duplicatedTabStateMismatch', [clone.uid]))
      }
      if (fromDuplicatedWindow && source.state === State.OPEN) {
        restoredDuplicatedWindowUids.add(clone.windowUid)
      }
    } catch (error) {
      await rollbackFailedClonedTabOpen(clone)
      firstError ??= error
    }
  }

  if (firstError) throw firstError
}

function clonedWindowRestorePriority(tab: Tab): number {
  if (isActiveOpenTab(tab)) return 0
  if (tab.state === State.OPEN) return 1
  if (tab.state === State.DISCARDED) return 2
  return 3
}

async function rollbackFailedClonedTabOpen(tab: Tab): Promise<void> {
  if (tab.state === State.SAVED) return
  const tabId = tab.id
  const window = Tree.windowsByUid.get(tab.windowUid)
  const liveTabs = window
    ? Tree.getTabs(window.children).filter(
        (candidate) =>
          candidate.state === State.OPEN || candidate.state === State.DISCARDED,
      )
    : []

  if (window && liveTabs.length === 1) {
    const windowId = window.id
    Tree.saveWindow(window.uid)
    if (windowId >= 0) {
      await browser.windows.remove(windowId).catch((error) => {
        console.error('Failed to close a partially duplicated window:', error)
      })
    }
    return
  }

  Tree.setTabSaved(tab.uid)
  if (tabId >= 0) {
    await browser.tabs.remove(tabId).catch((error) => {
      console.error('Failed to close a partially duplicated tab:', error)
    })
  }
}

function isActiveOpenTab(tab: Tab): boolean {
  return tab.state === State.OPEN && tab.active === true
}

export async function treeItemIndentIncrease(itemUIDs: UID[]): Promise<void> {
  await holdTreeReplaced(() => increaseIndentOfItems(itemUIDs))
}

async function increaseIndentOfItems(itemUIDs: UID[]): Promise<void> {
  const separatorUids: UID[] = []

  for (const uid of itemUIDs) {
    const location = findItemLocation(uid)
    if (!location) continue

    if (location.item.type === TreeItemType.SEPARATOR) {
      separatorUids.push(uid)
      continue
    }
    if (location.index === 0) continue

    const previous = findPreviousSiblingAtSameIndent(
      location.children,
      location.index,
      location.item.indentLevel ?? 0,
    )
    if (!previous || previous.type === TreeItemType.SEPARATOR) continue

    const targetWindowUid =
      previous.type === TreeItemType.WINDOW
        ? previous.uid
        : Tree.getWindowUidForParent(previous)
    const targetIndex =
      previous.type === TreeItemType.WINDOW
        ? previous.children.length
        : location.index

    await Tree.moveTreeItems(
      [uid],
      targetIndex,
      previous.uid,
      targetWindowUid,
      false,
      includeChildrenWhenIndenting(location.item),
      true,
    )
  }

  if (separatorUids.length) Tree.separatorIndentIncrease(separatorUids)
}

export async function treeItemIndentDecrease(itemUIDs: UID[]): Promise<void> {
  await holdTreeReplaced(() => decreaseIndentOfItems(itemUIDs))
}

async function decreaseIndentOfItems(itemUIDs: UID[]): Promise<void> {
  for (const uid of itemUIDs) {
    const location = findItemLocation(uid)
    if (!location) continue

    if (location.item.parentUid) {
      await decreaseItemFromParent(
        location.item,
        includeChildrenWhenIndenting(location.item),
      )
    } else if (
      location.item.type !== TreeItemType.WINDOW &&
      location.item.windowUid
    ) {
      await decreaseItemFromWindowRoot(
        location.item,
        includeChildrenWhenIndenting(location.item),
      )
    }
  }
}

function includeChildrenWhenIndenting(item: TreeItem): boolean {
  const setting = Settings.values.includeChildrenOfSelectedItemsWhenIndenting
  if (setting === 'always') return true
  if (setting === 'never') return false
  return item.collapsed === true
}

interface TreeItemCloneContext {
  itemUidMap: Map<UID, UID>
  tabGroupUidMap: Map<UID, UID>
}

function cloneTreeItemBlocks(blocks: TreeItem[][]): TreeItem[][] {
  const context: TreeItemCloneContext = {
    itemUidMap: new Map(),
    tabGroupUidMap: new Map(),
  }
  for (const item of blocks.flat()) reserveCloneIdentity(item, context)
  return blocks.map((items) =>
    items.map((item) => cloneTreeItem(item, context)),
  )
}

function reserveCloneIdentity(
  item: TreeItem,
  context: TreeItemCloneContext,
): void {
  context.itemUidMap.set(item.uid, Utils.createUid(Tree.existingUidsSet))
  if (
    item.type === TreeItemType.TAB &&
    item.tabGroup &&
    !context.tabGroupUidMap.has(item.tabGroup.uid)
  ) {
    context.tabGroupUidMap.set(
      item.tabGroup.uid,
      Utils.createUid(Tree.existingUidsSet),
    )
  }
  if (item.type === TreeItemType.WINDOW) {
    for (const child of item.children) reserveCloneIdentity(child, context)
  }
}

function cloneTreeItem<T extends TreeItem>(
  item: T,
  context: TreeItemCloneContext,
): T {
  const clone = structuredClone(item) as T
  applyClonedTreeItemIdentity(clone, item, context)
  registerClonedTreeItem(clone)
  return clone
}

function applyClonedTreeItemIdentity(
  clone: TreeItem,
  source: TreeItem,
  context: TreeItemCloneContext,
): void {
  clone.uid = context.itemUidMap.get(source.uid)!
  clone.selected = false
  clone.parentUid = source.parentUid
    ? (context.itemUidMap.get(source.parentUid) ?? source.parentUid)
    : undefined

  if (
    clone.type === TreeItemType.WINDOW &&
    source.type === TreeItemType.WINDOW
  ) {
    clone.id = -1
    clone.state = State.SAVED
    clone.active = false
    clone.activeTabId = undefined
    clone.savedActiveTabUid = source.savedActiveTabUid
      ? context.itemUidMap.get(source.savedActiveTabUid)
      : undefined
    clone.children.forEach((child, index) => {
      applyClonedTreeItemIdentity(child, source.children[index], context)
      child.windowUid = clone.uid
    })
    return
  }

  if (clone.type === TreeItemType.TAB && source.type === TreeItemType.TAB) {
    clone.id = -1
    clone.state = State.SAVED
    clone.active = false
    clone.tabGroup = source.tabGroup
      ? {
          ...structuredClone(source.tabGroup),
          uid: context.tabGroupUidMap.get(source.tabGroup.uid)!,
          id: -1,
        }
      : undefined
  }
}

function registerClonedTreeItem(item: TreeItem): void {
  Tree.existingUidsSet.add(item.uid)
  if (item.type === TreeItemType.WINDOW) {
    Tree.windowsByUid.set(item.uid, item)
    for (const child of item.children) registerClonedTreeItem(child)
  } else if (item.type === TreeItemType.TAB) {
    Tree.tabsByUid.set(item.uid, item)
    if (item.tabGroup) Tree.existingUidsSet.add(item.tabGroup.uid)
  } else if (item.type === TreeItemType.NOTE) {
    Tree.notesByUid.set(item.uid, item)
  } else {
    Tree.separatorsByUid.set(item.uid, item)
  }
}

function findPreviousSiblingAtSameIndent(
  items: TreeItem[],
  index: number,
  indentLevel: number,
): TreeItem | undefined {
  for (let i = index - 1; i >= 0; i--) {
    const itemIndent = items[i].indentLevel ?? 0
    if (itemIndent === indentLevel) return items[i]
    if (itemIndent < indentLevel) return undefined
  }
  return undefined
}

async function decreaseItemFromParent(
  item: TreeItem,
  includeDescendants: boolean,
): Promise<void> {
  if (!item.parentUid) return
  const parent = getItemByUid(item.parentUid)
  if (!parent) return
  const parentLocation = findItemLocation(parent.uid)
  if (!parentLocation) return

  const targetIndex = getSubtreeEndIndex(
    parentLocation.children,
    parentLocation.index,
  )
  const targetWindowUid =
    parent.type === TreeItemType.WINDOW
      ? parent.uid
      : Tree.getWindowUidForParent(parent)
  const newParentUid =
    parent.type === TreeItemType.WINDOW ? undefined : parent.parentUid

  await Tree.moveTreeItems(
    [item.uid],
    targetIndex,
    newParentUid,
    targetWindowUid,
    false,
    includeDescendants,
    true,
  )
}

async function decreaseItemFromWindowRoot(
  item: TreeItem,
  includeDescendants: boolean,
): Promise<void> {
  if (
    item.type !== TreeItemType.TAB &&
    item.type !== TreeItemType.NOTE &&
    item.type !== TreeItemType.SEPARATOR
  ) {
    return
  }
  if (!item.windowUid) return
  const window = Tree.windowsByUid.get(item.windowUid)
  if (!window) return
  const windowLocation = findItemLocation(window.uid)
  if (!windowLocation) return

  await Tree.moveTreeItems(
    [item.uid],
    getSubtreeEndIndex(windowLocation.children, windowLocation.index),
    window.parentUid,
    undefined,
    false,
    includeDescendants,
    true,
  )
}

function buildMoveBlocks(
  itemUIDs: UID[],
  includeDescendants: boolean = true,
): MoveBlock[] {
  const selected = new Set(itemUIDs)
  const locations = [...selected]
    .map((uid) => findItemLocation(uid))
    .filter((location): location is ItemLocation => Boolean(location))
    .filter((location) => !isInsideSelectedWindow(location.item, selected))
    .filter(
      (location) =>
        !includeDescendants || !hasSelectedAncestor(location.item, selected),
    )

  locations.sort((a, b) => {
    if (a.children === b.children) return a.index - b.index
    return 0
  })

  const uidMapFor = createUidMapLookup()
  return locations.map((location) => {
    const endIndex = includeDescendants
      ? getSubtreeEndIndex(
          location.children,
          location.index,
          uidMapFor(location.children),
        )
      : location.index + 1
    return {
      root: location.item,
      children: location.children,
      startIndex: location.index,
      items: location.children.slice(location.index, endIndex),
    }
  })
}

function isInsideSelectedWindow(item: TreeItem, selected: Set<UID>): boolean {
  return (
    item.type !== TreeItemType.WINDOW &&
    item.windowUid !== undefined &&
    selected.has(item.windowUid)
  )
}

/**
 * Detaches descendants that were not explicitly selected before a root-only
 * move. Explicitly selected parent/child relationships are retained when the
 * hierarchy setting is enabled.
 *
 * @param {UID[]} itemUIDs - UIDs explicitly selected for the move.
 */
function prepareExplicitItemsForMoveWithoutDescendants(itemUIDs: UID[]): void {
  const movedItems = [...new Set(itemUIDs)]
    .map((uid) => getItemByUid(uid))
    .filter((item): item is TreeItem => Boolean(item))
  const movedUids = new Set(movedItems.map((item) => item.uid))
  const originalParentUidByUid = new Map(
    movedItems.map((item) => [item.uid, item.parentUid] as const),
  )

  const containingLists: TreeItem[][] = [
    Tree.Items as TreeItem[],
    ...[...Tree.windowsByUid.values()].map(
      (window) => window.children as TreeItem[],
    ),
  ]
  for (const items of containingLists) {
    for (const item of items) {
      if (movedUids.has(item.uid)) continue

      let parentUid = item.parentUid
      while (parentUid && movedUids.has(parentUid)) {
        parentUid = originalParentUidByUid.get(parentUid)
      }
      if (parentUid === item.parentUid) continue

      item.parentUid = parentUid
      const promotedParent = parentUid ? getItemByUid(parentUid) : undefined
      if (promotedParent) promotedParent.isParent = true
    }
  }

  for (const item of movedItems) {
    if (item.type === TreeItemType.WINDOW) continue
    const retainsSelectedChild =
      Settings.values.tryToMaintainHierarchyOfDraggedItems &&
      movedItems.some(
        (candidate) => originalParentUidByUid.get(candidate.uid) === item.uid,
      )
    if (retainsSelectedChild) continue
    item.isParent = false
    item.collapsed = false
  }
}

function prepareBlockForMoveWithoutDescendants(block: MoveBlock): void {
  if (block.root.type === TreeItemType.WINDOW || block.items.length <= 1) {
    return
  }

  const oldParentUid = block.root.parentUid
  for (const item of block.items.slice(1)) {
    if (item.parentUid === block.root.uid) {
      item.parentUid = oldParentUid
    }
  }
  block.root.isParent = false
  block.root.collapsed = false
  block.items = [block.root]
}

function blockHasInvalidTopLevelDescendants(block: MoveBlock): boolean {
  return block.items
    .slice(1)
    .some(
      (item) =>
        item.type !== TreeItemType.WINDOW &&
        item.type !== TreeItemType.NOTE &&
        item.type !== TreeItemType.SEPARATOR,
    )
}

/**
 * Checks whether a destination parent is inside a move block.
 *
 * @param {TreeItem} parent - Destination parent item.
 * @param {MoveBlock} block - Move block to inspect.
 * @returns {boolean} Whether the destination parent is a descendant of the block root.
 */
function isDestinationDescendantOfBlock(
  parent: TreeItem,
  block: MoveBlock,
  byUid: Map<UID, TreeItem> = buildUidMap(block.children),
): boolean {
  return isDescendantOf(parent, block.root.uid, byUid)
}

/**
 * Lists the blocks whose subtree contains the destination parent.
 *
 * @param {TreeItem} parent - Destination parent item.
 * @param {MoveBlock[]} blocks - Move blocks to inspect.
 * @returns {MoveBlock[]} The blocks the parent is inside.
 */
function blocksContainingDestination(
  parent: TreeItem,
  blocks: MoveBlock[],
): MoveBlock[] {
  const uidMapFor = createUidMapLookup()
  return blocks.filter((block) =>
    isDestinationDescendantOfBlock(parent, block, uidMapFor(block.children)),
  )
}

function hasSelectedAncestor(item: TreeItem, selected: Set<UID>): boolean {
  let parentUid = item.parentUid
  while (parentUid !== undefined) {
    if (selected.has(parentUid)) return true
    parentUid = getItemByUid(parentUid)?.parentUid
  }
  return false
}

/**
 * Finds the containing list and index for an item in the background session tree.
 * Searches top-level items first, then each window's child item list.
 *
 * @param {UID} uid - The UID of the item to locate.
 * @returns {ItemLocation | undefined} The item location, or undefined when the item is not found.
 */
export function findItemLocation(uid: UID): ItemLocation | undefined {
  // Fast path: a window child is found through its window instead of a
  // search of every list.
  const indexed = getItemByUid(uid)
  if (indexed && indexed.type !== TreeItemType.WINDOW && indexed.windowUid) {
    const children = Tree.windowsByUid.get(indexed.windowUid)?.children as
      | TreeItem[]
      | undefined
    const index = children?.indexOf(indexed) ?? -1
    if (children && index !== -1) return { item: indexed, children, index }
  }

  const topLevelItems = Tree.Items as TreeItem[]
  const topLevelIndex = topLevelItems.findIndex((item) => item.uid === uid)
  if (topLevelIndex !== -1) {
    return {
      item: topLevelItems[topLevelIndex],
      children: topLevelItems,
      index: topLevelIndex,
    }
  }

  for (const window of Tree.windowsByUid.values()) {
    const children = window.children as TreeItem[]
    const index = children.findIndex((item) => item.uid === uid)
    if (index !== -1) return { item: children[index], children, index }
  }
  return undefined
}

function isValidDestination(
  parent: TreeItem | undefined,
  moveBlocks: MoveBlock[],
  rootsMovedWithoutDescendants: Set<UID> = new Set(),
) {
  const movingItems = moveBlocks.flatMap((block) => block.items)

  if (!parent) return canContainTreeItems(parent, movingItems)

  let parentContainer: Map<UID, TreeItem> | null | undefined
  const parentContainerByUid = () => {
    if (parentContainer === undefined) {
      const location = findItemLocation(parent.uid)
      parentContainer = location ? buildUidMap(location.children) : null
    }
    return parentContainer
  }
  if (
    moveBlocks.some((block) => {
      if (parent.uid === block.root.uid) return true
      if (rootsMovedWithoutDescendants.has(block.root.uid)) return false
      const byUid = parentContainerByUid()
      if (!byUid) return false
      return isDescendantOf(parent, block.root.uid, byUid)
    })
  ) {
    return false
  }

  return canContainTreeItems(parent, movingItems)
}

function canContainTreeItems(
  parent: TreeItem | undefined,
  items: TreeItem[],
): boolean {
  if (!parent) {
    return items.every(
      (item) =>
        item.type === TreeItemType.WINDOW ||
        item.type === TreeItemType.NOTE ||
        item.type === TreeItemType.SEPARATOR,
    )
  }

  if (parent.type === TreeItemType.WINDOW) {
    return items.every(
      (item) =>
        item.type === TreeItemType.TAB ||
        item.type === TreeItemType.NOTE ||
        item.type === TreeItemType.SEPARATOR,
    )
  }

  if (parent.type === TreeItemType.NOTE && !parent.windowUid) {
    return items.every(
      (item) =>
        item.type === TreeItemType.WINDOW ||
        item.type === TreeItemType.NOTE ||
        item.type === TreeItemType.SEPARATOR,
    )
  }

  if (parent.type === TreeItemType.SEPARATOR) {
    return false
  }

  return items.every(
    (item) =>
      item.type === TreeItemType.TAB ||
      item.type === TreeItemType.NOTE ||
      item.type === TreeItemType.SEPARATOR,
  )
}

function updateMovedBlockHierarchy(
  items: TreeItem[],
  parent: TreeItem | undefined,
  targetWindowUid: UID | undefined,
): void {
  const root = items[0]
  const oldRootIndent = root.indentLevel ?? 0
  const newRootIndent = parent ? (parent.indentLevel ?? 0) + 1 : 0
  const indentDelta = newRootIndent - oldRootIndent
  const windowUid = getMovedItemWindowUid(parent, targetWindowUid)

  root.parentUid =
    parent?.type === TreeItemType.WINDOW ? undefined : parent?.uid
  for (const item of items) {
    item.indentLevel = (item.indentLevel ?? 0) + indentDelta
    updateItemWindowUid(item, windowUid)
  }
}

function getMovedItemWindowUid(
  parent: TreeItem | undefined,
  targetWindowUid: UID | undefined,
): UID | undefined {
  if (parent?.type === TreeItemType.WINDOW) return parent.uid
  if (parent?.type === TreeItemType.TAB) return parent.windowUid
  if (targetWindowUid) return targetWindowUid
  if (parent?.type === TreeItemType.NOTE) return parent.windowUid
  return undefined
}

function updateItemWindowUid(item: TreeItem, windowUid: UID | undefined): void {
  if (
    item.type === TreeItemType.TAB ||
    item.type === TreeItemType.NOTE ||
    item.type === TreeItemType.SEPARATOR
  ) {
    item.windowUid = windowUid as UID
  } else if (item.type === TreeItemType.WINDOW) {
    updateNestedWindowChildren(item, item.uid)
  }
}

function updateNestedWindowChildren(window: Window, windowUid: UID): void {
  for (const child of window.children) {
    child.windowUid = windowUid
  }
}
