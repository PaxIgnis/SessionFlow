import { i18n, formatNumber } from '@/services/i18n'
import { sendTreeCommand } from '@/services/runtime-port-service'
import { missingContainers } from '@/services/foreground-container-actions'
import {
  closeModal,
  type ContainerRecoveryTarget,
  ModalState,
  openContainerRecoveryModal,
} from '@/services/modal-state'
import {
  showNotification,
  showPrivateWindowAccessRequired,
} from '@/services/notification-state'
import { SessionTree } from '@/services/foreground-tree'
import { Settings } from '@/services/settings'
import { canUnloadTab } from '@/services/tree-utils'
import { isPrivateWindowAccessAllowed } from '@/services/utils'
import * as Messages from '@/types/messages'
import type { SessionTreeCommandResult } from '@/types/runtime-port-service'
import { State, Tab, TreeItemType, Window } from '@/types/session-tree'
import { nextTick } from 'vue'

function warningMessage(result: SessionTreeCommandResult | undefined): string {
  return result?.warnings?.map((warning) => warning.message).join(' ') ?? ''
}

async function sendActionCommand(
  message: Messages.SessionTreeMessage,
  failureMessage: string,
): Promise<void> {
  try {
    const result = await sendTreeCommand(message)
    const warning = warningMessage(result)
    if (warning) showNotification(warning)
  } catch (error) {
    showNotification(`${failureMessage}: ${error}`)
  }
}

async function sendBulkCommands(
  messages: Messages.SessionTreeMessage[],
  failureMessage: (failedCount: number, totalCount: number) => string,
  sequential = false,
): Promise<void> {
  const results = sequential
    ? await settleInOrder(messages)
    : await Promise.allSettled(
        messages.map((message) => sendTreeCommand(message)),
      )
  const failedCount = results.filter(
    (result) => result.status === 'rejected',
  ).length
  const warnings = results.flatMap((result) =>
    result.status === 'fulfilled'
      ? (result.value?.warnings?.map((warning) => warning.message) ?? [])
      : [],
  )
  const notificationParts: string[] = []
  if (failedCount > 0) {
    notificationParts.push(failureMessage(failedCount, messages.length))
  }
  if (warnings.length > 0) notificationParts.push(warnings.join(' '))
  if (notificationParts.length > 0) {
    showNotification(notificationParts.join(' '))
  }
}

async function settleInOrder(messages: Messages.SessionTreeMessage[]) {
  const results: PromiseSettledResult<
    Awaited<ReturnType<typeof sendTreeCommand>>
  >[] = []
  for (const message of messages) {
    results.push(...(await Promise.allSettled([sendTreeCommand(message)])))
  }
  return results
}

// ==============================
// Tab Messages
// ==============================

export async function setTabsContainer(
  tabUids: UID[],
  cookieStoreId?: string,
): Promise<void> {
  const uniqueUids = [...new Set(tabUids)]
  if (uniqueUids.length === 0) return
  // One command for the selection; partial failures come back as a warning.
  return sendBulkCommands(
    [{ action: 'setTabsContainer', tabUids: uniqueUids, cookieStoreId }],
    () =>
      i18n.t('containerChangeFailed', [
        formatNumber(uniqueUids.length),
        formatNumber(uniqueUids.length),
      ]),
  )
}

export async function createContainer(
  details: Omit<Messages.CreateContainerMessage, 'action'>,
  tabUids: UID[] = [],
): Promise<void> {
  const result = await sendTreeCommand({
    action: 'createContainer',
    ...details,
  })
  if (tabUids.length) {
    if (!result?.createdContainerStoreId) {
      throw new Error(i18n.t('containerCreateFailed'))
    }
    await setTabsContainer(tabUids, result.createdContainerStoreId)
  }
}

/**
 * Moves tabs into the group with this Session Flow UID, or out of their
 * groups when it is omitted. Failures are reported as a notification.
 */
export async function setTabsGroup(
  tabUids: UID[],
  groupUid?: UID,
): Promise<void> {
  const uniqueUids = [...new Set(tabUids)]
  if (uniqueUids.length === 0) return
  try {
    await sendTreeCommand({
      action: 'setTabsGroup',
      tabUids: uniqueUids,
      ...(groupUid !== undefined ? { groupUid } : {}),
    })
  } catch (error) {
    console.error('Failed to change the tab group of tabs:', error)
    const count = formatNumber(uniqueUids.length)
    showNotification(i18n.t('tabGroupChangeFailed', [count, count]))
  }
}

/** Creates a group holding these tabs. Rejects so the caller can show why. */
export async function createTabGroup(
  tabUids: UID[],
  newGroup: NonNullable<Messages.SetTabsGroupMessage['newGroup']>,
): Promise<void> {
  const uniqueUids = [...new Set(tabUids)]
  if (uniqueUids.length === 0) return
  await sendTreeCommand({
    action: 'setTabsGroup',
    tabUids: uniqueUids,
    newGroup,
  })
}

export function closeTab(tabId: number, tabUid: UID): Promise<void> {
  return sendActionCommand(
    {
      action: 'closeTab',
      tabId: tabId,
      tabUid: tabUid,
    } as Messages.CloseTabMessage,
    i18n.t('sessionFlowCouldNotCloseTheTab'),
  )
}

export function focusTab(tabId: number, tabUid: UID, windowId: number) {
  void sendTreeCommand({
    action: 'focusTab',
    tabId: tabId,
    tabUid: tabUid,
    windowId: windowId,
  } as Messages.FocusTabMessage)
}

type TabRecoveryTarget = Extract<ContainerRecoveryTarget, { type: 'tab' }>

function tabRecoveryTarget(tab: Tab): TabRecoveryTarget {
  return {
    type: 'tab',
    tabUid: tab.uid,
    windowUid: tab.windowUid,
    url: tab.url,
    containerStoreId: tab.container?.cookieStoreId,
  }
}

function isLiveTab(tab: Tab): boolean {
  return tab.state === State.OPEN || tab.state === State.DISCARDED
}

function tabsInTreeOrder(tabs: Tab[]): Tab[] {
  const order = new Map<UID, number>()
  let index = 0
  for (const item of SessionTree.reactiveItems.value) {
    if (item.type !== TreeItemType.WINDOW) continue
    for (const child of item.children) {
      if (child.type === TreeItemType.TAB) order.set(child.uid, index++)
    }
  }
  return [...tabs].sort(
    (left, right) =>
      (order.get(left.uid) ?? Number.MAX_SAFE_INTEGER) -
      (order.get(right.uid) ?? Number.MAX_SAFE_INTEGER),
  )
}

async function sendOpenTabTarget(
  target: TabRecoveryTarget,
  recovery?: {
    strategy: Messages.ContainerRecoveryStrategy
    storeIds: string[]
  },
): Promise<void> {
  await sendTreeCommand({
    action: 'openTab',
    tabUid: target.tabUid,
    windowUid: target.windowUid,
    url: target.url,
    active: target.active,
    ...(target.discarded ? { discarded: true } : {}),
    ...(recovery
      ? {
          containerRecovery: recovery.strategy,
          containerRecoveryStoreIds: recovery.storeIds,
        }
      : {}),
  })
}

export async function openTab(tabUid: UID, windowUid: UID, url: string) {
  const target: TabRecoveryTarget = {
    type: 'tab',
    tabUid,
    windowUid,
    url,
    active: Settings.values.focusTabOnOpen,
  }
  const tab = SessionTree.tabsByUid.get(tabUid)
  if (tab) {
    const missing = await missingContainers([tab])
    if (missing.length > 0) {
      openContainerRecoveryModal(target, missing)
      return
    }
  }
  await sendActionCommand(
    {
      action: 'openTab',
      tabUid: target.tabUid,
      windowUid: target.windowUid,
      url: target.url,
      active: target.active,
    },
    i18n.t('sessionFlowCouldNotOpenTheTab'),
  )
}

export async function openTabs(tabs: Array<Tab>): Promise<void> {
  let eligibleTabs = tabsInTreeOrder(
    tabs.filter((tab) => tab.state === State.SAVED),
  )
  if (eligibleTabs.length === 0) return
  const privateTabs = eligibleTabs.filter(
    (tab) => SessionTree.windowsByUid.get(tab.windowUid)?.incognito === true,
  )
  if (privateTabs.length > 0 && !(await isPrivateWindowAccessAllowed())) {
    eligibleTabs = eligibleTabs.filter(
      (tab) => SessionTree.windowsByUid.get(tab.windowUid)?.incognito !== true,
    )
    showPrivateWindowAccessRequired('tab')
    if (eligibleTabs.length === 0) return
  }
  // Like opening a saved window: the first tab loads, and with "open saved
  // windows lazily" on the rest open unloaded until they are clicked.
  const discardRest = Settings.values.openWindowWithTabsDiscarded
  const targets: TabRecoveryTarget[] = eligibleTabs.map((tab, index) => ({
    ...tabRecoveryTarget(tab),
    active: Settings.values.focusTabOnOpen && index === 0,
    ...(discardRest && index > 0 ? { discarded: true } : {}),
  }))
  const openTabMessage = (
    target: TabRecoveryTarget,
  ): Messages.SessionTreeMessage => ({
    action: 'openTab',
    tabUid: target.tabUid,
    windowUid: target.windowUid,
    url: target.url,
    active: target.active,
    ...(target.discarded ? { discarded: true } : {}),
  })
  if (!eligibleTabs.some((tab) => tab.container)) {
    await sendBulkCommands(
      targets.map(openTabMessage),
      (failedCount, totalCount) =>
        i18n.t('failedOpenTabs', [
          formatNumber(failedCount),
          formatNumber(totalCount),
        ]),
    )
    return
  }
  const missing = await missingContainers(eligibleTabs)
  if (missing.length > 0) {
    openContainerRecoveryModal({ type: 'tabs', tabs: targets }, missing)
    return
  }
  await sendBulkCommands(
    targets.map(openTabMessage),
    (failedCount, totalCount) =>
      i18n.t('failedOpenTabs', [
        formatNumber(failedCount),
        formatNumber(totalCount),
      ]),
  )
}

export async function pinTabs(tabs: Array<Tab>): Promise<void> {
  const eligibleTabs = tabs.filter((tab) => !tab.pinned)
  if (eligibleTabs.length === 0) return
  try {
    await sendTreeCommand({
      action: 'pinTabs',
      tabUids: eligibleTabs.map((tab) => tab.uid),
    })
  } catch (error) {
    console.error('Failed to pin tabs:', error)
    const count = formatNumber(eligibleTabs.length)
    showNotification(i18n.t('failedPinTabs', [count, count]))
  }
}

export function reloadTab(tabId: number, tabUid: UID) {
  void sendTreeCommand({
    action: 'reloadTab',
    tabId: tabId,
    tabUid: tabUid,
  } as Messages.ReloadTabMessage)
}

export function reloadTabs(tabs: Array<Tab>): Promise<void> {
  const eligibleTabs = tabs.filter(isLiveTab)
  if (eligibleTabs.length === 0) return Promise.resolve()
  return sendBulkCommands(
    eligibleTabs.map((tab) => ({
      action: 'reloadTab',
      tabId: tab.id,
      tabUid: tab.uid,
    })),
    (failedCount, totalCount) =>
      i18n.t('failedReloadTabs', [
        formatNumber(failedCount),
        formatNumber(totalCount),
      ]),
  )
}

export function unloadTabs(tabs: Array<Tab>): Promise<void> {
  const eligibleTabs = tabs.filter(canUnloadTab)
  if (eligibleTabs.length === 0) return Promise.resolve()
  return sendBulkCommands(
    eligibleTabs.map((tab) => ({
      action: 'unloadTab',
      tabId: tab.id,
      tabUid: tab.uid,
    })),
    (failedCount, totalCount) =>
      i18n.t('failedUnloadTabs', [
        formatNumber(failedCount),
        formatNumber(totalCount),
      ]),
  )
}

export function saveTab(tabId: number, tabUid: UID): Promise<void> {
  return sendActionCommand(
    {
      action: 'saveTab',
      tabId: tabId,
      tabUid: tabUid,
    },
    i18n.t('sessionFlowCouldNotSaveTheTab'),
  )
}

export function saveTabs(tabs: Array<Tab>): Promise<void> {
  const eligibleTabs = tabs.filter(isLiveTab)
  if (eligibleTabs.length === 0) return Promise.resolve()
  return sendBulkCommands(
    eligibleTabs.map((tab) => ({
      action: 'saveTab',
      tabId: tab.id,
      tabUid: tab.uid,
    })),
    (failedCount, totalCount) =>
      i18n.t('failedSaveTabs', [
        formatNumber(failedCount),
        formatNumber(totalCount),
      ]),
  )
}

export async function tabDoubleClick(
  tabId: number,
  windowId: number,
  tabUid: UID,
  windowUid: UID,
  state: State,
  url: string,
  incognito = false,
): Promise<void> {
  if (state === State.OPEN || state === State.DISCARDED) {
    const tabDoubleClickAction = Settings.values.doubleClickOnOpenTab

    if (tabDoubleClickAction === 'save') {
      saveTab(tabId, tabUid)
    }
    if (tabDoubleClickAction === 'close') {
      closeTab(tabId, tabUid)
    } else if (tabDoubleClickAction === 'reload') {
      reloadTab(tabId, tabUid)
    } else if (tabDoubleClickAction === 'duplicate') {
      duplicateTreeItems([tabUid], false)
    } else if (tabDoubleClickAction === 'focus') {
      focusTab(tabId, tabUid, windowId)
    }
  } else if (state === State.SAVED) {
    const tabDoubleClickAction = Settings.values.doubleClickOnSavedTab

    if (tabDoubleClickAction === 'open') {
      if (incognito && !(await canOpenPrivateItem('tab'))) {
        return
      }
      await openTab(tabUid, windowUid, url)
    } else if (tabDoubleClickAction === 'remove') {
      closeTab(tabId, tabUid)
    } else if (tabDoubleClickAction === 'duplicate') {
      duplicateTreeItems([tabUid], false)
    }
  }
}

export async function treeItemDoubleClick(item: Tab | Window): Promise<void> {
  if (item.type === TreeItemType.WINDOW) {
    await windowDoubleClick(item.uid, item.id, item.state, item.incognito)
    return
  }

  const window = SessionTree.windowsByUid.get(item.windowUid)
  if (!window) {
    console.warn(
      'Could not find parent window for tab double-click action',
      item,
    )
    return
  }

  await tabDoubleClick(
    item.id,
    window.id,
    item.uid,
    item.windowUid,
    item.state,
    item.url,
    window.incognito,
  )
}

/**
 * Opens a saved tab or window, or switches to one that is already open,
 * whatever double-clicking is set to do.
 */
export async function openOrFocusItem(item: Tab | Window): Promise<void> {
  if (item.type === TreeItemType.WINDOW) {
    await windowDoubleClick(item.uid, item.id, item.state, item.incognito)
    return
  }
  const window = SessionTree.windowsByUid.get(item.windowUid)
  if (!window) return
  if (item.state !== State.SAVED) {
    focusTab(item.id, item.uid, window.id)
  } else if (!window.incognito || (await canOpenPrivateItem('tab'))) {
    await openTab(item.uid, item.windowUid, item.url)
  }
}

export function toggleCollapseTab(tabUid: UID, eventTime?: number) {
  return sendCollapseToggle({ action: 'toggleCollapseTab', tabUid }, eventTime)
}

export async function unpinTabs(tabs: Array<Tab>): Promise<void> {
  // Unpin the last pinned tab first, so the tabs keep their order.
  const eligibleTabs = tabs.filter((tab) => tab.pinned).reverse()
  if (eligibleTabs.length === 0) return
  try {
    await sendTreeCommand({
      action: 'unpinTabs',
      tabUids: eligibleTabs.map((tab) => tab.uid),
    })
  } catch (error) {
    console.error('Failed to unpin tabs:', error)
    const count = formatNumber(eligibleTabs.length)
    showNotification(i18n.t('failedUnpinTabs', [count, count]))
  }
}

export function updateCustomLabel(uid: UID, customLabel?: string) {
  void sendTreeCommand({
    action: 'updateCustomLabel',
    uid: uid,
    customLabel,
  } as Messages.UpdateCustomLabelMessage).catch((error) => {
    console.error('Failed to update custom label:', error)
  })
}

// ==============================
// Window Messages
// ==============================

export function closeWindow(windowId: number, windowUid: UID): Promise<void> {
  return sendActionCommand(
    {
      action: 'closeWindow',
      windowId: windowId,
      windowUid: windowUid,
    },
    i18n.t('sessionFlowCouldNotCloseTheWindow'),
  )
}

export function saveWindow(windowId: number, windowUid: UID): Promise<void> {
  return sendActionCommand(
    {
      action: 'saveWindow',
      windowId: windowId,
      windowUid: windowUid,
    },
    i18n.t('sessionFlowCouldNotSaveTheWindow'),
  )
}

export function saveWindows(windows: Array<Window>): Promise<void> {
  return sendBulkCommands(
    windows.map((window) => ({
      action: 'saveWindow',
      windowId: window.id,
      windowUid: window.uid,
    })),
    (failedCount, totalCount) =>
      i18n.t('failedSaveWindows', [
        formatNumber(failedCount),
        formatNumber(totalCount),
      ]),
  )
}

export async function openWindows(windows: Array<Window>): Promise<void> {
  let eligibleWindows = windows.filter((window) => window.state === State.SAVED)
  if (
    eligibleWindows.some((window) => window.incognito) &&
    !(await isPrivateWindowAccessAllowed())
  ) {
    eligibleWindows = eligibleWindows.filter((window) => !window.incognito)
    showPrivateWindowAccessRequired('window')
  }
  if (eligibleWindows.length === 0) return
  const windowUids = eligibleWindows.map((window) => window.uid)
  // One prompt covers the whole selection; a prompt per window would replace
  // the previous one and silently drop that window.
  const target: ContainerRecoveryTarget = { type: 'windows', windowUids }
  const missing = await missingContainers(recoveryTargetTabs(target))
  if (missing.length > 0) {
    openContainerRecoveryModal(target, missing)
    return
  }
  await sendBulkCommands(
    windowUids.map((windowUid) => ({ action: 'openWindow', windowUid })),
    (failedCount, totalCount) =>
      i18n.t('failedOpenWindows', [
        formatNumber(failedCount),
        formatNumber(totalCount),
      ]),
    true,
  )
}

export async function windowDoubleClick(
  windowUid: UID,
  windowId: number,
  state: State,
  incognito = false,
): Promise<void> {
  if (state === State.SAVED) {
    if (incognito && !(await canOpenPrivateItem('window'))) {
      return
    }
    const window = SessionTree.windowsByUid.get(windowUid)
    if (window) {
      const missing = await missingContainers(
        window.children.filter(
          (item): item is Tab => item.type === TreeItemType.TAB,
        ),
      )
      if (missing.length > 0) {
        openContainerRecoveryModal({ type: 'window', windowUid }, missing)
        return
      }
    }
    await sendActionCommand(
      {
        action: 'openWindow',
        windowUid,
      },
      i18n.t('sessionFlowCouldNotOpenTheWindow'),
    )
  } else if (state === State.OPEN) {
    void sendTreeCommand({
      action: 'focusWindow',
      windowId: windowId,
    })
  }
}

export async function resolveContainerRecoveryModal(
  strategy: Messages.ContainerRecoveryStrategy,
): Promise<void> {
  if (containerRecoveryRequest) return containerRecoveryRequest
  const modal = ModalState.active
  if (modal?.kind !== 'containerRecovery') return
  const target = copyContainerRecoveryTarget(modal.target)
  const shownMissingContainers = modal.missingContainers.map((container) => ({
    ...container,
  }))
  const consentedStoreIds = shownMissingContainers.map(
    (container) => container.cookieStoreId,
  )
  containerRecoveryRequest = (async () => {
    try {
      await sendContainerRecoveryTarget(target, {
        strategy,
        storeIds: consentedStoreIds,
      })
      closeModal()
    } catch (error) {
      if (String(error).includes(Messages.CONTAINER_RECOVERY_STALE_ERROR)) {
        try {
          await refreshContainerRecoveryModal(target)
        } catch (refreshError) {
          await retainRemainingBulkRecoveryTarget(target)
          showNotification(i18n.t('recoverContainer', [String(refreshError)]))
        }
      } else {
        await retainRemainingBulkRecoveryTarget(target)
        showNotification(i18n.t('recoverContainer', [String(error)]))
      }
    }
  })()
  try {
    await containerRecoveryRequest
  } finally {
    containerRecoveryRequest = undefined
  }
}

let containerRecoveryRequest: Promise<void> | undefined

function copyContainerRecoveryTarget(
  target: ContainerRecoveryTarget,
): ContainerRecoveryTarget {
  if (target.type === 'tab') return { ...target }
  if (target.type === 'tabs') {
    return { type: 'tabs', tabs: target.tabs.map((tab) => ({ ...tab })) }
  }
  if (target.type === 'windows') {
    return { type: 'windows', windowUids: [...target.windowUids] }
  }
  return { ...target }
}

async function sendContainerRecoveryTarget(
  target: ContainerRecoveryTarget,
  recovery?: {
    strategy: Messages.ContainerRecoveryStrategy
    storeIds: string[]
  },
): Promise<void> {
  if (target.type === 'tab') {
    await sendOpenTabTarget(target, recovery)
    return
  }
  if (target.type === 'tabs') {
    while (target.tabs.length > 0) {
      const tab = target.tabs[0]
      await sendOpenTabTarget(
        tab,
        recovery
          ? {
              ...recovery,
              storeIds: tab.containerStoreId
                ? recovery.storeIds.filter(
                    (storeId) => storeId === tab.containerStoreId,
                  )
                : [],
            }
          : undefined,
      )
      target.tabs.shift()
    }
    return
  }
  if (target.type === 'windows') {
    while (target.windowUids.length > 0) {
      const windowUid = target.windowUids[0]
      const storeIds = new Set(
        windowTabs(windowUid).map((tab) => tab.container?.cookieStoreId),
      )
      await sendOpenWindowTarget(
        windowUid,
        recovery
          ? {
              ...recovery,
              storeIds: recovery.storeIds.filter((id) => storeIds.has(id)),
            }
          : undefined,
      )
      target.windowUids.shift()
    }
    return
  }
  await sendOpenWindowTarget(target.windowUid, recovery)
}

async function sendOpenWindowTarget(
  windowUid: UID,
  recovery?: {
    strategy: Messages.ContainerRecoveryStrategy
    storeIds: string[]
  },
): Promise<void> {
  await sendTreeCommand({
    action: 'openWindow',
    windowUid,
    ...(recovery
      ? {
          containerRecovery: recovery.strategy,
          containerRecoveryStoreIds: recovery.storeIds,
        }
      : {}),
  })
}

function remainingBulkTargets(target: ContainerRecoveryTarget): number {
  if (target.type === 'tabs') return target.tabs.length
  if (target.type === 'windows') return target.windowUids.length
  return 0
}

async function retainRemainingBulkRecoveryTarget(
  target: ContainerRecoveryTarget,
): Promise<void> {
  if (remainingBulkTargets(target) === 0) return
  const remainingMissingContainers = await missingContainers(
    recoveryTargetTabs(target),
  )
  if (remainingMissingContainers.length === 0) {
    closeModal()
    return
  }
  openContainerRecoveryModal(target, remainingMissingContainers)
}

function recoveryTargetTabs(target: ContainerRecoveryTarget): Tab[] {
  if (target.type === 'tab') {
    const tab = SessionTree.tabsByUid.get(target.tabUid)
    return tab ? [tab] : []
  }
  if (target.type === 'tabs') {
    return target.tabs.flatMap((item) => {
      const tab = SessionTree.tabsByUid.get(item.tabUid)
      return tab ? [tab] : []
    })
  }
  if (target.type === 'windows') return target.windowUids.flatMap(windowTabs)
  return windowTabs(target.windowUid)
}

function windowTabs(windowUid: UID): Tab[] {
  return (
    SessionTree.windowsByUid
      .get(windowUid)
      ?.children.filter(
        (item): item is Tab => item.type === TreeItemType.TAB,
      ) ?? []
  )
}

async function refreshContainerRecoveryModal(
  target: ContainerRecoveryTarget,
): Promise<void> {
  const missing = await missingContainers(recoveryTargetTabs(target))
  if (missing.length > 0) {
    openContainerRecoveryModal(target, missing)
    return
  }
  await sendContainerRecoveryTarget(target)
  closeModal()
}

async function canOpenPrivateItem(itemType: 'tab' | 'window') {
  if (await isPrivateWindowAccessAllowed()) return true
  showPrivateWindowAccessRequired(itemType)
  return false
}

export function toggleCollapseWindow(windowUid: UID, eventTime?: number) {
  return sendCollapseToggle(
    { action: 'toggleCollapseWindow', windowUid },
    eventTime,
  )
}

let collapseTogglePending: Promise<void> | undefined
let collapseToggleSettledAt = Number.NEGATIVE_INFINITY

/**
 * Sends a collapse toggle unless another one is still being applied.
 *
 * Expanding a large window renders for hundreds of milliseconds, and clicks
 * made meanwhile wait in the event queue. They used to toggle once each after
 * the render, so the tree kept collapsing and expanding long after the clicks
 * stopped. A toggle requested while another is pending, or by an input event
 * that happened before the last toggle finished rendering, is ignored.
 *
 * @param message - The toggle command.
 * @param eventTime - The triggering event's timeStamp, when there is one.
 * @returns {Promise<void>} Settles once the running toggle is rendered.
 */
function sendCollapseToggle(
  message: Messages.SessionTreeMessage,
  eventTime?: number,
): Promise<void> {
  if (collapseTogglePending) return collapseTogglePending
  if (eventTime !== undefined && eventTime < collapseToggleSettledAt) {
    return Promise.resolve()
  }
  collapseTogglePending = sendTreeCommand(message)
    // The response applies the toggle; wait for Vue to render it.
    .then(() => nextTick())
    .catch((error) => {
      console.error('Failed to toggle collapse:', error)
    })
    .finally(() => {
      collapseTogglePending = undefined
      collapseToggleSettledAt = performance.now()
    })
  return collapseTogglePending
}

export function moveWindows(
  windowUIDs: Array<UID>,
  targetIndex: number,
  copy: boolean = false,
): Promise<void> {
  return sendActionCommand(
    {
      action: 'moveWindows',
      windowUIDs: windowUIDs,
      targetIndex: targetIndex,
      copy: copy,
    },
    i18n.t('sessionFlowCouldNotMoveTheSelectedWindows'),
  )
}

export function moveTreeItems(
  itemUIDs: Array<UID>,
  targetIndex: number,
  parentUid?: UID,
  targetWindowUid?: UID,
  copy: boolean = false,
  includeDescendants?: boolean,
  matchCopiedTabStates?: boolean,
): Promise<void> {
  return sendActionCommand(
    {
      action: 'moveTreeItems',
      itemUIDs,
      targetIndex,
      parentUid,
      targetWindowUid,
      copy,
      includeDescendants,
      ...(matchCopiedTabStates ? { matchCopiedTabStates } : {}),
    } as Messages.MoveTreeItemsMessage,
    i18n.t('sessionFlowCouldNotMoveTheSelectedItems'),
  )
}

export function moveFirefoxNativeTabs(
  firefoxTabIds: number[],
  targetIndex: number,
  parentUid: UID | undefined,
  targetWindowUid: UID,
): Promise<void> {
  return sendActionCommand(
    {
      action: 'moveFirefoxNativeTabs',
      firefoxTabIds,
      targetIndex,
      parentUid,
      targetWindowUid,
    },
    i18n.t('sessionFlowCouldNotMoveTheFirefoxTabs'),
  )
}

export function importExternalUrls(
  items: Messages.ImportExternalUrlsMessage['items'],
  targetIndex: number,
  parentUid?: UID,
  targetWindowUid?: UID,
): Promise<void> {
  return sendActionCommand(
    {
      action: 'importExternalUrls',
      items,
      targetIndex,
      parentUid,
      targetWindowUid,
    } as Messages.ImportExternalUrlsMessage,
    i18n.t('sessionFlowCouldNotImportTheDroppedURLs'),
  )
}

// ==============================
// Tree Messages
// ==============================
export function deselectAllItems() {
  void sendTreeCommand({
    action: 'deselectAllItems',
  })
}

export function registerSessionTreeWindow(windowId: number) {
  void sendTreeCommand({
    action: 'registerSessionTreeWindow',
    windowId,
  })
}

export function updateWindowTitle(windowUid: UID, newTitle: string) {
  void sendTreeCommand({
    action: 'updateWindowTitle',
    windowUid,
    newTitle,
  } as Messages.UpdateWindowTitleMessage)
}

export function duplicateTreeItems(
  itemUIDs: Array<UID>,
  includeDescendants = false,
) {
  // Callers resolve descendant scope so double-click can remain single-item.
  void sendTreeCommand({
    action: 'duplicateTreeItems',
    itemUIDs,
    includeDescendants,
  } as Messages.DuplicateTreeItemsMessage).catch((error) => {
    showNotification(i18n.t('duplicateItems', [String(error)]))
  })
}

export async function deleteTreeItems(itemUIDs: Array<UID>): Promise<void> {
  try {
    await sendTreeCommand({ action: 'deleteTreeItems', itemUIDs })
  } catch (error) {
    showNotification(i18n.t('deleteItems', [String(error)]))
  }
}

export function treeItemIndentIncrease(itemUIDs: Array<UID>) {
  void sendTreeCommand({
    action: 'treeItemIndentIncrease',
    itemUIDs,
  } as Messages.TreeItemIndentIncreaseMessage)
}

export function treeItemIndentDecrease(itemUIDs: Array<UID>) {
  void sendTreeCommand({
    action: 'treeItemIndentDecrease',
    itemUIDs,
  } as Messages.TreeItemIndentDecreaseMessage)
}

// ==============================
// Note Messages
// ==============================

export function createNote(parentUid?: UID, index?: number, text?: string) {
  void sendTreeCommand({
    action: 'createNote',
    parentUid,
    index,
    text,
  } as Messages.CreateNoteMessage)
}

export function removeNote(noteUid: UID) {
  void sendTreeCommand({
    action: 'removeNote',
    noteUid,
  } as Messages.RemoveNoteMessage)
}

export function toggleCollapseNote(noteUid: UID, eventTime?: number) {
  return sendCollapseToggle(
    { action: 'toggleCollapseNote', noteUid },
    eventTime,
  )
}

export function updateNoteText(noteUid: UID, text: string) {
  void sendTreeCommand({
    action: 'updateNoteText',
    noteUid,
    text,
  } as Messages.UpdateNoteTextMessage)
}

// ==============================
// Separator Messages
// ==============================

export function createSeparator(parentUid?: UID, index?: number) {
  void sendTreeCommand({
    action: 'createSeparator',
    parentUid,
    index,
  } as Messages.CreateSeparatorMessage)
}

export function removeSeparator(separatorUid: UID) {
  void sendTreeCommand({
    action: 'removeSeparator',
    separatorUid,
  } as Messages.RemoveSeparatorMessage)
}

export function createSeparatorBelow(separatorUid: UID) {
  void sendTreeCommand({
    action: 'createSeparatorBelow',
    separatorUid,
  } as Messages.CreateSeparatorBelowMessage)
}

// ==============================
// Debug Messages
// ==============================
export function printSessionTree() {
  void sendTreeCommand({
    action: 'printSessionTree',
  })
}
