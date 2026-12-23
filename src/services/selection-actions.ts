import { SessionTree } from '@/services/foreground-tree'
import { Selection } from '@/services/selection'
import {
  Note,
  SelectedItem,
  SelectionType,
  Separator,
  Tab,
  TreeItem,
  TreeItemType,
  Window,
} from '@/types/session-tree'
import { toRaw } from 'vue'

export type ContextMenuDescendantScope = 'always' | 'collapsed' | 'never'

export function selectItem(item: TreeItem, type: SelectionType, e: MouseEvent) {
  const firstItem = Selection.selectedItems.value[0]
  const anchorItem = Selection.anchor.value ?? firstItem?.item

  const ctrlKey = e.ctrlKey || e.metaKey
  const shiftKey = e.shiftKey
  if (shiftKey && anchorItem) {
    if (selectItemRange(anchorItem, item, ctrlKey)) return
    clearSelection()
    addSelectedItems([item])
    Selection.anchor.value = item
    return
  }

  // Every non-range click re-anchors; only shift-ranges leave the anchor put.
  Selection.anchor.value = item
  Selection.rangeEnd.value = undefined

  if (item.selected && ctrlKey) {
    // If the item is already selected and ctrl/meta key is pressed, deselect & remove from selection
    item.selected = false
    Selection.removeSelectedItem(item, type)
  } else if (!item.selected && ctrlKey) {
    // If item is not selected and ctrl/meta key is pressed, select & add to selection
    item.selected = true
    Selection.selectedItems.value.push({ item, type })
  } else if (!item.selected && shiftKey && !firstItem) {
    // If no items are selected and shiftkey is pressed, then select
    item.selected = true
    Selection.selectedItems.value.push({ item, type })
  } else if (
    shiftKey &&
    firstItem &&
    item.type === TreeItemType.TAB &&
    firstItem.item.type === TreeItemType.TAB &&
    (firstItem.item as Tab).windowUid === (item as Tab).windowUid
  ) {
    // If multiple tabs selected in same window & shift, then select all tabs between firstItem and item
    Selection.selectMultipleTabsInWindow(firstItem.item as Tab, item as Tab)
  } else if (
    shiftKey &&
    firstItem &&
    item.type === TreeItemType.WINDOW &&
    firstItem.item.type === TreeItemType.WINDOW &&
    (firstItem.item as Window).uid !== (item as Window).uid
  ) {
    // If multiple windows selected & shift, then select all windows between firstItem and item
    Selection.selectMultipleWindows(firstItem.item as Window, item as Window)
  } else {
    // Clear selection and select item
    clearSelection()
    item.selected = true
    Selection.selectedItems.value.push({ item, type })
  }
}

/**
 * Selects every item from `firstItem` to `lastItem` in logical tree order, as
 * shift-click and Shift+arrow do. `firstItem` stays the anchor and `lastItem`
 * becomes the range end that the next Shift+arrow extends from.
 *
 * @returns false when either item is no longer in the tree.
 */
export function selectItemRange(
  firstItem: TreeItem,
  lastItem: TreeItem,
  additive = false,
): boolean {
  const logicalItems = getLogicalTreeOrder()
  const firstIndex = logicalItems.findIndex(
    (item) => item.uid === firstItem.uid,
  )
  const lastIndex = logicalItems.findIndex((item) => item.uid === lastItem.uid)
  if (firstIndex === -1 || lastIndex === -1) return false

  if (!additive) Selection.clearSelection()
  const [minIndex, maxIndex] = [firstIndex, lastIndex].sort((a, b) => a - b)
  addSelectedItems(logicalItems.slice(minIndex, maxIndex + 1))
  // The fill runs in tree order and clearSelection drops the anchor, so put it
  // back: extending upward must keep ranging from where the user started.
  Selection.anchor.value = firstItem
  Selection.rangeEnd.value = lastItem
  return true
}

export function getLogicalTreeOrder(): TreeItem[] {
  return SessionTree.reactiveItems.value.flatMap((item) =>
    item.type === TreeItemType.WINDOW ? [item, ...item.children] : [item],
  )
}

function findCurrentItem(uid: UID): TreeItem | undefined {
  return (
    SessionTree.tabsByUid.get(uid) ??
    SessionTree.windowsByUid.get(uid) ??
    SessionTree.notesByUid.get(uid) ??
    SessionTree.separatorsByUid.get(uid)
  )
}

/**
 * Selection is view state: background updates must not erase it. They reset
 * `selected` to false and can swap or remove item objects, so each entry is
 * re-pointed at the current item and its flag restored.
 *
 * Runs after every delta, so it looks entries up in the uid indexes (cost
 * follows the selection, not the tree) and only replaces the selection when
 * an entry was dropped or swapped.
 */
export function reconcileSelection(): void {
  const selected = toRaw(Selection.selectedItems.value)
  let changed = false
  const next: SelectedItem[] = []
  for (const entry of selected) {
    const item = findCurrentItem(entry.item.uid)
    if (!item) {
      changed = true
      continue
    }
    const rawItem = toRaw(item)
    // Write through the proxy only when the flag was reset, so the rows that
    // render it update; reads stay raw to keep the per-delta pass cheap.
    if (!rawItem.selected) item.selected = true
    if (rawItem === toRaw(entry.item)) {
      next.push(entry)
    } else {
      changed = true
      next.push({ item, type: entry.type })
    }
  }
  if (changed) Selection.selectedItems.value = next

  for (const end of [Selection.anchor, Selection.rangeEnd]) {
    const previous = end.value
    if (!previous) continue
    const current = findCurrentItem(previous.uid)
    if (!current || toRaw(current) !== toRaw(previous)) end.value = current
  }
}

let actionItemsCache: Map<string, TreeItem[]> | undefined

/**
 * Runs `build` with collectContextMenuActionItems results reused for the same
 * items and scope. A context menu builds every entry from the same selection
 * in one synchronous call, and each entry collected it again.
 *
 * @param build - Synchronous work that reads the tree but does not change it.
 */
export function withActionItemsCache<T>(build: () => T): T {
  if (actionItemsCache) return build()
  actionItemsCache = new Map()
  try {
    return build()
  } finally {
    actionItemsCache = undefined
  }
}

export function collectContextMenuActionItems(
  items: readonly TreeItem[],
  scope: ContextMenuDescendantScope,
): TreeItem[] {
  if (!actionItemsCache) return collectActionItems(items, scope)
  const key = `${scope}|${items.map((item) => item.uid).join(',')}`
  let result = actionItemsCache.get(key)
  if (!result) {
    result = collectActionItems(items, scope)
    actionItemsCache.set(key, result)
  }
  return result.slice()
}

function collectActionItems(
  items: readonly TreeItem[],
  scope: ContextMenuDescendantScope,
): TreeItem[] {
  // Raw lists and uid indexes
  const positions = createTreePositionLookup()
  const includedUids = new Set<UID>()
  const scannedDescendantUids = new Set<UID>()

  for (const selectedItem of items) {
    const item = toRaw(positions.current(selectedItem.uid) ?? selectedItem)
    includedUids.add(item.uid)
    if (item.type === TreeItemType.WINDOW) {
      toRaw(item.children).forEach((child) => includedUids.add(child.uid))
      continue
    }
    if (scope === 'never' || (scope === 'collapsed' && !item.collapsed)) {
      continue
    }
    // An earlier selected ancestor already added this item's descendants.
    if (scannedDescendantUids.has(item.uid)) continue

    const location = positions.locate(item.uid)
    if (!location) continue
    const { list, index: itemIndex } = location
    const itemIndent = item.indentLevel ?? 0
    for (let index = itemIndex + 1; index < list.length; index++) {
      const candidate = list[index]
      if ((candidate.indentLevel ?? 0) <= itemIndent) break
      includedUids.add(candidate.uid)
      scannedDescendantUids.add(candidate.uid)
      if (candidate.type === TreeItemType.WINDOW) {
        toRaw(candidate.children).forEach((child) =>
          includedUids.add(child.uid),
        )
      }
    }
  }

  return positions.inTreeOrder(includedUids)
}

interface TreePosition {
  list: TreeItem[]
  index: number
  order: [number, number]
}

/**
 * Finds items' lists and logical order from the raw tree, building each
 * list's uid index only when an item in it is looked up.
 */
function createTreePositionLookup() {
  const topLevel = toRaw(SessionTree.reactiveItems.value) as TreeItem[]
  // The raw index maps hold the same item objects as the reactive ones.
  const tabs = toRaw(SessionTree.tabsByUid)
  const windows = toRaw(SessionTree.windowsByUid)
  const notes = toRaw(SessionTree.notesByUid)
  const separators = toRaw(SessionTree.separatorsByUid)
  const current = (uid: UID): TreeItem | undefined =>
    tabs.get(uid) ?? windows.get(uid) ?? notes.get(uid) ?? separators.get(uid)
  const indexes = new Map<TreeItem[], Map<UID, number>>()
  const indexOf = (list: TreeItem[], uid: UID) => {
    let index = indexes.get(list)
    if (!index) {
      index = new Map(list.map((item, position) => [item.uid, position]))
      indexes.set(list, index)
    }
    return index.get(uid)
  }

  const locate = (uid: UID): TreePosition | undefined => {
    const item = current(uid)
    if (!item) return undefined
    const windowUid =
      item.type === TreeItemType.WINDOW ? undefined : item.windowUid
    if (windowUid) {
      const window = windows.get(windowUid)
      const windowIndex = indexOf(topLevel, windowUid)
      if (!window || windowIndex === undefined) return undefined
      const list = toRaw(window.children) as TreeItem[]
      const index = indexOf(list, uid)
      if (index === undefined) return undefined
      return { list, index, order: [windowIndex, index] }
    }
    const index = indexOf(topLevel, uid)
    if (index === undefined) return undefined
    return { list: topLevel, index, order: [index, -1] }
  }

  /** The current items for `uids` that are in the tree, in logical order. */
  const inTreeOrder = (uids: Set<UID>): TreeItem[] => {
    const located: Array<{ item: TreeItem; order: [number, number] }> = []
    for (const uid of uids) {
      const position = locate(uid)
      const item = current(uid)
      if (position && item) located.push({ item, order: position.order })
    }
    located.sort(
      (left, right) =>
        left.order[0] - right.order[0] || left.order[1] - right.order[1],
    )
    return located.map(({ item }) => item)
  }

  return { current, locate, inTreeOrder }
}

/**
 * Adds items to the selection, skipping ones already selected. Works on the
 * raw selection array and appends in one push: checking membership through the
 * reactive proxy for each item made a range fill quadratic in its size.
 */
function addSelectedItems(items: readonly (TreeItem | undefined)[]): void {
  const selectedUids = new Set(
    toRaw(Selection.selectedItems.value).map(({ item }) => item.uid),
  )
  const added: SelectedItem[] = []
  for (const item of items) {
    if (!item || selectedUids.has(item.uid)) continue
    selectedUids.add(item.uid)
    item.selected = true
    added.push({ item, type: getSelectionType(item) })
  }
  if (added.length > 0) Selection.selectedItems.value.push(...added)
}

function getSelectionType(item: TreeItem): SelectionType {
  if (item.type === TreeItemType.WINDOW) return SelectionType.WINDOW
  if (item.type === TreeItemType.TAB) return SelectionType.TAB
  if (item.type === TreeItemType.NOTE) return SelectionType.NOTE
  return SelectionType.SEPARATOR
}

export function removeSelectedItem(item: TreeItem, type: SelectionType) {
  const index = Selection.selectedItems.value.findIndex(
    (selectedItem) => selectedItem.item === item && selectedItem.type === type,
  )
  if (index !== -1) {
    Selection.selectedItems.value.splice(index, 1)
  } else {
    console.error('Failed to remove selected item')
  }
}

export function selectMultipleTabsInWindow(firstTab: Tab, lastTab: Tab) {
  Selection.clearSelection()
  // First find all tabs between the firstTab and lastTab
  const window = SessionTree.windowsByUid.get(firstTab.windowUid)
  if (!window) {
    console.error('Invalid window selection')
    return
  }

  const allTabs = window.children
  const startIndex = allTabs.indexOf(firstTab)
  const endIndex = allTabs.indexOf(lastTab)

  if (startIndex === -1 || endIndex === -1) {
    console.error('Invalid tab selection')
    return
  }

  // Push all tabs and notes in between
  const [minIndex, maxIndex] = [startIndex, endIndex].sort((a, b) => a - b)
  addSelectedItems(allTabs.slice(minIndex, maxIndex + 1))
}

export function selectMultipleWindows(firstWindow: Window, lastWindow: Window) {
  Selection.clearSelection()
  const allItems = SessionTree.reactiveItems.value
  const startIndex = allItems.findIndex((item) => item.uid === firstWindow.uid)
  const endIndex = allItems.findIndex((item) => item.uid === lastWindow.uid)

  if (startIndex === -1 || endIndex === -1) {
    console.error('Invalid window selection')
    return
  }

  // Push all windows and notes in between
  const [minIndex, maxIndex] = [startIndex, endIndex].sort((a, b) => a - b)
  addSelectedItems(allItems.slice(minIndex, maxIndex + 1))
}

export function clearSelection() {
  // Clear selected status from each item
  Selection.selectedItems.value.forEach((item) => {
    if (item && item.item && item.item.selected) {
      item.item.selected = false
    }
  })
  Selection.selectedItems.value = []
  Selection.anchor.value = undefined
  Selection.rangeEnd.value = undefined
}

export function getSelectedWindows(): Array<Window> {
  return Selection.selectedItems.value
    .filter((selectedItem) => selectedItem.type === SelectionType.WINDOW)
    .map((selectedItem) => selectedItem.item as Window)
}

export function getSelectedTabs(): Array<Tab> {
  return Selection.selectedItems.value
    .filter((selectedItem) => selectedItem.type === SelectionType.TAB)
    .map((selectedItem) => selectedItem.item as Tab)
}

export function getSelectedNotes(): Array<Note> {
  return Selection.selectedItems.value
    .filter((selectedItem) => selectedItem.type === SelectionType.NOTE)
    .map((selectedItem) => selectedItem.item as Note)
}

export function getSelectedSeparators(): Array<Separator> {
  return Selection.selectedItems.value
    .filter((selectedItem) => selectedItem.type === SelectionType.SEPARATOR)
    .map((selectedItem) => selectedItem.item as Separator)
}

export function getSelectedItems(type: SelectionType): Array<TreeItem> {
  if (type === SelectionType.WINDOW) {
    return getSelectedWindows()
  } else if (type === SelectionType.TAB) {
    return getSelectedTabs()
  } else if (type === SelectionType.NOTE) {
    return getSelectedNotes()
  } else if (type === SelectionType.SEPARATOR) {
    return getSelectedSeparators()
  }
  return []
}

/**
 * Called when right-clicking an item to open context menu.
 * Current logic: if the item is not selected, select it. If ctrl/meta key is pressed, also include other items already selected,
 * otherwise clear other selections and only select the right-clicked item.
 *
 * @param item The item to select.
 * @param type The type of the item (enum).
 * @param e
 */
export function selectItemForContextMenu(
  item: TreeItem,
  type: SelectionType,
  e: MouseEvent,
): void {
  const ctrlKey = e.ctrlKey || e.metaKey
  if (!item.selected && ctrlKey) {
    // If item is not selected and ctrl/meta key is pressed, select & add to selection
    item.selected = true
    Selection.selectedItems.value.push({ item, type })
    Selection.anchor.value = item
    Selection.rangeEnd.value = undefined
  } else if (!item.selected && !ctrlKey) {
    // If ctrl/meta is not pressed, clear all selection and select item
    clearSelection()
    item.selected = true
    Selection.selectedItems.value.push({ item, type })
    Selection.anchor.value = item
  }
}
