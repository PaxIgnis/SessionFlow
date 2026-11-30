import * as Actions from '@/services/background-actions'
import { updateBadge } from '@/services/background-actions'
import { Browser } from '@/services/background-browser'
import { coordinateCommand } from '@/services/background-command-coordinator'
import {
  isCommandOwnedTabRelocation,
  isCommandOwnedTabRemoval,
  isCommandOwnedWindowRemoval,
} from '@/services/background-command-removal'
import { OnCreatedQueue } from '@/services/background-on-created-queue'
import * as SessionRestore from '@/services/background-session-restore'
import { Tree } from '@/services/background-tree'
import { Favicons } from '@/services/favicons'
import { i18n } from '@/services/i18n'
import { initializeSessionTreePort } from '@/services/runtime-port-service'
import { Selection } from '@/services/selection'
import { Settings } from '@/services/settings'
import {
  coalesceWhileRunning,
  normalizeEditTextValue,
  storedTabIdentity,
} from '@/services/utils'
import * as Messages from '@/types/messages'
import type { SessionTreeCommandResult } from '@/types/runtime-port-service'
import {
  LoadingStatus,
  State,
  Tab,
  TreeItemType,
  Window,
  WindowChild,
} from '@/types/session-tree'

interface PendingDetachedTab {
  tab: Tab
  sourceWindowIncognito: boolean
  token: symbol
}

interface PendingFaviconRecheck {
  token: symbol
  windowId: number
  url: string
  attempt: number
  timer?: ReturnType<typeof setTimeout>
}

const pendingDetachedTabs = new Map<number, PendingDetachedTab>()
const pendingGroupedTabRemovals = new Map<
  number,
  Array<{
    tabId: number
    removeInfo: browser.tabs._OnRemovedRemoveInfo
  }>
>()
const pendingRemovedGroups = new Map<
  number,
  {
    group: browser.tabGroups.TabGroup
    removeInfo: browser.tabGroups._RemoveInfo
    saveAllMembers: boolean
  }
>()

function commitPendingDetachedTab(
  tabId: number,
  pendingDetachedTab: PendingDetachedTab,
): void {
  const sourceWindow = Tree.Items.filter(Tree.isWindow).find(
    (candidate) => candidate.uid === pendingDetachedTab.tab.windowUid,
  )
  const sourceTab = sourceWindow?.children.find(
    (child) =>
      child.type === TreeItemType.TAB &&
      child.uid === pendingDetachedTab.tab.uid,
  )
  if (sourceTab?.type === TreeItemType.TAB) {
    Tree.removeTab(sourceTab.uid)
  }
  if (pendingDetachedTabs.get(tabId)?.token === pendingDetachedTab.token) {
    pendingDetachedTabs.delete(tabId)
  }
}
const pendingGroupRemovalTimers = new Map<
  number,
  {
    timer: ReturnType<typeof setTimeout>
    token: symbol
  }
>()
const pendingTabCreations = new Map<number, symbol>()
const pendingEmptyWindowChecks = new Map<
  number,
  ReturnType<typeof setTimeout>
>()
const EMPTY_WINDOW_RECHECK_DELAY_MS = 1_000
const pendingWindowMoves = new Map<number, symbol>()
const pendingFaviconRechecks = new Map<number, PendingFaviconRecheck>()
const FAVICON_RECHECK_DELAYS_MS = [100, 250, 500, 1_000]

// ==============================
// Event Listeners
// ==============================
const initializedContainerListenerApis = new WeakSet<object>()
let listenersInitialized = false

export function initializeContainerListeners(): void {
  const contextualIdentities = browser.contextualIdentities
  if (
    !contextualIdentities ||
    initializedContainerListenerApis.has(contextualIdentities)
  ) {
    return
  }

  contextualIdentities.onCreated.addListener(Tree.containerCreated)
  contextualIdentities.onRemoved.addListener(Tree.containerRemoved)
  contextualIdentities.onUpdated.addListener(Tree.containerUpdated)
  initializedContainerListenerApis.add(contextualIdentities)
}

export function initializeListeners() {
  initializeContainerListeners()
  if (listenersInitialized) return
  listenersInitialized = true

  initializeSessionTreePort({
    dispatchCommand,
    getSnapshot: () => Tree.Items,
  })

  browser.browserAction.onClicked.addListener(browserActionOnClicked)
  browser.menus.onHidden.addListener(onContextMenuHidden)
  browser.runtime.onInstalled.addListener(updateBadge)
  browser.runtime.onMessage.addListener(onMessage)
  browser.runtime.onStartup.addListener(updateBadge)
  browser.tabs.onCreated.addListener(updateBadge)
  browser.tabs.onRemoved.addListener(updateBadge)
  initializeBrowserEventListeners()
}

let browserEventListenersInitialized = false
let heldBrowserEvents: Promise<void> | undefined
let releaseBrowserEvents: (() => void) | undefined

/**
 * Starts listening for tab, window and tab group events before startup reads
 * the open windows and tabs, but holds every event until
 * releaseHeldBrowserEvents() is called.
 */
export function holdBrowserEventsUntilStartup(): void {
  if (!heldBrowserEvents) {
    heldBrowserEvents = new Promise((resolve) => {
      releaseBrowserEvents = resolve
    })
  }
  initializeBrowserEventListeners()
}

/** Handles the held browser events, and later ones as they arrive. */
export function releaseHeldBrowserEvents(): void {
  const release = releaseBrowserEvents
  heldBrowserEvents = undefined
  releaseBrowserEvents = undefined
  release?.()
}

function initializeBrowserEventListeners(): void {
  if (browserEventListenersInitialized) return
  browserEventListenersInitialized = true

  browser.tabs.onActivated.addListener(afterHeldEvents(tabsOnActivated))
  browser.tabs.onAttached.addListener(
    afterHeldEvents(
      withAsyncListenerErrorBoundary('tab-attached', tabsOnAttached),
    ),
  )
  browser.tabs.onCreated.addListener(
    afterHeldEvents(
      withAsyncListenerErrorBoundary('tab-created', tabsOnCreated),
    ),
  )
  browser.tabs.onDetached.addListener(afterHeldEvents(tabsOnDetached))
  browser.tabs.onMoved.addListener(
    afterHeldEvents(withAsyncListenerErrorBoundary('tab-moved', tabsOnMoved)),
  )
  browser.tabs.onRemoved.addListener(afterHeldEvents(tabsOnRemoved))
  browser.tabs.onUpdated.addListener(
    afterHeldEvents(
      withAsyncListenerErrorBoundary('tab-updated', tabsOnUpdated),
    ),
  )
  browser.tabs.onUpdated.addListener(
    afterHeldEvents(
      withAsyncListenerErrorBoundary(
        'tab-favicon-updated',
        tabsOnUpdatedFavicon,
      ),
    ),
  )
  browser.tabGroups.onCreated.addListener(
    afterHeldEvents(tabGroupsOnCreatedOrUpdated),
  )
  browser.tabGroups.onMoved.addListener(
    afterHeldEvents(
      withAsyncListenerErrorBoundary('tab-group-moved', Tree.tabGroupMoved),
    ),
  )
  browser.tabGroups.onRemoved.addListener(afterHeldEvents(tabGroupsOnRemoved))
  browser.tabGroups.onUpdated.addListener(
    afterHeldEvents(tabGroupsOnCreatedOrUpdated),
  )
  browser.windows.onCreated.addListener(
    afterHeldEvents(
      withAsyncListenerErrorBoundary('window-created', windowsOnCreated),
    ),
  )
  browser.windows.onFocusChanged.addListener(
    afterHeldEvents(windowsOnFocusChanged),
  )
  browser.windows.onRemoved.addListener(afterHeldEvents(windowsOnRemoved))
}

/**
 * Calls the listener straight away unless startup is holding events. Held
 * calls all wait on one promise, so they run in arrival order on release.
 */
function afterHeldEvents<TArgs extends unknown[]>(
  listener: (...args: TArgs) => void | Promise<void>,
): (...args: TArgs) => void | Promise<void> {
  return (...args: TArgs): void | Promise<void> => {
    const held = heldBrowserEvents
    if (!held) return listener(...args)
    return held
      .then(() => listener(...args))
      .catch((error) => {
        console.error('Background listener failed after startup:', error)
      })
  }
}

/**
 * Wraps an asynchronous Firefox event listener so failures are handled at the
 * browser-event boundary. Rejected promises are logged with the event label
 * instead of escaping as unhandled rejections, while the returned listener
 * remains awaitable for deterministic event processing and testing.
 */
function withAsyncListenerErrorBoundary<TArgs extends unknown[]>(
  label: string,
  listener: (...args: TArgs) => Promise<unknown>,
): (...args: TArgs) => Promise<void> {
  return async (...args: TArgs): Promise<void> => {
    try {
      await listener(...args)
    } catch (error) {
      console.error(`Background ${label} listener failed:`, error)
    }
  }
}

/**
 * Event listener for when a tab is updated. This is used to detect when a tab's favicon is updated.
 * When a favicon is updated, a message is sent to the Vue component to update the favicon in the cache.
 * This is done in the SessionTree.vue file.
 *
 */
async function tabsOnUpdatedFavicon(
  tabId: number,
  changeInfo: browser.tabs._OnUpdatedChangeInfo,
  tab: browser.tabs.Tab,
): Promise<void> {
  if (
    changeInfo.status === LoadingStatus.LOADING ||
    changeInfo.url !== undefined
  ) {
    cancelPendingFaviconRecheck(tabId)
  }
  if (browser.extension.getViews().length === 0 || tab.status !== 'complete') {
    return
  }
  if (
    changeInfo.favIconUrl === undefined &&
    changeInfo.status !== LoadingStatus.COMPLETE
  ) {
    return
  }

  let authoritativeTab: browser.tabs.Tab
  try {
    const currentTab = await browser.tabs.get(tabId)
    if (currentTab.id !== tabId || currentTab.windowId !== tab.windowId) {
      return
    }
    authoritativeTab = currentTab
  } catch (error) {
    console.debug('Failed to refresh completed favicon update:', error)
    return
  }
  if (authoritativeTab.status !== 'complete') return

  if (authoritativeTab.favIconUrl) {
    cancelPendingFaviconRecheck(tabId)
    await publishFaviconUpdate(authoritativeTab)
    return
  }

  scheduleFaviconRecheck(authoritativeTab)
}

async function publishFaviconUpdate(tab: browser.tabs.Tab): Promise<void> {
  if (!tab.favIconUrl) return
  await Favicons.init()
  await Favicons.updateFavicon(tab.favIconUrl, tab)
  await persistAndAnnounceFavicons()
}

/*
 * Each save writes the whole cache, and each announcement makes every open
 * view re-read it. Updates that land while a save runs share one follow-up save.
 */
const persistAndAnnounceFavicons = coalesceWhileRunning(async () => {
  await Favicons.saveCacheToStorage()
  await window.browser.runtime
    .sendMessage({ type: 'FAVICON_CACHE_UPDATED' })
    .catch(() => {
      console.debug('No receivers for favicon update')
    })
})

function scheduleFaviconRecheck(tab: browser.tabs.Tab): void {
  if (tab.id === undefined || tab.windowId === undefined || !tab.url) return
  cancelPendingFaviconRecheck(tab.id)
  const pending: PendingFaviconRecheck = {
    token: Symbol(`favicon-recheck-${tab.id}`),
    windowId: tab.windowId,
    url: tab.url,
    attempt: 0,
  }
  pendingFaviconRechecks.set(tab.id, pending)
  scheduleNextFaviconRecheck(tab.id, pending)
}

function scheduleNextFaviconRecheck(
  tabId: number,
  pending: PendingFaviconRecheck,
): void {
  pending.timer = setTimeout(() => {
    void revalidateCompletedTabFavicon(tabId, pending.token)
  }, FAVICON_RECHECK_DELAYS_MS[pending.attempt])
}

async function revalidateCompletedTabFavicon(
  tabId: number,
  token: symbol,
): Promise<void> {
  const pending = pendingFaviconRechecks.get(tabId)
  if (!pending || pending.token !== token) return

  let currentTab: browser.tabs.Tab
  try {
    currentTab = await browser.tabs.get(tabId)
  } catch (error) {
    cancelPendingFaviconRecheck(tabId, token)
    console.debug('Failed to recheck completed tab favicon:', error)
    return
  }
  if (
    pendingFaviconRechecks.get(tabId)?.token !== token ||
    currentTab.id !== tabId ||
    currentTab.windowId !== pending.windowId ||
    currentTab.url !== pending.url ||
    currentTab.status !== 'complete' ||
    currentTab.discarded
  ) {
    cancelPendingFaviconRecheck(tabId, token)
    return
  }

  if (currentTab.favIconUrl) {
    cancelPendingFaviconRecheck(tabId, token)
    await publishFaviconUpdate(currentTab)
    return
  }

  pending.attempt += 1
  if (pending.attempt < FAVICON_RECHECK_DELAYS_MS.length) {
    scheduleNextFaviconRecheck(tabId, pending)
    return
  }

  cancelPendingFaviconRecheck(tabId, token)
  await window.browser.runtime
    .sendMessage({ type: 'FAVICON_CLEARED', pageUrl: pending.url })
    .catch(() => {
      console.debug('No receivers for favicon update')
    })
}

function cancelPendingFaviconRecheck(tabId: number, token?: symbol): void {
  const pending = pendingFaviconRechecks.get(tabId)
  if (!pending || (token !== undefined && pending.token !== token)) return
  if (pending.timer !== undefined) clearTimeout(pending.timer)
  pendingFaviconRechecks.delete(tabId)
}

/**
 * When a window is created, add it to the session tree.
 * If the window is created by the extension, do nothing as it is already in the session tree.
 */
async function windowsOnCreated(window: browser.windows.Window): Promise<void> {
  if (window.id === undefined) {
    console.error('Window ID is undefined')
    return
  }
  SessionRestore.beginWindowClassification(window.id)
  let disposition: SessionRestore.WindowCreationDisposition = 'new-window'
  try {
    const extensionWindow = await OnCreatedQueue.isNewWindowExtensionGenerated(
      window.id,
    )
    if (extensionWindow) {
      disposition = 'extension-generated'
      return
    }
    if (window.type !== undefined && window.type !== 'normal') {
      disposition = 'ignored-window'
      return
    }
    if (await SessionRestore.handleCreatedWindow(window)) {
      disposition = 'restored-window'
    } else {
      await Tree.addWindow(window.id)
    }
  } finally {
    SessionRestore.finishWindowClassification(window.id, disposition)
  }
}

/**
 * When a window is removed, remove it from the session tree.
 * If the window is saved, do nothing.
 * If the window has saved tabs, save the window instead of removing.
 * If the window only has 1 tab, save the window instead of removing.
 */
function windowsOnRemoved(windowId: number): void {
  const pendingEmptyWindowCheck = pendingEmptyWindowChecks.get(windowId)
  if (pendingEmptyWindowCheck !== undefined) {
    clearTimeout(pendingEmptyWindowCheck)
    pendingEmptyWindowChecks.delete(windowId)
  }
  if (isCommandOwnedWindowRemoval(windowId)) return
  Tree.removeSessionWindowId(windowId)
  const window = Tree.Items.filter(Tree.isWindow).find((w) => w.id === windowId)
  if (!window) {
    return
  }
  if (window.state === State.SAVED) {
    return
  }
  // if window has saved tabs, save the window instead of removing
  const windowTabs = Tree.getTabs(window.children)
  const savedTabs = windowTabs.filter((tab) => tab.state === State.SAVED)
  const tabCount = windowTabs.length
  if (
    tabCount > 0 &&
    (Settings.values.saveWindowOnClose ||
      (savedTabs.length > 0 &&
        Settings.values.saveWindowOnCloseIfContainsSavedTabs) ||
      (Settings.values.saveWindowOnCloseIfPreviouslySaved &&
        window.savedTime! > 0))
  ) {
    Tree.saveWindow(window.uid)
    return
  }

  // if windows has existing notes, save window instead of removing
  const windowNotes = window.children.filter(Tree.isNote)
  if (
    windowNotes.length > 0 &&
    Settings.values.saveWindowOnCloseIfContainsNotes
  ) {
    Tree.saveWindow(window.uid)
    return
  }

  // if this window only has 1 tab, then save the window instead of removing
  if (tabCount === 1) {
    const openTab = windowTabs.filter((tab) => tab.state === State.OPEN)[0]
    if (!openTab) {
      Tree.removeWindow(window.uid)
      return
    }
    // if settings set to save tab on close
    if (
      Settings.values.saveTabOnClose ||
      (Settings.values.saveTabOnCloseIfPreviouslySaved &&
        openTab.savedTime! > 0)
    ) {
      Tree.saveWindow(window.uid)
      return
    }
  }
  Tree.removeWindow(window.uid)
}

/**
 * When a tab is created, add it to the session tree.
 * If the tab is created by the extension, do nothing as it is already in the session tree.
 */
async function tabsOnCreated(tab: browser.tabs.Tab): Promise<void> {
  console.debug('Tab Created:', tab)
  if (tab.windowId === undefined || tab.id === undefined) {
    console.error('Tab or Window ID is undefined')
    return
  }
  const tabId = tab.id
  const windowId = tab.windowId
  const creationToken = Symbol(`tab-created-${tabId}`)
  pendingDetachedTabs.delete(tabId)
  pendingTabCreations.set(tabId, creationToken)
  try {
    const trackedWindow = Tree.Items.filter(Tree.isWindow).find(
      (window) => window.id === tab.windowId,
    )
    if (!trackedWindow) {
      SessionRestore.beginWindowClassification(tab.windowId)
    }
    const windowDisposition = await SessionRestore.waitForWindowClassification(
      tab.windowId,
    )
    if (pendingTabCreations.get(tab.id) !== creationToken) return
    const extensionTab = await OnCreatedQueue.isNewTabExtensionGenerated(tab.id)
    if (pendingTabCreations.get(tab.id) !== creationToken) return
    if (extensionTab) return
    const currentWindow = Tree.Items.filter(Tree.isWindow).find(
      (window) => window.id === tab.windowId,
    )
    if (
      currentWindow &&
      Tree.getTabs(currentWindow.children).some(
        (treeTab) => treeTab.id === tab.id,
      )
    ) {
      return
    }
    if (
      windowDisposition === 'new-window' ||
      windowDisposition === 'restored-window'
    ) {
      if (
        windowDisposition === 'restored-window' &&
        (await SessionRestore.handleCreatedTab(tab))
      ) {
        return
      }
      if (pendingTabCreations.get(tab.id) !== creationToken) return
      if (!currentWindow) return
      let latestTab = tab
      try {
        latestTab = {
          ...(await browser.tabs.get(tab.id)),
          id: tab.id,
          windowId: tab.windowId,
        }
      } catch (error) {
        console.debug('Failed to refresh late-created tab state:', error)
      }
      if (pendingTabCreations.get(tab.id) !== creationToken) return
      if (
        Tree.getTabs(currentWindow.children).some(
          (treeTab) => treeTab.id === tab.id,
        )
      ) {
        return
      }
      await addBrowserTabToTrackedWindow(
        { ...latestTab, id: tabId, windowId },
        currentWindow,
      )
      return
    }
    const restoredTabHandled = await SessionRestore.handleCreatedTab(tab)
    if (pendingTabCreations.get(tab.id) !== creationToken) return
    if (!restoredTabHandled) {
      const window = Tree.Items.filter(Tree.isWindow).find(
        (w) => w.id === tab.windowId,
      )
      // if Window ID is not in session tree, then the window was just opened,
      // so window listener will handle adding the tab to the session tree.
      if (!window) {
        return
      }
      let latestTab = tab
      try {
        latestTab = {
          ...(await browser.tabs.get(tabId)),
          id: tabId,
          windowId,
        }
      } catch (error) {
        console.debug('Failed to refresh created tab state:', error)
      }
      if (pendingTabCreations.get(tabId) !== creationToken) return
      await addBrowserTabToTrackedWindow(
        { ...latestTab, id: tabId, windowId },
        window,
      )
    }
  } finally {
    if (pendingTabCreations.get(tab.id) === creationToken) {
      pendingTabCreations.delete(tab.id)
    }
  }
}

async function addBrowserTabToTrackedWindow(
  tab: browser.tabs.Tab & { id: number; windowId: number },
  window: Window,
): Promise<void> {
  // Translate the browser index because saved tabs, notes, and separators do
  // not consume positions in Firefox's live tab strip.
  const openSessionTreeTabs = Tree.getTabs(window.children).filter(
    (treeTab) =>
      treeTab.state === State.OPEN || treeTab.state === State.DISCARDED,
  )
  const tabToLeft =
    tab.index > 0 ? openSessionTreeTabs[tab.index - 1] : undefined
  const tabToLeftIndex = tabToLeft
    ? window.children.findIndex((item) => item.uid === tabToLeft.uid)
    : 0
  const targetIndex =
    tab.index === 0 ? 0 : tabToLeft ? tabToLeftIndex + 1 : undefined
  const tabUid = Tree.addTab(
    tab.active,
    window.uid,
    tab.id,
    false,
    tab.discarded ? State.DISCARDED : State.OPEN,
    tab.title || i18n.t('untitled'),
    tab.url || '',
    tab.pinned || false,
    targetIndex,
  )
  updateTabContainerFromBrowserTab(tabUid, tab)
  if (tabUid && (tab.groupId ?? -1) !== -1) {
    await Tree.tabGroupMembershipChanged(tab.id, tab.groupId!)
  }
}

function updateTabContainerFromBrowserTab(
  tabUid: UID | void,
  tab: browser.tabs.Tab,
): void {
  if (!tabUid) return
  const container = Tree.containerForCookieStore(tab.cookieStoreId)
  if (container) Tree.updateTab({ tabUid }, { container })
}

/**
 * When a tab is removed, remove it from the session tree.
 * If the tab is saved, do nothing.
 * If the window is also closing, do nothing.
 */
function tabsOnRemoved(
  tabId: number,
  removeInfo: browser.tabs._OnRemovedRemoveInfo,
): void {
  console.debug('Tab Removed:', tabId, removeInfo)
  cancelPendingFaviconRecheck(tabId)
  pendingTabCreations.delete(tabId)
  pendingDetachedTabs.delete(tabId)
  if (isCommandOwnedTabRemoval(tabId)) return
  if (removeInfo.windowId === undefined) {
    console.error('Window ID is undefined')
    return
  }
  const window = Tree.Items.filter(Tree.isWindow).find(
    (w) => w.id === removeInfo.windowId,
  )
  if (!window) {
    return
  }
  const tabs = Tree.getTabs(window.children)
  const index = tabs.findIndex((tab) => tab.id === tabId)
  if (index === -1) {
    return
  }
  const tab = tabs[index]
  if (
    !removeInfo.isWindowClosing &&
    tab.tabGroup?.id !== undefined &&
    tab.tabGroup.id !== -1
  ) {
    const pending = pendingGroupedTabRemovals.get(tab.tabGroup.id) ?? []
    pending.push({ tabId, removeInfo })
    pendingGroupedTabRemovals.set(tab.tabGroup.id, pending)
    scheduleGroupedTabRemoval(tab.tabGroup.id)
    return
  }

  finishTabRemoval(tabId, removeInfo)
}

function finishTabRemoval(
  tabId: number,
  removeInfo: browser.tabs._OnRemovedRemoveInfo,
): void {
  const window = Tree.Items.filter(Tree.isWindow).find(
    (w) => w.id === removeInfo.windowId,
  )
  if (!window) return
  const tabs = Tree.getTabs(window.children)
  const index = tabs.findIndex((tab) => tab.id === tabId)
  if (index === -1) return
  if (tabs[index].state === State.SAVED) {
    return
  }
  if (removeInfo.isWindowClosing) {
    return
  }
  if (
    Settings.values.saveTabOnClose ||
    (Settings.values.saveTabOnCloseIfPreviouslySaved &&
      tabs[index].savedTime! > 0)
  ) {
    Tree.setTabSaved(tabs[index].uid)
    return
  }
  // Reopening a closed tab (Ctrl+Shift+T) into a window whose only tab is a
  // blank new tab makes Firefox remove that blank tab first and create the
  // restored tab second. Dropping the window here, the moment its last child
  // goes, would leave the restored tab with no window to join and the Firefox
  // window untracked for good. While the window is not closing its lifetime
  // belongs to windows.onRemoved, so keep it and confirm out of band.
  if (
    !removeInfo.isWindowClosing &&
    window.children.length === 1 &&
    removeInfo.windowId !== undefined
  ) {
    const windowUid = window.uid
    Tree.removeTab(tabs[index].uid, true, true, false)
    scheduleEmptyWindowCheck(windowUid, removeInfo.windowId)
    return
  }
  Tree.removeTab(tabs[index].uid)
}

/**
 * Confirms that a tree window left without children really is gone from
 * Firefox. windows.onRemoved normally cleans it up first; this is the fallback
 * for the orderings where that event never arrives.
 */
function scheduleEmptyWindowCheck(windowUid: UID, windowId: number): void {
  const existingTimer = pendingEmptyWindowChecks.get(windowId)
  if (existingTimer !== undefined) clearTimeout(existingTimer)
  pendingEmptyWindowChecks.set(
    windowId,
    setTimeout(() => {
      pendingEmptyWindowChecks.delete(windowId)
      void reconcileEmptyWindow(windowUid, windowId)
    }, EMPTY_WINDOW_RECHECK_DELAY_MS),
  )
}

async function reconcileEmptyWindow(
  windowUid: UID,
  windowId: number,
): Promise<void> {
  if (Tree.windowsByUid.get(windowUid)?.children.length !== 0) return
  let liveTabCount = 0
  try {
    liveTabCount = (await browser.tabs.query({ windowId })).length
  } catch (error) {
    console.debug('Emptied window is no longer available in Firefox:', error)
  }
  if (liveTabCount > 0) return
  if (Tree.windowsByUid.get(windowUid)?.children.length !== 0) return
  Tree.removeWindow(windowUid)
}

function tabGroupsOnRemoved(
  group: browser.tabGroups.TabGroup,
  removeInfo: browser.tabGroups._RemoveInfo,
): void {
  if (removeInfo.isWindowClosing) {
    Tree.tabGroupWindowClosed(group)
    return
  }

  pendingRemovedGroups.set(group.id, {
    group,
    removeInfo,
    saveAllMembers: Settings.values.saveTabsWhenTabGroupDeleted,
  })
  scheduleGroupedTabRemoval(group.id)
}

function tabGroupsOnCreatedOrUpdated(group: browser.tabGroups.TabGroup): void {
  cancelPendingGroupedRemoval(group.id)
  Tree.tabGroupUpdated(group)
}

function cancelPendingGroupedRemoval(groupId: number): void {
  const pendingTimer = pendingGroupRemovalTimers.get(groupId)
  if (!pendingTimer) return
  clearTimeout(pendingTimer.timer)
  finalizeGroupedTabRemoval(groupId, pendingTimer.token)
}

function scheduleGroupedTabRemoval(groupId: number): void {
  const existingTimer = pendingGroupRemovalTimers.get(groupId)
  if (existingTimer) clearTimeout(existingTimer.timer)

  const token = Symbol(`group-removal-${groupId}`)
  const timer = setTimeout(() => finalizeGroupedTabRemoval(groupId, token), 100)
  pendingGroupRemovalTimers.set(groupId, { timer, token })
}

function finalizeGroupedTabRemoval(groupId: number, token: symbol): void {
  if (pendingGroupRemovalTimers.get(groupId)?.token !== token) return
  const groupRemoval = pendingRemovedGroups.get(groupId)
  const tabRemovals = pendingGroupedTabRemovals.get(groupId) ?? []
  const saveAllMembers = Boolean(
    groupRemoval?.saveAllMembers && tabRemovals.length > 0,
  )

  if (groupRemoval && saveAllMembers) {
    Tree.tabGroupRemoved(groupRemoval.group, true)
  }
  for (const removal of tabRemovals) {
    finishTabRemoval(removal.tabId, removal.removeInfo)
  }
  if (groupRemoval && !saveAllMembers) {
    Tree.tabGroupRemoved(groupRemoval.group, false)
  }

  pendingRemovedGroups.delete(groupId)
  pendingGroupedTabRemovals.delete(groupId)
  pendingGroupRemovalTimers.delete(groupId)
}

/**
 * When a tab is updated, update the session tree to match the new tab state.
 */
async function tabsOnUpdated(
  tabId: number,
  changeInfo: browser.tabs._OnUpdatedChangeInfo,
  tab: browser.tabs.Tab,
): Promise<void> {
  if (tab.windowId === undefined || tab.id === undefined) {
    console.error('Tab or Window ID is undefined')
    return
  }
  const indexedTab = Tree.Items.filter(Tree.isWindow)
    .find((window) => window.id === tab.windowId)
    ?.children.find(
      (item): item is Tab =>
        item.type === TreeItemType.TAB && item.id === tab.id,
    )
  if (!indexedTab) return

  let authoritativeTab = tab
  if (changeInfo.status === LoadingStatus.COMPLETE) {
    try {
      const currentTab = await browser.tabs.get(tabId)
      if (currentTab.id !== tabId || currentTab.windowId !== tab.windowId) {
        return
      }
      authoritativeTab = currentTab
    } catch (error) {
      console.debug('Failed to refresh completed tab update:', error)
      return
    }
  }
  const tabContents: Partial<Tab> = {
    state: authoritativeTab.discarded ? State.DISCARDED : State.OPEN,
  }
  const isRevivingDiscardedTab =
    indexedTab.state === State.DISCARDED &&
    !authoritativeTab.discarded &&
    changeInfo.status !== LoadingStatus.COMPLETE
  if (isRevivingDiscardedTab) {
    tabContents.loadingStatus = LoadingStatus.LOADING
  } else if (authoritativeTab.status) {
    tabContents.loadingStatus = authoritativeTab.status as LoadingStatus
  }
  // only update title and url if the tab is complete
  // this is to prevent the tab from being updated with eroneous data such as new tab
  if (authoritativeTab.status === 'complete') {
    // Unwrap the redirect page so a restored privileged tab keeps describing
    // the page the user saved rather than the stand-in Firefox let us open.
    const identity = storedTabIdentity(
      authoritativeTab.url,
      authoritativeTab.title,
    )
    if (identity.title) tabContents.title = identity.title
    if (identity.url) tabContents.url = identity.url
  }
  if (changeInfo.pinned !== undefined) {
    tabContents.pinned = authoritativeTab.pinned
    if (authoritativeTab.pinned) {
      Tree.pinTabInTree(indexedTab.uid)
    } else {
      Tree.unpinTabInTree(indexedTab.uid)
    }
  }

  Tree.updateTab({ windowId: tab.windowId, tabId: tab.id }, tabContents)
  const groupId = (changeInfo as { groupId?: number }).groupId
  if (groupId !== undefined) {
    void Tree.tabGroupMembershipChanged(tabId, groupId).catch((error) => {
      console.error('Error updating tab group membership:', error)
    })
  }
}

/**
 * When a tab is moved within a window, update the session tree to match the new tab order.
 */
async function tabsOnMoved(
  tabId: number,
  moveInfo: browser.tabs._OnMovedMoveInfo,
): Promise<void> {
  console.debug('Tab Moved:', tabId, moveInfo)
  if (
    SessionRestore.isTabRelocating(tabId) ||
    isCommandOwnedTabRelocation(tabId)
  )
    return
  if (
    moveInfo.windowId === undefined ||
    moveInfo.toIndex === undefined ||
    tabId === undefined
  ) {
    console.error('Tab or Window ID is undefined')
    return
  }
  const window = Tree.Items.filter(Tree.isWindow).find(
    (w) => w.id === moveInfo.windowId,
  )
  if (!window) {
    console.error('Window not found in session tree')
    return
  }
  const openSessionTreeTabs = Tree.getTabs(window.children).filter(
    (tab) => tab.state === State.OPEN || tab.state === State.DISCARDED,
  )
  const moveToken = Symbol(`window-move-${moveInfo.windowId}`)
  pendingWindowMoves.set(moveInfo.windowId, moveToken)
  try {
    let openBrowserTabs: browser.tabs.Tab[]
    try {
      openBrowserTabs = await browser.tabs.query({
        windowId: moveInfo.windowId,
      })
    } catch (error) {
      console.error('Failed to reconcile moved tab:', error)
      return
    }
    if (pendingWindowMoves.get(moveInfo.windowId) !== moveToken) return
    if (!openSessionTreeTabs || !openBrowserTabs) {
      console.error('Error getting tabs')
      return
    }
    const repairedChildrenPlacedBeforeParents =
      repairChildrenPlacedBeforeParents(window)
    // return if order matches
    if (
      openSessionTreeTabs.every(
        (tab, index) => tab.id === openBrowserTabs[index].id,
      )
    ) {
      if (repairedChildrenPlacedBeforeParents) {
        Tree.recomputeSessionTree()
      }
      return
    }
    // if order doesn't match, update the sessionTree order to match the browser order
    const movedTabIndex = window.children.findIndex(
      (tab) => tab.type === TreeItemType.TAB && tab.id === tabId,
    )
    if (movedTabIndex === -1) {
      console.warn('Moved tab not found in session tree:', tabId)
      return
    }
    const tab = window.children[movedTabIndex] as Tab
    Tree.removeTab(tab.uid)
    if (moveInfo.toIndex + 1 >= openSessionTreeTabs.length) {
      // place in last position, or if pinned, at end of pinned tabs
      const targetTabIndex =
        window.children.findLastIndex(
          (t) => t.type === TreeItemType.TAB && t.pinned,
        ) + 1
      Tree.addTab(
        tab.active ?? false,
        window.uid,
        tab.id,
        false,
        tab.state,
        tab.title,
        tab.url,
        tab.pinned || false,
        tab.pinned ? targetTabIndex : undefined,
        undefined,
        tab.uid,
        true,
        tab.tabGroup,
        tab.container,
      )
    } else {
      // move to the position immediately before the tab to the right in the browser
      const rightTabId = openBrowserTabs[moveInfo.toIndex + 1].id
      let targetTabIndex = window.children.findIndex(
        (tab) => tab.type === TreeItemType.TAB && tab.id === rightTabId,
      )
      // if tab is pinned and the tab to the right is not pinned, adjust to place at end of pinned tabs
      if (tab.pinned && !openBrowserTabs[moveInfo.toIndex + 1].pinned) {
        targetTabIndex =
          window.children.findLastIndex(
            (t) => t.type === TreeItemType.TAB && t.pinned,
          ) + 1
      }

      Tree.addTab(
        tab.active ?? false,
        window.uid,
        tab.id,
        false,
        tab.state,
        tab.title,
        tab.url,
        tab.pinned || false,
        targetTabIndex,
        undefined,
        tab.uid,
        true,
        tab.tabGroup,
        tab.container,
      )
    }
    Tree.recomputeSessionTree()
  } finally {
    if (pendingWindowMoves.get(moveInfo.windowId) === moveToken) {
      pendingWindowMoves.delete(moveInfo.windowId)
    }
  }
}

/**
 * Repairs child items that appear before their parent in a window child list.
 * Repeats until multi-level inversions are resolved.
 *
 * @param {Window} window - The window whose child ordering should be repaired.
 * @returns {boolean} Whether any child parent or indent metadata was updated.
 */
function repairChildrenPlacedBeforeParents(window: Window): boolean {
  let repaired = false
  let changedInPass = true
  while (changedInPass) {
    changedInPass = false
    const childIndexByUid = new Map<UID, number>(
      window.children.map((child, index) => [child.uid, index]),
    )

    for (const [index, child] of window.children.entries()) {
      if (!child.parentUid) continue

      const parentIndex = childIndexByUid.get(child.parentUid)
      if (parentIndex === undefined || parentIndex < index) continue

      const parent = window.children[parentIndex]
      // If a child appears before its parent, promote it to the parent's level
      // so future recompute passes do not keep an impossible ordering.
      const parentUid = parent.uid === child.uid ? undefined : parent.parentUid
      const indentLevel =
        parent.uid === child.uid ? 1 : (parent.indentLevel ?? 1)
      if (updateWindowChildParent(child, parentUid, indentLevel)) {
        updateParentFlagIfEmpty(window, parent)
        repaired = true
        changedInPass = true
      }
    }
  }
  return repaired
}

/**
 * Updates a window child item parent and indent metadata.
 *
 * @param {WindowChild} child - The child item to update.
 * @param {UID} [parentUid] - The new parent UID, or undefined for a root child.
 * @param {number} indentLevel - The child indent level after repair.
 * @returns {boolean} Whether the child metadata changed.
 */
function updateWindowChildParent(
  child: WindowChild,
  parentUid: UID | undefined,
  indentLevel: number,
): boolean {
  if (child.parentUid === parentUid && child.indentLevel === indentLevel) {
    return false
  }

  const updates = { parentUid, indentLevel }
  if (child.type === TreeItemType.TAB) {
    Tree.updateTab({ tabUid: child.uid }, updates)
  } else if (child.type === TreeItemType.NOTE) {
    Tree.updateNote(child.uid, updates)
  } else if (child.type === TreeItemType.SEPARATOR) {
    Tree.updateSeparator(child.uid, updates)
  }
  child.parentUid = parentUid
  child.indentLevel = indentLevel
  return true
}

/**
 * Clears the parent flag when an item no longer has children.
 *
 * @param {Window} window - The window containing the potential parent item.
 * @param {WindowChild} parent - The item whose parent flag may be cleared.
 */
function updateParentFlagIfEmpty(window: Window, parent: WindowChild): void {
  if (
    parent.type === TreeItemType.SEPARATOR ||
    window.children.some((child) => child.parentUid === parent.uid)
  ) {
    return
  }

  if (parent.type === TreeItemType.TAB) {
    Tree.updateTab({ tabUid: parent.uid }, { isParent: false })
    parent.isParent = false
  } else if (parent.type === TreeItemType.NOTE) {
    Tree.updateNote(parent.uid, { isParent: false })
    parent.isParent = false
  }
}

/**
 * When a tab is detached from a window, remove it from the session tree.
 */
function tabsOnDetached(
  tabId: number,
  detachInfo: browser.tabs._OnDetachedDetachInfo,
): void {
  console.debug('Tab Detached:', tabId, detachInfo)
  cancelPendingFaviconRecheck(tabId)
  if (
    SessionRestore.isTabRelocating(tabId) ||
    isCommandOwnedTabRelocation(tabId)
  )
    return
  if (detachInfo.oldWindowId === undefined || tabId === undefined) {
    console.error('Tab or Window ID is undefined')
    return
  }
  const window = Tree.Items.filter(Tree.isWindow).find(
    (w) => w.id === detachInfo.oldWindowId,
  )
  if (!window) {
    return
  }
  const index = window.children.findIndex(
    (tab) => tab.type === TreeItemType.TAB && tab.id === tabId,
  )
  if (index === -1) {
    return
  }
  const detachedTab = window.children[index]
  if (detachedTab.type !== TreeItemType.TAB) return
  pendingDetachedTabs.set(tabId, {
    tab: structuredClone(detachedTab),
    sourceWindowIncognito: window.incognito,
    token: Symbol(`tab-detached-${tabId}`),
  })
}

/**
 * When a tab is attached to a window, add it to the session tree.
 * If the tab is attached to the left of another tab, insert it at that index.
 */
async function tabsOnAttached(
  tabId: number,
  attachInfo: browser.tabs._OnAttachedAttachInfo,
): Promise<void> {
  console.debug('Tab Attached:', tabId, attachInfo)
  if (
    SessionRestore.isTabRelocating(tabId) ||
    isCommandOwnedTabRelocation(tabId)
  )
    return
  const extensionTab = await OnCreatedQueue.isNewTabExtensionGenerated(tabId)
  if (extensionTab) {
    pendingDetachedTabs.delete(tabId)
    console.log('tabsOnAttached: Tab created by extension, ignoring: ', tabId)
    return
  }
  console.log('tabsOnAttached: Processing attached tab: ', tabId)
  if (attachInfo.newWindowId === undefined || tabId === undefined) {
    console.error('Tab or Window ID is undefined')
    return
  }
  let pendingDetachedTab = pendingDetachedTabs.get(tabId)
  let transferToken = pendingDetachedTab?.token
  const refreshPendingDetachedTab = (): boolean => {
    const latestPendingDetachedTab = pendingDetachedTabs.get(tabId)
    if (transferToken && latestPendingDetachedTab?.token !== transferToken) {
      return false
    }
    if (!transferToken && latestPendingDetachedTab) {
      pendingDetachedTab = latestPendingDetachedTab
      transferToken = latestPendingDetachedTab.token
    }
    return true
  }
  // The session tree page moved into its own window (e.g. Firefox "Add tab to
  // taskbar", #73): drop it from its source window instead of tracking it.
  const isAttachedToSessionTreeWindow = (): boolean => {
    if (attachInfo.newWindowId !== Tree.sessionTreeWindowId) return false
    if (pendingDetachedTab) commitPendingDetachedTab(tabId, pendingDetachedTab)
    return true
  }
  if (isAttachedToSessionTreeWindow()) return
  let window = Tree.Items.filter(Tree.isWindow).find(
    (w) => w.id === attachInfo.newWindowId,
  )
  if (!window) {
    SessionRestore.beginWindowClassification(attachInfo.newWindowId)
    await SessionRestore.waitForWindowClassification(attachInfo.newWindowId)
    if (!refreshPendingDetachedTab()) return
    if (isAttachedToSessionTreeWindow()) return
    window = Tree.Items.filter(Tree.isWindow).find(
      (w) => w.id === attachInfo.newWindowId,
    )
    if (!window) {
      console.error('Window not found in session tree')
      return
    }
  }
  if (
    pendingDetachedTab &&
    pendingDetachedTab.sourceWindowIncognito !== window.incognito
  ) {
    console.debug(
      'Ignoring a browser tab transfer across the normal/private boundary:',
      tabId,
    )
    return
  }
  let tab: browser.tabs.Tab
  try {
    tab = await browser.tabs.get(tabId)
  } catch (error) {
    console.error('Failed to read attached tab:', error)
    return
  }
  if (!refreshPendingDetachedTab()) return
  if (!tab) {
    console.error('Tab not found in window')
    return
  }
  if (tab.windowId !== undefined && tab.windowId !== attachInfo.newWindowId) {
    console.debug(
      'Ignoring a stale tab attachment whose tab is still in its source window:',
      tabId,
    )
    return
  }

  // if tab is already added to tree, return
  const existingTab = window.children.find(
    (t) => t.type === TreeItemType.TAB && t.id === tabId,
  )
  if (existingTab) {
    if (pendingDetachedTab && existingTab.uid !== pendingDetachedTab.tab.uid) {
      commitPendingDetachedTab(tabId, pendingDetachedTab)
    } else if (
      transferToken &&
      pendingDetachedTabs.get(tabId)?.token === transferToken
    ) {
      pendingDetachedTabs.delete(tabId)
    }
    return
  }

  // get the id of the tab to the right in the browser
  let tabToRight: browser.tabs.Tab[]
  try {
    tabToRight = await browser.tabs.query({
      windowId: attachInfo.newWindowId,
      index: tab.index + 1,
    })
  } catch (error) {
    console.error('Failed to read attached tab position:', error)
    return
  }
  if (!refreshPendingDetachedTab()) return
  const tabToRightId = tabToRight.length > 0 ? tabToRight[0].id : undefined
  let targetTabIndex: number | undefined
  if (tabToRightId === undefined) {
    targetTabIndex = tab.pinned
      ? window.children.findLastIndex(
          (t) => t.type === TreeItemType.TAB && t.pinned,
        ) + 1
      : undefined
  } else {
    // if there is a tab to the right, insert it to the left of that tab
    const tabToRightIndex = window.children.findIndex(
      (tab) => tab.type === TreeItemType.TAB && tab.id === tabToRightId,
    )
    const lastPinnedIndex =
      window.children.findLastIndex(
        (t) => t.type === TreeItemType.TAB && t.pinned,
      ) + 1
    targetTabIndex =
      tab.pinned && lastPinnedIndex < tabToRightIndex
        ? lastPinnedIndex
        : tabToRightIndex
  }

  const detachedSnapshot = pendingDetachedTab?.tab
  if (pendingDetachedTab) {
    commitPendingDetachedTab(tabId, pendingDetachedTab)
  }
  const parentUid =
    detachedSnapshot?.parentUid &&
    window.children.some((child) => child.uid === detachedSnapshot.parentUid)
      ? detachedSnapshot.parentUid
      : undefined
  const container =
    Tree.containerForCookieStore(tab.cookieStoreId) ??
    detachedSnapshot?.container
  const tabUid = detachedSnapshot
    ? Tree.addTab(
        tab.active,
        window.uid,
        tabId,
        false,
        tab.discarded ? State.DISCARDED : State.OPEN,
        tab.title || i18n.t('untitled'),
        tab.url || '',
        tab.pinned || false,
        targetTabIndex,
        parentUid,
        detachedSnapshot.uid,
        true,
        detachedSnapshot.tabGroup,
        container,
      )
    : Tree.addTab(
        tab.active,
        window.uid,
        tabId,
        false,
        tab.discarded ? State.DISCARDED : State.OPEN,
        tab.title || i18n.t('untitled'),
        tab.url || '',
        tab.pinned || false,
        targetTabIndex,
      )
  if (!detachedSnapshot) updateTabContainerFromBrowserTab(tabUid, tab)
  if (tabUid && detachedSnapshot) {
    Tree.updateTab(
      { tabUid },
      {
        collapsed: detachedSnapshot.collapsed,
        customLabel: detachedSnapshot.customLabel,
        isParent: detachedSnapshot.isParent,
        isVisible: detachedSnapshot.isVisible,
        savedTime: detachedSnapshot.savedTime,
      },
    )
  }
  if (
    transferToken &&
    pendingDetachedTabs.get(tabId)?.token === transferToken
  ) {
    pendingDetachedTabs.delete(tabId)
  }
  if (tabUid && (tab.groupId ?? -1) !== -1) {
    await Tree.tabGroupMembershipChanged(tabId, tab.groupId!)
  }
}

/**
 * When a window is focused, set the active window in the session tree.
 */
function windowsOnFocusChanged(windowId: number): void {
  Tree.setActiveWindow(windowId)
}

/**
 * When a tab is activated, set the active tab in the session tree.
 */
function tabsOnActivated(
  activeInfo: browser.tabs._OnActivatedActiveInfo,
): void {
  Tree.tabOnActivated(activeInfo)
}

/**
 * When the browser action is clicked, open the session tree.
 */
function browserActionOnClicked(): void {
  Tree.openSessionTree().catch((error) => {
    console.error('Error opening SessionTree:', error)
  })
}

/**
 * Listen for messages from the Vue component session tree.
 * Most of these will be user actions performed in the session tree.
 */
function onMessage(message: Messages.SessionTreeMessage): void {
  void dispatchCommand(message)
}

async function dispatchCommand(
  message: Messages.SessionTreeMessage,
): Promise<void | SessionTreeCommandResult> {
  const coordination = getCommandCoordination(message)
  if (coordination) {
    return coordinateCommand({
      itemUids: coordination.itemUids,
      operationKey: JSON.stringify(message),
      coalesce: coordination.coalesce,
      run: () => dispatchCommandNow(message),
    })
  }

  return dispatchCommandNow(message)
}

function getCommandCoordination(message: Messages.SessionTreeMessage):
  | {
      itemUids: UID[]
      coalesce: boolean
    }
  | undefined {
  if (message.action === 'openTab') {
    return {
      itemUids: [message.tabUid, message.windowUid],
      coalesce: true,
    }
  }
  if (
    message.action === 'closeTab' ||
    message.action === 'saveTab' ||
    message.action === 'focusTab' ||
    message.action === 'reloadTab' ||
    message.action === 'unloadTab'
  ) {
    return { itemUids: [message.tabUid], coalesce: true }
  }
  if (message.action === 'setTabsContainer') {
    return { itemUids: message.tabUids, coalesce: false }
  }
  if (
    message.action === 'openWindow' ||
    message.action === 'closeWindow' ||
    message.action === 'saveWindow'
  ) {
    return { itemUids: [message.windowUid], coalesce: true }
  }
  if (
    message.action === 'moveTreeItems' ||
    message.action === 'duplicateTreeItems' ||
    message.action === 'treeItemIndentIncrease' ||
    message.action === 'treeItemIndentDecrease'
  ) {
    return { itemUids: message.itemUIDs, coalesce: false }
  }
  if (message.action === 'moveWindows') {
    return { itemUids: message.windowUIDs, coalesce: false }
  }
  if (message.action === 'deleteTreeItems') {
    return { itemUids: message.itemUIDs, coalesce: false }
  }
  if (message.action === 'pinTabs' || message.action === 'unpinTabs') {
    return { itemUids: message.tabUids, coalesce: false }
  }
}

async function dispatchCommandNow(
  message: Messages.SessionTreeMessage,
): Promise<void | SessionTreeCommandResult> {
  if (message.action === 'closeTab') {
    await Tree.closeTab(message)
  } else if (message.action === 'saveTab') {
    await Tree.saveTab(message)
  } else if (message.action === 'openTab') {
    await Tree.openTab(message)
  } else if (message.action === 'setTabsContainer') {
    return Tree.setTabsContainer(message)
  } else if (message.action === 'createContainer') {
    return Tree.createContainer(message)
  } else if (message.action === 'reloadTab') {
    Browser.reloadTab({
      tabId: Tree.resolveTabId(message.tabUid, message.tabId),
    })
  } else if (message.action === 'unloadTab') {
    await Browser.unloadTab(Tree.resolveTabId(message.tabUid, message.tabId))
  } else if (message.action === 'closeWindow') {
    await Tree.closeWindow(message)
  } else if (message.action === 'saveWindow') {
    await Tree.saveAndRemoveWindow(message)
  } else if (message.action === 'openWindow') {
    return Tree.openWindow(message)
  } else if (message.action === 'focusTab') {
    Browser.focusTabAndWindow({
      tabId: Tree.resolveTabId(message.tabUid, message.tabId),
      windowId: message.windowId,
    })
  } else if (message.action === 'focusWindow') {
    Browser.focusWindow(message)
  } else if (message.action === 'openWindowsInSameLocationUpdated') {
    Tree.updateWindowPositionInterval()
  } else if (message.action === 'registerSessionTreeWindow') {
    await Tree.registerSessionTreeWindow(message.windowId)
  } else if (message.action === 'toggleCollapseTab') {
    Tree.toggleCollapseTab(message.tabUid)
  } else if (message.action === 'toggleCollapseWindow') {
    Tree.toggleCollapseWindow(message.windowUid)
  } else if (message.action === 'updateWindowTitle') {
    const window = Tree.windowsByUid.get(message.windowUid)
    if (window) {
      Tree.updateWindow(message.windowUid, {
        title: normalizeEditTextValue('window-title', message.newTitle) ?? '',
      })
    }
  } else if (message.action === 'updateCustomLabel') {
    const tab = Tree.tabsByUid.get(message.uid)
    if (tab) {
      Tree.updateTab(
        { tabUid: message.uid },
        {
          customLabel: normalizeEditTextValue(
            'custom-label',
            message.customLabel ?? '',
          ),
        },
      )
    }
  } else if (message.action === 'createNote') {
    Tree.createNote(
      message.parentUid,
      message.index,
      message.text === undefined
        ? undefined
        : normalizeEditTextValue('note', message.text),
    )
  } else if (message.action === 'updateNoteText') {
    Tree.updateNoteText(
      message.noteUid,
      normalizeEditTextValue('note', message.text) ?? '',
    )
  } else if (message.action === 'toggleCollapseNote') {
    Tree.toggleCollapseNote(message.noteUid)
  } else if (message.action === 'removeNote') {
    Tree.removeNote(message.noteUid)
  } else if (message.action === 'createSeparator') {
    Tree.createSeparator(message.parentUid, message.index)
  } else if (message.action === 'removeSeparator') {
    Tree.removeSeparator(message.separatorUid)
  } else if (message.action === 'createSeparatorBelow') {
    Tree.createSeparatorBelow(message.separatorUid)
  } else if (message.action === 'deselectAllItems') {
    Tree.deselectAllItems()
  } else if (message.action === 'importExternalUrls') {
    await Tree.importExternalUrls(message)
  } else if (message.action === 'moveFirefoxNativeTabs') {
    await Tree.moveFirefoxNativeTabs(message)
  } else if (message.action === 'moveTreeItems') {
    await Tree.moveTreeItems(
      message.itemUIDs,
      message.targetIndex,
      message.parentUid,
      message.targetWindowUid,
      message.copy,
      message.includeDescendants,
    )
  } else if (message.action === 'moveWindows') {
    await Tree.moveWindows(
      message.windowUIDs,
      message.targetIndex,
      message.copy,
    )
  } else if (message.action === 'duplicateTreeItems') {
    await Tree.duplicateTreeItems(message.itemUIDs, message.includeDescendants)
  } else if (message.action === 'deleteTreeItems') {
    await Tree.deleteTreeItems(message.itemUIDs)
  } else if (message.action === 'treeItemIndentIncrease') {
    await Tree.treeItemIndentIncrease(message.itemUIDs)
  } else if (message.action === 'treeItemIndentDecrease') {
    await Tree.treeItemIndentDecrease(message.itemUIDs)
  } else if (message.action === 'pinTabs') {
    Tree.pinTabs(message.tabUids)
  } else if (message.action === 'unpinTabs') {
    Tree.unpinTabs(message.tabUids)
  } else if (message.action === 'printSessionTree') {
    Tree.printSessionTree()
  }
}

/**
 * When the context menu is closed, clear Selection and remove all custom context menu items,
 * then recreate the browser action context menu.
 */
async function onContextMenuHidden(): Promise<void> {
  Selection.clearSelection()
  try {
    await browser.menus.removeAll()
  } catch (error) {
    console.error('Failed to remove hidden context menu items:', error)
  }
  Actions.setupBrowserActionMenu()
}
