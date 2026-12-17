import {
  getEffectiveDragType,
  getTreeItem,
  isValidDropTarget,
  resolveDropCommand,
  type DropCommand,
} from '@/services/drop-target'
import * as Messages from '@/services/foreground-messages'
import { i18n } from '@/services/i18n'
import { getLogicalTreeOrder } from '@/services/selection-actions'
import { Settings } from '@/services/settings'
import {
  DragType,
  DropPosition,
  DropType,
  TreeItem,
  TreeItemType,
} from '@/types/session-tree'
import { reactive } from 'vue'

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
  const roots = clipboardRoots(items)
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
    destination.destinationType === DropType.WINDOW &&
    destination.dropPosition === DropPosition.MID &&
    Settings.values.pasteTabsIntoWindowPosition === 'bottom' &&
    target?.type === TreeItemType.WINDOW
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

function setClipboard(
  mode: TreeClipboardMode,
  items: readonly TreeItem[],
): string | undefined {
  const rejection = getClipboardRejection(items)
  if (rejection) return rejection
  const roots = clipboardRoots(items)
  TreeClipboard.mode = mode
  TreeClipboard.uids = roots.map((item) => item.uid)
  TreeClipboard.includeDescendants = includeDescendants(roots)
  return undefined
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
