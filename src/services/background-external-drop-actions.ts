import { i18n, formatNumber } from '@/services/i18n'
import { OnCreatedQueue } from '@/services/background-on-created-queue'
import { Tree } from '@/services/background-tree'
import { normalizeExternalDropItems } from '@/services/external-drop'
import * as Utils from '@/services/utils'
import type {
  ImportExternalUrlsMessage,
  MoveFirefoxNativeTabsMessage,
} from '@/types/messages'
import { State, TreeItemType } from '@/types/session-tree'

/** Imports externally dragged URLs into an existing tree window or a new one. */
export async function importExternalUrls(
  message: ImportExternalUrlsMessage,
): Promise<void> {
  const items = normalizeExternalDropItems(message.items)
  if (items.length === 0) return

  if (!message.targetWindowUid) {
    const urls = items.map((item) => getBrowserUrl(item.url, item.title))
    const createdWindow = await OnCreatedQueue.createWindowAndWait({
      url: urls,
    })
    if (createdWindow.id === undefined) {
      throw new Error(i18n.t('externalDropNoWindowId'))
    }
    await Tree.addWindow(createdWindow.id)
    for (const [index, item] of items.entries()) {
      const tabId = createdWindow.tabs?.[index]?.id
      if (!item.customLabel || tabId === undefined) continue
      Tree.updateTab(
        { windowId: createdWindow.id, tabId },
        { customLabel: item.customLabel },
      )
    }
    return
  }

  const targetWindow = Tree.windowsByUid.get(message.targetWindowUid)
  if (!targetWindow) {
    throw new Error(i18n.t('externalDropWindowMissing'))
  }

  const parent = message.parentUid
    ? (Tree.tabsByUid.get(message.parentUid) ??
      Tree.notesByUid.get(message.parentUid))
    : undefined
  if (message.parentUid && (!parent || parent.windowUid !== targetWindow.uid)) {
    throw new Error(i18n.t('externalDropParentMismatch'))
  }

  const requestedIndex = Number.isFinite(message.targetIndex)
    ? Math.trunc(message.targetIndex)
    : targetWindow.children.length
  let targetIndex = Math.max(
    0,
    Math.min(requestedIndex, targetWindow.children.length),
  )
  let parentUid = message.parentUid
  const lastPinnedIndex = targetWindow.children.reduce(
    (lastIndex, item, index) =>
      item.type === TreeItemType.TAB && item.pinned ? index : lastIndex,
    -1,
  )
  if (targetIndex <= lastPinnedIndex) {
    targetIndex = lastPinnedIndex + 1
    parentUid = undefined
  }
  const targetGroup = Tree.savedTabGroup(
    Tree.getDropTabGroup(targetWindow.children, targetIndex, new Set()),
  )
  const importedTabUids: UID[] = []

  for (const [offset, item] of items.entries()) {
    const tabUid = Tree.addTab(
      false,
      targetWindow.uid,
      -1,
      false,
      State.SAVED,
      item.title ?? item.url,
      item.url,
      false,
      targetIndex + offset,
      parentUid,
      undefined,
      true,
      targetGroup,
    )
    if (!tabUid) continue
    if (item.customLabel) {
      Tree.updateTab({ tabUid }, { customLabel: item.customLabel })
    }
    importedTabUids.push(tabUid)
  }

  if (targetWindow.state === State.SAVED) return

  let failedCount = 0
  for (const tabUid of importedTabUids) {
    try {
      await Tree.openTab({
        tabUid,
        windowUid: targetWindow.uid,
      })
    } catch {
      failedCount++
      Tree.removeTab(tabUid)
    }
  }

  if (failedCount > 0) {
    throw new Error(
      i18n.t('externalDropOpenFailed', [
        formatNumber(failedCount),
        formatNumber(importedTabUids.length),
      ]),
    )
  }
}

/** Revalidates protected Firefox tab objects immediately before moving them. */
export async function moveFirefoxNativeTabs(
  message: Omit<MoveFirefoxNativeTabsMessage, 'action'>,
): Promise<void> {
  if (message.firefoxTabIds.length === 0) return

  let browserTabs: browser.tabs.Tab[]
  try {
    browserTabs = await Promise.all(
      message.firefoxTabIds.map((tabId) => browser.tabs.get(tabId)),
    )
  } catch {
    return
  }

  const treeTabUids: UID[] = []
  for (const [index, tabId] of message.firefoxTabIds.entries()) {
    const browserTab = browserTabs[index]
    const treeTab = [...Tree.tabsByUid.values()].find((candidate) => {
      const window = Tree.windowsByUid.get(candidate.windowUid)
      return (
        candidate.id === tabId &&
        browserTab.id === tabId &&
        window?.id === browserTab.windowId
      )
    })
    if (!treeTab) return
    treeTabUids.push(treeTab.uid)
  }

  await Tree.moveTreeItems(
    treeTabUids,
    message.targetIndex,
    message.parentUid,
    message.targetWindowUid,
    false,
    false,
  )
}

function getBrowserUrl(url: string, title?: string): string {
  return Utils.isPrivilegedUrl(url)
    ? Utils.getRedirectUrl(url, title ?? url)
    : url
}
