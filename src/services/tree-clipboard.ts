import {
  collectDescendantUids,
  getEffectiveDragType,
  getTabDropDestination,
  getTreeItem,
  isValidDropTarget,
  resolveDropCommand,
  type DropCommand,
} from '@/services/drop-target'
import { parseClipboardLinks } from '@/services/external-drop'
import * as Messages from '@/services/foreground-messages'
import { SessionTree } from '@/services/foreground-tree'
import { i18n } from '@/services/i18n'
import { getLogicalTreeOrder } from '@/services/selection-actions'
import { Settings } from '@/services/settings'
import {
  mirrorToSystemClipboard,
  newerSystemClipboardText,
  recordSystemClipboardAfterTreeCopy,
} from '@/services/system-clipboard'
import type { ExternalDropItem } from '@/types/external-drop'
import {
  DragType,
  DropPosition,
  DropType,
  TreeItem,
  TreeItemType,
  type Window,
} from '@/types/session-tree'
import { computed, reactive, shallowReactive } from 'vue'

/*
 * Cut, copy and paste of tree items. The clipboard holds UIDs, not copies:
 * a paste uses the items as they are then, and skips any that are gone.
 * A cut changes nothing until it is pasted, when it becomes a move.
 */

export type TreeClipboardMode = 'cut' | 'copy'

/** Where a paste lands: below a tree item, or at the end of the tree. */
export type PasteTarget = TreeItem | null

export const TreeClipboard = reactive<{
  mode: TreeClipboardMode | null
  uids: UID[]
  includeDescendants: boolean
}>({
  mode: null,
  uids: [],
  includeDescendants: false,
})

/** How long cut or copied rows stay highlighted, a little over the CSS fade. */
export const CLIPBOARD_FLASH_MS = 700

/**
 * Rows that were just cut or copied, highlighted briefly so the action shows
 * without a message. Each cut or copy bumps the generation, which restarts
 * the highlight on rows that are still showing the previous one.
 */
export const ClipboardFlash = shallowReactive<{
  uids: ReadonlySet<UID>
  generation: number
}>({
  uids: new Set(),
  generation: 0,
})

/**
 * Rows a paste of the current cut would move, shown dimmed until the paste.
 * Children added to a cut item after the cut are moved too, so this follows
 * the tree.
 */
export const cutRowUids = computed<ReadonlySet<UID>>(() => {
  if (TreeClipboard.mode !== 'cut') return new Set()
  // The descendant scan reads raw arrays, so depend on tree updates directly.
  void SessionTree.revision.value
  return clipboardRowUids()
})

let clipboardFlashTimer: ReturnType<typeof setTimeout> | undefined

export type PastePlan =
  | { ok: true; command: DropCommand; copy: boolean }
  | { ok: false; error: string }

/**
 * Puts the items on the clipboard to be moved by the next paste.
 *
 * @param {TreeItem[]} items - Selected items.
 * @returns {string | undefined} Why the items cannot be cut, if they cannot.
 */
export function cutTreeItems(items: readonly TreeItem[]): string | undefined {
  return setClipboard('cut', items)
}

/**
 * Puts the items on the clipboard to be copied by each paste.
 *
 * @param {TreeItem[]} items - Selected items.
 * @returns {string | undefined} Why the items cannot be copied, if they cannot.
 */
export function copyTreeItems(items: readonly TreeItem[]): string | undefined {
  return setClipboard('copy', items)
}

export function clearTreeClipboard(): void {
  TreeClipboard.mode = null
  TreeClipboard.uids = []
  TreeClipboard.includeDescendants = false
}

/**
 * Why the items cannot go on the clipboard: a paste lands in one place, and
 * windows and tabs never share one.
 *
 * @param {TreeItem[]} items - Selected items.
 * @returns {string | undefined} The reason, or undefined when they can.
 */
export function getClipboardRejection(
  items: readonly TreeItem[],
): string | undefined {
  return rootsRejection(clipboardRoots(items))
}

function rootsRejection(roots: TreeItem[]): string | undefined {
  if (roots.length === 0) return i18n.t('nothingToCutOrCopy')
  if (getEffectiveDragType(roots) === null) {
    return i18n.t('windowsAndTabsCannotBeCutOrCopiedTogether')
  }
  return undefined
}

/** The clipboard items that are still in the tree, in tree order. */
export function getClipboardItems(): TreeItem[] {
  return TreeClipboard.uids
    .map((uid) => getTreeItem(uid))
    .filter((item): item is TreeItem => item !== undefined)
}

/**
 * Works out where the clipboard items would land and the move that puts them
 * there, without changing anything.
 *
 * @param {PasteTarget} target - Item to paste below, or null for the tree end.
 * @returns {PastePlan} The move command, or why there is none.
 */
export function planPaste(target: PasteTarget): PastePlan {
  const items = getClipboardItems()
  if (!TreeClipboard.mode || items.length === 0) {
    return { ok: false, error: i18n.t('nothingToPaste') }
  }
  const sourceType = getEffectiveDragType(items)
  if (sourceType === null) {
    return { ok: false, error: i18n.t('cannotPasteHere') }
  }

  const copy = TreeClipboard.mode === 'copy'
  const destination = pasteDestination(target, sourceType)
  const request = {
    items,
    sourceType,
    ...destination,
    includeDescendants: TreeClipboard.includeDescendants,
  }
  if (!isValidDropTarget({ ...request, copy })) {
    return { ok: false, error: i18n.t('cannotPasteHere') }
  }
  const command = resolveDropCommand(request)
  if (!command) return { ok: false, error: i18n.t('cannotPasteHere') }

  if (
    destination.dropPosition === DropPosition.MID &&
    pastesAtWindowBottom(target)
  ) {
    command.targetIndex = target.children.length
  }
  return { ok: true, command, copy }
}

/**
 * Pastes the clipboard items below the target. A pasted cut empties the
 * clipboard; a copy can be pasted again.
 *
 * @param {PasteTarget} target - Item to paste below, or null for the tree end.
 * @returns {Promise<string | undefined>} Why nothing was pasted, if it was not.
 */
export async function pasteTreeItems(
  target: PasteTarget,
): Promise<string | undefined> {
  if (Settings.values.pasteFromSystemClipboard) {
    const text = await newerSystemClipboardText(getClipboardItems().length > 0)
    if (text !== undefined) {
      // Something newer was copied elsewhere: it replaces the tree clipboard.
      clearTreeClipboard()
      return pasteLinks(parseClipboardLinks(text), target)
    }
  }
  const plan = planPaste(target)
  if (!plan.ok) return plan.error

  const { command, copy } = plan
  if (!copy) clearTreeClipboard()
  await Messages.moveTreeItems(
    command.itemUids,
    command.targetIndex,
    command.parentUid,
    command.targetWindowUid,
    copy,
    command.includeDescendants,
    copy && Settings.values.pastedCopyState === 'match-original',
  )
  return undefined
}

/** The clipboard rows with the children that a paste would take along. */
function clipboardRowUids(): Set<UID> {
  const roots = getClipboardItems()
  const uids = new Set(roots.map((item) => item.uid))
  if (TreeClipboard.includeDescendants) {
    for (const uid of collectDescendantUids(roots, true)) uids.add(uid)
  } else {
    // A window always takes its own rows, whatever the children setting says.
    for (const root of roots) {
      if (root.type !== TreeItemType.WINDOW) continue
      for (const child of root.children) uids.add(child.uid)
    }
  }
  return uids
}

/** Briefly highlights rows, such as those just cut or copied. */
export function flashRows(rowUids: ReadonlySet<UID>): void {
  clearTimeout(clipboardFlashTimer)
  ClipboardFlash.uids = rowUids
  ClipboardFlash.generation++
  clipboardFlashTimer = setTimeout(() => {
    ClipboardFlash.uids = new Set()
  }, CLIPBOARD_FLASH_MS)
}

function setClipboard(
  mode: TreeClipboardMode,
  items: readonly TreeItem[],
): string | undefined {
  const roots = clipboardRoots(items)
  const rejection = rootsRejection(roots)
  if (rejection) return rejection
  TreeClipboard.mode = mode
  TreeClipboard.uids = roots.map((item) => item.uid)
  TreeClipboard.includeDescendants = includeDescendants(roots)
  const rowUids = clipboardRowUids()
  flashRows(rowUids)
  const written = Settings.values.copyToSystemClipboard
    ? mirrorToSystemClipboard(
        getLogicalTreeOrder().filter((item) => rowUids.has(item.uid)),
      )
    : Promise.resolve()
  if (Settings.values.pasteFromSystemClipboard) {
    recordSystemClipboardAfterTreeCopy(written)
  }
  return undefined
}

/**
 * Empties the tree clipboard when something newer was copied elsewhere, so a
 * cut stops showing as pending. A cut or copy made meanwhile is kept.
 */
export async function dropOutdatedTreeClipboard(): Promise<void> {
  if (!Settings.values.pasteFromSystemClipboard || !TreeClipboard.mode) return
  const uids = TreeClipboard.uids
  const newer = await newerSystemClipboardText(true)
  if (newer !== undefined && TreeClipboard.uids === uids) clearTreeClipboard()
}

/**
 * Checks the system clipboard whenever the page gets focus back, as the user
 * may have copied something in another app.
 *
 * @returns {() => void} Removes the listener.
 */
export function setupTreeClipboard(): () => void {
  const listener = () => void dropOutdatedTreeClipboard()
  window.addEventListener('focus', listener)
  return () => window.removeEventListener('focus', listener)
}

/**
 * Adds links as saved tabs where tabs from the tree clipboard would go.
 *
 * @param {ExternalDropItem[]} links - Links read from the system clipboard.
 * @param {PasteTarget} target - Item to paste below, or null for the tree end.
 * @returns {Promise<string | undefined>} Why nothing was pasted, if it was not.
 */
async function pasteLinks(
  links: ExternalDropItem[],
  target: PasteTarget,
): Promise<string | undefined> {
  if (links.length === 0) return i18n.t('theClipboardHasNoLinksToPaste')
  const { destinationType, destinationUid, dropPosition } = pasteDestination(
    target,
    DragType.TAB,
  )
  const destination = getTabDropDestination(
    destinationType,
    destinationUid,
    dropPosition,
  )
  if (!destination) return i18n.t('cannotPasteHere')
  await Messages.importExternalUrls(
    links,
    pastesAtWindowBottom(target)
      ? target.children.length
      : destination.dropIndex,
    destination.dropParentUid,
    destination.targetWindowUid,
  )
  return undefined
}

/** Tabs pasted onto a window go to its bottom, unless set to go to the top. */
function pastesAtWindowBottom(target: PasteTarget): target is Window {
  return (
    target?.type === TreeItemType.WINDOW &&
    Settings.values.pasteTabsIntoWindowPosition === 'bottom'
  )
}

/**
 * The selected items that go on the clipboard, in tree order. A window takes
 * its children along, so children of a selected window are left out.
 */
function clipboardRoots(items: readonly TreeItem[]): TreeItem[] {
  const selectedUids = new Set(items.map((item) => item.uid))
  return getLogicalTreeOrder().filter(
    (item) =>
      selectedUids.has(item.uid) &&
      (item.type === TreeItemType.WINDOW ||
        !item.windowUid ||
        !selectedUids.has(item.windowUid)),
  )
}

function includeDescendants(roots: readonly TreeItem[]): boolean {
  const scope = Settings.values.clipboardIncludeChildren
  if (scope === 'always') return true
  if (scope === 'never') return false
  return roots.some(
    (item) =>
      (item.type === TreeItemType.TAB || item.type === TreeItemType.NOTE) &&
      item.isParent === true &&
      item.collapsed === true,
  )
}

/**
 * Pasted items land directly below the target. Tabs cannot sit beside a
 * window, so tabs pasted onto a window go into it.
 */
function pasteDestination(
  target: PasteTarget,
  sourceType: DragType,
): {
  destinationType: DropType
  destinationUid: UID
  dropPosition: DropPosition
} {
  if (!target) {
    return {
      destinationType: DropType.TREE_END,
      destinationUid: 'tree-end' as UID,
      dropPosition: DropPosition.BELOW,
    }
  }
  if (target.type === TreeItemType.WINDOW) {
    return {
      destinationType: DropType.WINDOW,
      destinationUid: target.uid,
      dropPosition:
        sourceType === DragType.TAB ? DropPosition.MID : DropPosition.BELOW,
    }
  }
  return {
    destinationType:
      target.type === TreeItemType.TAB
        ? DropType.TAB
        : target.type === TreeItemType.NOTE
          ? DropType.NOTE
          : DropType.SEPARATOR,
    destinationUid: target.uid,
    dropPosition: DropPosition.BELOW,
  }
}
