import { SessionTree } from '@/services/foreground-tree'
import { Settings } from '@/services/settings'
import {
  DragType,
  DropPosition,
  DropType,
  State,
  Tab,
  TreeItem,
  TreeItemType,
  Window,
} from '@/types/session-tree'
import { toRaw } from 'vue'

/*
 * Where a group of tree items may land and the move command that puts them
 * there. Drag and drop and clipboard paste share these rules, so a paste lands
 * where the equivalent drop would. Nothing here reads the DOM or drag state.
 */

/** A group of tree items placed relative to one destination row. */
export interface DropRequest {
  items: TreeItem[]
  sourceType: DragType
  destinationType: DropType
  destinationUid: UID
  dropPosition: DropPosition
  /**
   * Whether tabs and notes take their descendants along. Drag and drop decides
   * from its own setting when this is left out. Windows always take their
   * children and separators have none.
   */
  includeDescendants?: boolean
}

export interface DropValidationRequest extends DropRequest {
  /** A copy leaves the originals in place, so it may land on itself. */
  copy: boolean
  /** External drops may create a window when the tree has none. */
  allowTreeEndWithoutWindow?: boolean
}

/** Arguments for one moveTreeItems call. */
export interface DropCommand {
  itemUids: UID[]
  targetIndex: number
  parentUid?: UID
  targetWindowUid?: UID
  includeDescendants: boolean
}

export interface TabDropDestination {
  dropIndex: number
  dropParentUid?: UID
  targetWindowUid?: UID
}

let memo = new WeakMap<readonly TreeItem[], Map<string, unknown>>()
let memoRevision = -1

/** Forgets values memoized for item groups. */
export function clearDropTargetMemo(): void {
  memo = new WeakMap()
}

/**
 * Memoizes a value derived from an item group until the tree changes.
 * Firefox sends a drag event for every mouse move, and each one validates.
 */
function memoForItems<T>(
  items: readonly TreeItem[],
  key: string,
  compute: () => T,
): T {
  const revision = SessionTree.revision.value
  if (revision !== memoRevision) {
    memo = new WeakMap()
    memoRevision = revision
  }
  let values = memo.get(items)
  if (!values) {
    values = new Map()
    memo.set(items, values)
  }
  if (!values.has(key)) values.set(key, compute())
  return values.get(key) as T
}

/**
 * The kind of item group being placed: tabs take precedence over notes and
 * separators, which travel with them. Windows and tabs cannot be placed
 * together.
 *
 * @param {TreeItem[]} items - Items being placed.
 * @returns {DragType | null} The group's type, or null for windows mixed with tabs.
 */
export function getEffectiveDragType(items: TreeItem[]): DragType | null {
  return memoForItems(items, 'dragType', () => computeEffectiveDragType(items))
}

function computeEffectiveDragType(items: TreeItem[]): DragType | null {
  const hasWindow = items.some((item) => item.type === TreeItemType.WINDOW)
  const hasTab = items.some((item) => item.type === TreeItemType.TAB)

  if (hasWindow && hasTab) return null
  if (hasTab) {
    return DragType.TAB
  }
  if (hasWindow) return DragType.WINDOW
  if (items.some((item) => item.type === TreeItemType.NOTE)) {
    return DragType.NOTE
  }
  return DragType.SEPARATOR
}

/**
 * Determines whether a drop command should move dragged roots with descendants.
 *
 * @param {DragType} sourceType - Effective type of the dragged items.
 * @param {TreeItem[]} items - Dragged items in the current drag operation.
 * @returns {boolean} Whether descendants should be included in the move command.
 */
export function shouldIncludeDescendantsForDrop(
  sourceType: DragType,
  items: TreeItem[],
): boolean {
  if (sourceType === DragType.SEPARATOR) return false
  if (sourceType === DragType.WINDOW) return true
  return shouldIncludeDescendantsForDraggedItems(items)
}

function includeDescendantsForRequest(request: DropRequest): boolean {
  if (request.sourceType === DragType.SEPARATOR) return false
  if (request.sourceType === DragType.WINDOW) return true
  return (
    request.includeDescendants ??
    shouldIncludeDescendantsForDraggedItems(request.items)
  )
}

function shouldIncludeDescendantsForDraggedItems(items: TreeItem[]): boolean {
  if (Settings.values.includeChildrenOfSelectedItems === 'always') return true
  if (Settings.values.includeChildrenOfSelectedItems === 'never') return false

  return items
    .filter(
      (item) =>
        item.type === TreeItemType.TAB || item.type === TreeItemType.NOTE,
    )
    .some((item) => item.isParent && item.collapsed)
}

/**
 * Checks whether the items may be placed at the destination.
 *
 * @param {DropValidationRequest} request - Items, destination row and position.
 * @returns {boolean} Whether the placement is allowed.
 */
export function isValidDropTarget(request: DropValidationRequest): boolean {
  const {
    items,
    sourceType,
    destinationType,
    destinationUid: id,
    dropPosition,
    copy,
    allowTreeEndWithoutWindow = false,
  } = request

  if (destinationType === DropType.OTHER) return false
  if (destinationType === DropType.TAB && !SessionTree.tabsByUid.has(id)) {
    return false
  }
  if (
    destinationType === DropType.WINDOW &&
    !SessionTree.windowsByUid.has(id)
  ) {
    return false
  }
  if (destinationType === DropType.NOTE && !SessionTree.notesByUid.has(id)) {
    return false
  }
  if (
    destinationType === DropType.SEPARATOR &&
    !SessionTree.separatorsByUid.has(id)
  ) {
    return false
  }

  if (
    !Settings.values.allowDropOntoDescendantItems &&
    includedDraggedDescendantsContainDestination(items, id)
  ) {
    return false
  }

  // Cannot drop onto an item that is part of the drag, root or nested: it
  // moves with the drag, so the move would change nothing. Descendant drops
  // target descendants left out of the drag. A copy may land on itself.
  if (items.some((item) => item.uid === id) && !copy) return false

  if (
    sourceType === DragType.TAB &&
    destinationType === DropType.TREE_END &&
    !getLastLogicalWindow() &&
    !allowTreeEndWithoutWindow
  ) {
    return false
  }
  // don't allow dropping tabs onto notes that are not in a window
  if (sourceType === DragType.TAB && destinationType === DropType.NOTE) {
    if (!SessionTree.notesByUid.get(id)?.windowUid) return false
  }
  if (sourceType === DragType.TAB && destinationType === DropType.SEPARATOR) {
    if (!SessionTree.separatorsByUid.get(id)?.windowUid) return false
  }

  // don't allow dropping windows onto notes that are in a window
  if (sourceType === DragType.WINDOW && destinationType === DropType.NOTE) {
    if (SessionTree.notesByUid.get(id)?.windowUid) return false
  }

  if (sourceType === DragType.WINDOW && destinationType === DropType.TAB) {
    return false
  }

  const includeDescendants = includeDescendantsForRequest(request)
  const allowedDescendantDrop =
    Settings.values.allowDropOntoDescendantItems &&
    includedDraggedDescendantsContainDestination(items, id)

  // When descendant drops are explicitly allowed, the background move code
  // handles detaching the root before validating note parent constraints.
  if (
    sourceType === DragType.NOTE &&
    !copy &&
    !allowedDescendantDrop &&
    isSelfOrDescendantParentDrop(
      items,
      destinationType,
      id,
      dropPosition,
      includeDescendants,
    )
  ) {
    return false
  }

  if (
    sourceType === DragType.NOTE &&
    !allowedDescendantDrop &&
    includeDescendants &&
    includedDraggedNoteDescendantsContainWindow(items) &&
    isWindowBackedDropTarget(destinationType, id, dropPosition)
  ) {
    return false
  }

  if (!copy) {
    const targetWindow = getTargetWindowForDrop(
      destinationType,
      id,
      dropPosition,
    )
    if (
      targetWindow &&
      draggedItemsCrossPrivateWindowBoundary(
        items,
        targetWindow,
        includeDescendants,
      )
    ) {
      return false
    }
  }

  return !(
    sourceType === DragType.TAB &&
    violatesPinnedTabOrder(items, destinationType, id, dropPosition)
  )
}

/**
 * Builds the move command that places the items at the destination. Call
 * isValidDropTarget first: this only rejects destinations it cannot place.
 *
 * @param {DropRequest} request - Items, destination row and position.
 * @returns {DropCommand | null} The move command, or null when there is none.
 */
export function resolveDropCommand(request: DropRequest): DropCommand | null {
  const {
    items,
    sourceType,
    destinationType,
    destinationUid: id,
    dropPosition,
  } = request
  const includeDescendants = includeDescendantsForRequest(request)

  let dropIndex = 0
  let dropParentUid: UID | undefined = undefined
  let targetWindowUid: UID | undefined = undefined

  if (destinationType === DropType.TAB) {
    if (sourceType === DragType.WINDOW) return null
    const destinationTab = SessionTree.tabsByUid.get(id)
    const destinationWindow = destinationTab
      ? SessionTree.windowsByUid.get(destinationTab.windowUid)
      : undefined
    if (!destinationTab || !destinationWindow) return null
    targetWindowUid = destinationWindow.uid
    const destTabIndex = destinationWindow.children.findIndex(
      (item) => item.uid === id,
    )
    if (destTabIndex === -1) return null

    if (dropPosition === DropPosition.ABOVE) {
      dropIndex = destTabIndex
      dropParentUid = destinationTab.parentUid
    } else if (dropPosition === DropPosition.BELOW) {
      dropIndex = getSubtreeEnd(
        destinationWindow.children,
        destTabIndex,
        destinationTab.indentLevel ?? 1,
        1,
      )
      dropParentUid = destinationTab.parentUid
    } else if (dropPosition === DropPosition.MID) {
      // TODO: Add setting to control whether new child tabs are added at start or end of children
      dropIndex = destTabIndex + 1 // currently always adds as first child
      dropParentUid = destinationTab.uid
    }
  } else if (destinationType === DropType.WINDOW) {
    const destinationWindow = SessionTree.windowsByUid.get(id)
    const destinationWindowIndex = SessionTree.reactiveItems.value.findIndex(
      (item) => item.type === TreeItemType.WINDOW && item.uid === id,
    )
    if (destinationWindowIndex === -1 || !destinationWindow) return null
    targetWindowUid = destinationWindow.uid
    const placesBesideWindow =
      sourceType === DragType.WINDOW ||
      sourceType === DragType.NOTE ||
      sourceType === DragType.SEPARATOR
    // dropping beside the window (src window, note or separator)
    if (
      placesBesideWindow &&
      (dropPosition === DropPosition.ABOVE ||
        dropPosition === DropPosition.BELOW)
    ) {
      dropIndex =
        destinationWindowIndex + (dropPosition === DropPosition.BELOW ? 1 : 0)
      dropParentUid = destinationWindow.parentUid
      targetWindowUid = undefined
      if (sourceType === DragType.NOTE && !includeDescendants) {
        dropParentUid = getDropParentUidAfterMovingWithoutDescendants(
          items,
          dropParentUid,
        )
      }
    }
    // dropping into the window (src tab, note or separator)
    else if (
      dropPosition === DropPosition.MID &&
      sourceType !== DragType.WINDOW
    ) {
      // TODO: Add setting to control whether new child tabs are added at start or end of children
      dropIndex = 0 // currently always adds as first tab
    }
  } else if (destinationType === DropType.NOTE) {
    const destinationNote = SessionTree.notesByUid.get(id)
    if (!destinationNote) return null
    const destination = findItemLocation(
      SessionTree.reactiveItems.value as TreeItem[],
      destinationNote.uid,
    )
    if (!destination) return null
    targetWindowUid = destinationNote.windowUid

    if (dropPosition === DropPosition.ABOVE) {
      dropIndex = destination.index
      dropParentUid = destination.parent
    } else if (dropPosition === DropPosition.BELOW) {
      dropIndex = getSubtreeEnd(
        destination.children,
        destination.index,
        destinationNote.indentLevel ?? 0,
        0,
      )
      dropParentUid = destination.parent
    } else if (dropPosition === DropPosition.MID) {
      dropIndex = destination.index + 1
      dropParentUid = destinationNote.uid
    }
  } else if (destinationType === DropType.SEPARATOR) {
    const destinationSeparator = SessionTree.separatorsByUid.get(id)
    if (!destinationSeparator) return null
    const destination = findItemLocation(
      SessionTree.reactiveItems.value as TreeItem[],
      destinationSeparator.uid,
    )
    if (!destination) return null
    targetWindowUid = destinationSeparator.windowUid

    if (dropPosition === DropPosition.ABOVE) {
      dropIndex = destination.index
      dropParentUid = destination.parent
    } else if (dropPosition === DropPosition.BELOW) {
      dropIndex = destination.index + 1
      dropParentUid = destination.parent
    } else {
      return null
    }
  } else if (destinationType === DropType.TREE_END) {
    if (sourceType === DragType.TAB) {
      const destinationWindow = getLastLogicalWindow()
      if (!destinationWindow) return null
      dropIndex = destinationWindow.children.length
      targetWindowUid = destinationWindow.uid
    } else {
      dropIndex = SessionTree.reactiveItems.value.length
      targetWindowUid = undefined
    }
    dropParentUid = undefined
  } else {
    return null
  }

  const itemUids = items.map((item) => item.uid)

  if (sourceType === DragType.TAB) {
    if (!targetWindowUid) return null
    return {
      itemUids,
      targetIndex: dropIndex,
      parentUid: dropParentUid,
      targetWindowUid,
      includeDescendants,
    }
  }

  if (sourceType === DragType.WINDOW) {
    return {
      itemUids: items
        .filter(
          (item) =>
            item.type === TreeItemType.WINDOW ||
            item.type === TreeItemType.NOTE ||
            item.type === TreeItemType.SEPARATOR,
        )
        .map((item) => item.uid),
      targetIndex: dropIndex,
      parentUid: dropParentUid || undefined,
      targetWindowUid: undefined,
      includeDescendants: true,
    }
  }

  if (
    sourceType === DragType.NOTE &&
    targetWindowUid &&
    includeDescendants &&
    includedDraggedNoteDescendantsContainWindow(items)
  ) {
    return null
  }

  return {
    itemUids,
    targetIndex: dropIndex,
    parentUid: dropParentUid,
    targetWindowUid,
    includeDescendants,
  }
}

/**
 * Where tabs land at a destination. External drops use this, and it allows a
 * drop at the end of a tree without windows.
 */
export function getTabDropDestination(
  destinationType: DropType | null,
  id: UID | null,
  dropPosition: DropPosition,
): TabDropDestination | null {
  if (!id || destinationType === null) return null

  if (destinationType === DropType.TAB) {
    const destinationTab = SessionTree.tabsByUid.get(id)
    const destinationWindow = destinationTab
      ? SessionTree.windowsByUid.get(destinationTab.windowUid)
      : undefined
    if (!destinationTab || !destinationWindow) return null

    const destinationIndex = destinationWindow.children.findIndex(
      (item) => item.uid === destinationTab.uid,
    )
    if (destinationIndex === -1) return null

    if (dropPosition === DropPosition.ABOVE) {
      return {
        dropIndex: destinationIndex,
        dropParentUid: destinationTab.parentUid,
        targetWindowUid: destinationWindow.uid,
      }
    }
    if (dropPosition === DropPosition.MID) {
      return {
        dropIndex: destinationIndex + 1,
        dropParentUid: destinationTab.uid,
        targetWindowUid: destinationWindow.uid,
      }
    }
    if (dropPosition === DropPosition.BELOW) {
      return {
        dropIndex: getSubtreeEnd(
          destinationWindow.children,
          destinationIndex,
          destinationTab.indentLevel ?? 1,
          1,
        ),
        dropParentUid: destinationTab.parentUid,
        targetWindowUid: destinationWindow.uid,
      }
    }
    return null
  }

  if (destinationType === DropType.WINDOW) {
    const destinationWindow = SessionTree.windowsByUid.get(id)
    if (!destinationWindow || dropPosition !== DropPosition.MID) return null
    return {
      dropIndex: 0,
      targetWindowUid: destinationWindow.uid,
    }
  }

  if (destinationType === DropType.NOTE) {
    const destinationNote = SessionTree.notesByUid.get(id)
    if (!destinationNote?.windowUid) return null
    const destination = findItemLocation(
      SessionTree.reactiveItems.value as TreeItem[],
      destinationNote.uid,
    )
    if (!destination) return null

    if (dropPosition === DropPosition.ABOVE) {
      return {
        dropIndex: destination.index,
        dropParentUid: destination.parent,
        targetWindowUid: destinationNote.windowUid,
      }
    }
    if (dropPosition === DropPosition.MID) {
      return {
        dropIndex: destination.index + 1,
        dropParentUid: destinationNote.uid,
        targetWindowUid: destinationNote.windowUid,
      }
    }
    if (dropPosition === DropPosition.BELOW) {
      return {
        dropIndex: getSubtreeEnd(
          destination.children,
          destination.index,
          destinationNote.indentLevel ?? 0,
          0,
        ),
        dropParentUid: destination.parent,
        targetWindowUid: destinationNote.windowUid,
      }
    }
    return null
  }

  if (destinationType === DropType.SEPARATOR) {
    const separator = SessionTree.separatorsByUid.get(id)
    if (!separator?.windowUid) return null
    const destination = findItemLocation(
      SessionTree.reactiveItems.value as TreeItem[],
      separator.uid,
    )
    if (!destination) return null
    if (
      dropPosition !== DropPosition.ABOVE &&
      dropPosition !== DropPosition.BELOW
    ) {
      return null
    }
    return {
      dropIndex:
        destination.index + (dropPosition === DropPosition.BELOW ? 1 : 0),
      dropParentUid: destination.parent,
      targetWindowUid: separator.windowUid,
    }
  }

  if (destinationType === DropType.TREE_END) {
    const destinationWindow = getLastLogicalWindow()
    return destinationWindow
      ? {
          dropIndex: destinationWindow.children.length,
          targetWindowUid: destinationWindow.uid,
        }
      : { dropIndex: 0 }
  }

  return null
}

/** The last window in the top-level list. */
export function getLastLogicalWindow(): Window | undefined {
  const items = SessionTree.reactiveItems.value
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (item.type === TreeItemType.WINDOW) return item
  }
  return undefined
}

/**
 * Index just past the subtree of the item at `index`: the next item at the
 * same or a shallower indent, or the end of the list.
 */
function getSubtreeEnd(
  children: readonly TreeItem[],
  index: number,
  indentLevel: number,
  defaultIndent: number,
): number {
  for (let i = index + 1; i < children.length; i++) {
    if ((children[i].indentLevel ?? defaultIndent) <= indentLevel) return i
  }
  return children.length
}

function violatesPinnedTabOrder(
  items: TreeItem[],
  destinationType: DropType,
  destinationUid: UID,
  dropPosition: DropPosition,
): boolean {
  const destination = getTabDropDestination(
    destinationType,
    destinationUid,
    dropPosition,
  )
  const targetWindow = destination?.targetWindowUid
    ? SessionTree.windowsByUid.get(destination.targetWindowUid)
    : undefined
  if (!destination || !targetWindow) return false

  if (
    destinationType === DropType.WINDOW &&
    dropPosition === DropPosition.MID
  ) {
    return false
  }

  const draggedTabs = items.filter(
    (item): item is Tab => item.type === TreeItemType.TAB,
  )
  if (draggedTabs.length === 0) return false

  const draggedUids = new Set(items.map((item) => item.uid))
  const removedBeforeTarget = targetWindow.children
    .slice(0, destination.dropIndex)
    .filter((item) => draggedUids.has(item.uid)).length
  const insertionIndex = destination.dropIndex - removedBeforeTarget
  const remainingItems = targetWindow.children.filter(
    (item) => !draggedUids.has(item.uid),
  )

  if (draggedTabs.some((tab) => !tab.pinned)) {
    return remainingItems
      .slice(insertionIndex)
      .some((item) => item.type === TreeItemType.TAB && item.pinned)
  }

  return remainingItems
    .slice(0, insertionIndex)
    .some((item) => item.type === TreeItemType.TAB && !item.pinned)
}

function getTargetWindowForDrop(
  destinationType: DropType,
  destinationUid: UID,
  dropPosition: DropPosition,
): Window | undefined {
  if (destinationType === DropType.WINDOW) {
    return dropPosition === DropPosition.MID
      ? SessionTree.windowsByUid.get(destinationUid)
      : undefined
  }
  if (destinationType === DropType.TAB) {
    const tab = SessionTree.tabsByUid.get(destinationUid)
    return tab ? SessionTree.windowsByUid.get(tab.windowUid) : undefined
  }
  if (destinationType === DropType.NOTE) {
    const note = SessionTree.notesByUid.get(destinationUid)
    return note?.windowUid
      ? SessionTree.windowsByUid.get(note.windowUid)
      : undefined
  }
  if (destinationType === DropType.SEPARATOR) {
    const separator = SessionTree.separatorsByUid.get(destinationUid)
    return separator?.windowUid
      ? SessionTree.windowsByUid.get(separator.windowUid)
      : undefined
  }
  if (destinationType === DropType.TREE_END) return getLastLogicalWindow()
  return undefined
}

function draggedItemsCrossPrivateWindowBoundary(
  draggedItems: TreeItem[],
  targetWindow: Window,
  includeDescendants: boolean,
): boolean {
  // Depends only on the target's privacy, so it is computed once per kind.
  return memoForItems(
    draggedItems,
    `crossesPrivate|${Boolean(targetWindow.incognito)}|${includeDescendants}`,
    () =>
      computeDraggedItemsCrossPrivateWindowBoundary(
        draggedItems,
        targetWindow,
        includeDescendants,
      ),
  )
}

function computeDraggedItemsCrossPrivateWindowBoundary(
  draggedItems: TreeItem[],
  targetWindow: Window,
  includeDescendants: boolean,
): boolean {
  const candidates = new Map(draggedItems.map((item) => [item.uid, item]))
  if (includeDescendants) {
    for (const descendantUid of draggedDescendantUids(draggedItems)) {
      const descendant = getTreeItem(descendantUid)
      if (descendant) candidates.set(descendant.uid, descendant)
    }
  }

  return [...candidates.values()].some((item) => {
    if (
      item.type !== TreeItemType.TAB ||
      (item.state !== State.OPEN && item.state !== State.DISCARDED)
    ) {
      return false
    }

    const sourceWindow = SessionTree.windowsByUid.get(item.windowUid)
    return (
      sourceWindow !== undefined &&
      sourceWindow.incognito !== targetWindow.incognito
    )
  })
}

function isWindowBackedDropTarget(
  destinationType: DropType,
  destinationId: UID,
  dropPosition: DropPosition,
): boolean {
  if (destinationType === DropType.WINDOW) {
    return dropPosition === DropPosition.MID
  }
  if (destinationType === DropType.TAB) return true
  if (destinationType === DropType.NOTE) {
    return Boolean(SessionTree.notesByUid.get(destinationId)?.windowUid)
  }
  if (destinationType === DropType.SEPARATOR) {
    return Boolean(SessionTree.separatorsByUid.get(destinationId)?.windowUid)
  }
  return false
}

function isSelfOrDescendantParentDrop(
  draggedItems: TreeItem[],
  destinationType: DropType,
  destinationId: UID,
  dropPosition: DropPosition,
  includeDescendants: boolean,
): boolean {
  const dropParentUid = getDropParentUidForValidation(
    destinationType,
    destinationId,
    dropPosition,
  )
  const effectiveDropParentUid = includeDescendants
    ? dropParentUid
    : getDropParentUidAfterMovingWithoutDescendants(draggedItems, dropParentUid)
  if (!effectiveDropParentUid) return false

  return (
    draggedNotes(draggedItems).some(
      (item) => effectiveDropParentUid === item.uid,
    ) || draggedNoteDescendantUids(draggedItems).has(effectiveDropParentUid)
  )
}

function getDropParentUidAfterMovingWithoutDescendants(
  draggedItems: TreeItem[],
  dropParentUid: UID | undefined,
): UID | undefined {
  if (!dropParentUid) return undefined
  const draggedParent = draggedItems.find((item) => item.uid === dropParentUid)
  return draggedParent ? draggedParent.parentUid : dropParentUid
}

function getDropParentUidForValidation(
  destinationType: DropType,
  destinationId: UID,
  dropPosition: DropPosition,
): UID | undefined {
  if (destinationType === DropType.WINDOW) {
    return dropPosition === DropPosition.MID
      ? undefined
      : SessionTree.windowsByUid.get(destinationId)?.parentUid
  }
  if (destinationType === DropType.TAB) {
    const tab = SessionTree.tabsByUid.get(destinationId)
    return dropPosition === DropPosition.MID ? tab?.uid : tab?.parentUid
  }
  if (destinationType === DropType.NOTE) {
    const note = SessionTree.notesByUid.get(destinationId)
    return dropPosition === DropPosition.MID ? note?.uid : note?.parentUid
  }
  if (destinationType === DropType.SEPARATOR) {
    const separator = SessionTree.separatorsByUid.get(destinationId)
    return dropPosition === DropPosition.MID ? undefined : separator?.parentUid
  }
  return undefined
}

function includedDraggedNoteDescendantsContainWindow(
  items: TreeItem[],
): boolean {
  return memoForItems(items, 'noteDescendantsContainWindow', () => {
    if (draggedNotes(items).length === 0) return false
    for (const uid of draggedNoteDescendantUids(items)) {
      if (SessionTree.windowsByUid.has(uid)) return true
    }
    return false
  })
}

/**
 * Checks whether any dragged item has the destination inside its descendant subtree.
 *
 * @param {TreeItem[]} items - Dragged items to inspect.
 * @param {UID} destinationId - UID of the current drop destination.
 * @returns {boolean} Whether the destination is a dragged descendant.
 */
function includedDraggedDescendantsContainDestination(
  items: TreeItem[],
  destinationId: UID,
): boolean {
  return draggedDescendantUids(items).has(destinationId)
}

/** Descendants of the dragged items, including nested windows' children. */
function draggedDescendantUids(items: TreeItem[]): Set<UID> {
  return memoForItems(items, 'descendants', () =>
    collectDescendantUids(items, true),
  )
}

function draggedNotes(items: TreeItem[]): TreeItem[] {
  return memoForItems(items, 'notes', () =>
    items.filter((item) => item.type === TreeItemType.NOTE),
  )
}

/** Descendants of the dragged notes, not counting nested windows' children. */
function draggedNoteDescendantUids(items: TreeItem[]): Set<UID> {
  return memoForItems(items, 'noteDescendants', () =>
    collectDescendantUids(draggedNotes(items), false),
  )
}

/**
 * Collects the descendant UIDs of every root in one pass over the foreground
 * tree. These checks run on every dragover event.
 *
 * A descendant is any later item in the same flat list with a deeper indent
 * than its root. A window root also owns all of its children, and with
 * includeNestedWindowChildren a window nested under a root brings its children.
 *
 * @param {readonly TreeItem[]} roots - Items whose descendants are collected.
 * @param {boolean} includeNestedWindowChildren - Whether nested windows contribute their children.
 * @returns {Set<UID>} Descendant UIDs of all roots, excluding the roots themselves unless nested under another root.
 */
export function collectDescendantUids(
  roots: readonly TreeItem[],
  includeNestedWindowChildren: boolean,
): Set<UID> {
  const descendantUids = new Set<UID>()
  if (roots.length === 0) return descendantUids
  const rootUids = new Set(roots.map((item) => item.uid))
  // Raw arrays: iterating the reactive proxies costs far more than the scan.
  const topLevelItems = toRaw(SessionTree.reactiveItems.value) as TreeItem[]

  const addWindowChildren = (window: TreeItem) => {
    if (window.type !== TreeItemType.WINDOW) return
    for (const child of toRaw(window.children)) descendantUids.add(child.uid)
  }
  const scanList = (list: readonly TreeItem[]) => {
    let rootIndent: number | undefined
    for (const item of list) {
      const indent = item.indentLevel ?? 0
      if (rootIndent !== undefined && indent <= rootIndent) {
        rootIndent = undefined
      }
      if (rootIndent !== undefined) {
        descendantUids.add(item.uid)
        if (includeNestedWindowChildren) addWindowChildren(item)
      } else if (rootUids.has(item.uid)) {
        rootIndent = indent
      }
    }
  }

  scanList(topLevelItems)
  for (const item of topLevelItems) {
    if (item.type !== TreeItemType.WINDOW) continue
    if (rootUids.has(item.uid)) addWindowChildren(item)
    scanList(toRaw(item.children) as TreeItem[])
  }
  return descendantUids
}

/** Finds a tree item in the foreground maps. */
export function getTreeItem(uid: UID): TreeItem | undefined {
  return (
    SessionTree.windowsByUid.get(uid) ??
    SessionTree.tabsByUid.get(uid) ??
    SessionTree.notesByUid.get(uid) ??
    SessionTree.separatorsByUid.get(uid)
  )
}

interface ItemLocation {
  item: TreeItem
  children: TreeItem[]
  index: number
  parent?: UID
}

function findItemLocation(
  children: TreeItem[],
  uid: UID,
): ItemLocation | undefined {
  const index = children.findIndex((item) => item.uid === uid)
  if (index !== -1) {
    return {
      item: children[index],
      children,
      index,
      parent: children[index].parentUid,
    }
  }

  for (const item of children) {
    const nestedChildren =
      item.type === TreeItemType.WINDOW ? (item.children as TreeItem[]) : []
    const location = findItemLocation(nestedChildren, uid)
    if (location) return location
  }
  return undefined
}
