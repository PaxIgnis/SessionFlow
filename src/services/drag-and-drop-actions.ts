// Evaluate shared constants before the circular DragAndDrop service import.
export {
  buildDragImagePreview,
  DRAG_IMAGE_MAX_CANVAS_WIDTH,
  getDragImageTextWidth,
  getDropPosition,
  type DragImagePreview,
} from './drag-and-drop-presentation'
import { DragAndDrop } from '@/services/drag-and-drop'
import {
  hasSupportedExternalDropType,
  parseExternalDrop,
  SESSION_FLOW_DROP_TYPE,
} from '@/services/external-drop'
import * as Messages from '@/services/foreground-messages'
import { SessionTree } from '@/services/foreground-tree'
import { i18n } from '@/services/i18n'
import { Selection } from '@/services/selection'
import { Settings } from '@/services/settings'
import {
  DragInfo,
  DragType,
  DropPosition,
  DropType,
  SelectionType,
  State,
  Tab,
  TreeItem,
  TreeItemType,
  Window,
} from '@/types/session-tree'
import { Settings as SettingsType } from '@/types/settings'
import { toRaw } from 'vue'
import { getDropPosition } from './drag-and-drop-presentation'

/*
 * Firefox sends drag events for every mouse move. Results
 * are cached for the drag, and markers are only written when they change.
 */
type DropTargetResult = Pick<
  typeof DragAndDrop.dragState,
  'destinationId' | 'destinationType' | 'dropPosition' | 'isValidDropTarget'
>
let dropTargetCache = new Map<string, DropTargetResult>()
let dropTargetCacheRevision = -1
let dropTargetCacheDragInfo: DragInfo | null = null
let dragMemo = new WeakMap<readonly TreeItem[], Map<string, unknown>>()
let dragMemoRevision = -1
const appliedIndicators = new WeakMap<HTMLElement, string>()

function clearDragCaches(): void {
  dropTargetCache = new Map()
  dragMemo = new WeakMap()
}

/** Memoizes a value derived from the dragged items until the tree changes. */
function memoForItems<T>(
  items: readonly TreeItem[],
  key: string,
  compute: () => T,
): T {
  const revision = SessionTree.revision.value
  if (revision !== dragMemoRevision) {
    dragMemo = new WeakMap()
    dragMemoRevision = revision
  }
  let values = dragMemo.get(items)
  if (!values) {
    values = new Map()
    dragMemo.set(items, values)
  }
  if (!values.has(key)) values.set(key, compute())
  return values.get(key) as T
}

export function collectDraggedItemsWithIncludedChildren(
  items: TreeItem[],
  originType: SelectionType,
  includeChildrenOfSelectedItems: SettingsType['includeChildrenOfSelectedItems'],
  windowsByUid: Map<UID, Window>,
): TreeItem[] {
  if (
    originType !== SelectionType.TAB ||
    includeChildrenOfSelectedItems === 'never'
  ) {
    return items
  }

  // Sets and per-window indexes instead of searching the selection and the
  // window once per item
  const additionalItems: TreeItem[] = []
  const knownUids = new Set(items.map((item) => item.uid))
  const scannedUids = new Set<UID>()
  const windowIndexes = new Map<UID, Map<UID, number>>()
  for (const item of items) {
    if (item.type !== TreeItemType.TAB) continue
    const shouldInclude =
      item.isParent &&
      (includeChildrenOfSelectedItems === 'always' ||
        (item.collapsed && includeChildrenOfSelectedItems === 'collapsed'))
    if (!shouldInclude) continue
    // A dragged ancestor's scan already covered this item's descendants.
    if (scannedUids.has(item.uid)) continue

    const window = windowsByUid.get(item.windowUid)
    if (!window) continue
    const children = toRaw(window.children) as TreeItem[]
    let windowIndex = windowIndexes.get(window.uid)
    if (!windowIndex) {
      windowIndex = new Map(children.map((child, index) => [child.uid, index]))
      windowIndexes.set(window.uid, windowIndex)
    }

    const parentIndex = windowIndex.get(item.uid)
    if (parentIndex === undefined) continue

    const parentIndent = item.indentLevel ?? 1
    for (let i = parentIndex + 1; i < children.length; i++) {
      const rawChild = children[i]
      const indent = rawChild.indentLevel ?? 0
      if (indent <= parentIndent) break
      scannedUids.add(rawChild.uid)
      if (!knownUids.has(rawChild.uid)) {
        knownUids.add(rawChild.uid)
        additionalItems.push(window.children[i])
      }
    }
  }

  return items.concat(additionalItems)
}

export function collectSelectedDragItems(
  draggedItem: TreeItem,
  selectedItems: TreeItem[],
  includeSelectedItems: boolean,
): TreeItem[] {
  if (!includeSelectedItems) return [draggedItem]

  const roots = selectedItems.some((item) => item.uid === draggedItem.uid)
    ? selectedItems
    : [...selectedItems, draggedItem]
  const seen = new Set<UID>()
  const unique = roots.filter((item) => {
    if (seen.has(item.uid)) return false
    seen.add(item.uid)
    return true
  })

  // A window carries all of its children when moved. A shift-click range
  // selects a window together with its children, and keeping them would make
  // the drag a window+tab mix, which is rejected.
  const windowUids = new Set(
    unique
      .filter((item) => item.type === TreeItemType.WINDOW)
      .map((item) => item.uid),
  )
  if (windowUids.size === 0) return unique
  return unique.filter(
    (item) =>
      item.type === TreeItemType.WINDOW ||
      !item.windowUid ||
      !windowUids.has(item.windowUid),
  )
}

export function populateInternalDragData(
  dataTransfer: DataTransfer | null,
  dragInfo: DragInfo,
): void {
  if (!dataTransfer) return

  const mozUrls: string[] = []
  const uriList: string[] = []
  const html: string[] = []
  const plain: string[] = []

  if (dragInfo.dragType === DragType.TAB) {
    for (const item of dragInfo.items) {
      if (item.type !== TreeItemType.TAB) continue
      const url = normalizeInternalDragUrl(item.url)
      if (!url) continue
      mozUrls.push(url, item.title)
      uriList.push(url)
      html.push(`<a href="${escapeHtml(url)}">${escapeHtml(item.title)}</a>`)
      plain.push(url)
    }
  } else if (dragInfo.dragType === DragType.WINDOW) {
    for (const item of dragInfo.items) {
      if (item.type !== TreeItemType.WINDOW) continue
      const title = item.title || i18n.t('windowId', [item.id])
      html.push(`<span>${escapeHtml(title)}</span>`)
      plain.push(title)
    }
  } else if (dragInfo.dragType === DragType.NOTE) {
    for (const item of dragInfo.items) {
      plain.push(item.type === TreeItemType.NOTE ? item.text : item.uid)
    }
  } else {
    plain.push(i18n.t('separator'))
  }

  safeSetDragData(
    dataTransfer,
    SESSION_FLOW_DROP_TYPE,
    JSON.stringify(dragInfo),
  )
  safeSetDragData(dataTransfer, 'text/x-moz-url', mozUrls.join('\r\n'))
  if (dragInfo.dragType === DragType.TAB) {
    safeSetDragData(dataTransfer, 'text/uri-list', uriList.join('\r\n'))
  }
  safeSetDragData(dataTransfer, 'text/html', html.join('\r\n'))
  safeSetDragData(dataTransfer, 'text/plain', plain.join('\r\n'))
}

function normalizeInternalDragUrl(value: string): string | undefined {
  if (
    [...value].some((character) => {
      const code = character.charCodeAt(0)
      return code <= 31 || code === 127
    })
  ) {
    return undefined
  }

  try {
    const url = new URL(value)
    return [
      'http:',
      'https:',
      'about:',
      'chrome:',
      'file:',
      'moz-extension:',
    ].includes(url.protocol)
      ? url.href
      : undefined
  } catch {
    return undefined
  }
}

function safeSetDragData(
  dataTransfer: DataTransfer,
  type: string,
  value: string,
): void {
  try {
    dataTransfer.setData(type, value)
  } catch {
    // Firefox may reject a native format while accepting the remaining ones.
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => {
    if (character === '&') return '&amp;'
    if (character === '<') return '&lt;'
    if (character === '>') return '&gt;'
    if (character === '"') return '&quot;'
    return '&#39;'
  })
}

export function start(dragInfo: DragInfo): void {
  reset()
  clearDragCaches()
  if (!Settings.values.enableDragAndDrop) return
  console.debug('drag-and-drop-actions.start: Drag started:', dragInfo)
  DragAndDrop.dragState.dragEventStarted = true
  DragAndDrop.dragState.sourceType = getEffectiveDragType(dragInfo.items)
  DragAndDrop.dragInfo = dragInfo
}

export function onDragEnd(e: DragEvent): void {
  console.debug('drag-and-drop-actions.onDragEnd: Drag ended:', e)
  reset()
}

export function onDragEnter(e: DragEvent): void {
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
  if (!Settings.values.enableDragAndDrop) {
    reset()
    return
  }
  if (!DragAndDrop.dragState.dragEventStarted) {
    if (!Settings.values.enableDropFromExternalSources) return
    if (!hasSupportedExternalDropType(e.dataTransfer)) return
    updateDropTarget(e, DragType.TAB, true)
    if (!DragAndDrop.dragState.isValidDropTarget) return
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    return
  }

  const el = (e.target as HTMLElement)?.closest(
    '.drag-and-drop-target',
  ) as HTMLElement | null
  if (!el) return
  if (!el.getAttribute) return
  const type = el.getAttribute('drag-and-drop-type')
  const id = el.getAttribute('drag-and-drop-id')

  updateDropTarget(e)
  if (!DragAndDrop.dragState.isValidDropTarget) return

  if (!type || !id) {
    return
  }

  if (e.dataTransfer) e.dataTransfer.dropEffect = getInternalDropEffect(e)

  if (type === 'tab') {
    const tab = SessionTree.tabsByUid.get(id)
    if (!tab) return
    DragAndDrop.dragState.destinationId = id
  } else if (type === 'window') {
    const window = SessionTree.windowsByUid.get(id)
    if (!window) return
    DragAndDrop.dragState.destinationId = id
  } else if (type === 'note') {
    const note = SessionTree.notesByUid.get(id)
    if (!note) return
    DragAndDrop.dragState.destinationId = id
  } else if (type === 'separator') {
    const separator = SessionTree.separatorsByUid.get(id)
    if (!separator) return
    DragAndDrop.dragState.destinationId = id
  }
}

export function onDragLeave(e: DragEvent): void {
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
  const currentTarget = getClosestDragTarget(e.target)
  const relatedTarget = getClosestDragTarget(e.relatedTarget)
  if (currentTarget && currentTarget === relatedTarget) return
  clearDragIndicators(DragAndDrop.dragState.prevEl)
  DragAndDrop.dragState.prevEl = null
  DragAndDrop.dragState.destinationId = null
  DragAndDrop.dragState.isValidDropTarget = false
}

export function onDragMove(e: DragEvent): void {
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
  if (!Settings.values.enableDragAndDrop) {
    reset()
    return
  }
  if (!DragAndDrop.dragState.dragEventStarted) {
    if (!Settings.values.enableDropFromExternalSources) return
    if (!hasSupportedExternalDropType(e.dataTransfer)) return
    updateDropTarget(e, DragType.TAB, true)
    showDropIndicator(e, 'copy', DragType.TAB)
    return
  }
  updateDropTarget(e)
  showDropIndicator(e, getInternalDropEffect(e))
}

export function onDrop(e: DragEvent): void {
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
  if (!Settings.values.enableDragAndDrop) {
    reset()
    return
  }
  if (!DragAndDrop.dragState.dragEventStarted) {
    handleExternalDrop(e)
    return
  }
  updateDropTarget(e)

  if (
    !DragAndDrop.dragState.isValidDropTarget ||
    !DragAndDrop.dragState.dragEventStarted ||
    !DragAndDrop.dragState.destinationId ||
    DragAndDrop.dragState.destinationType === DropType.OTHER
  ) {
    clearDragIndicators(DragAndDrop.dragState.prevEl)
    reset()
    return
  }

  // calculate drop index
  let dropIndex = 0
  let dropParentUid: UID | undefined = undefined
  let targetWindowUid: UID | undefined = undefined
  const id = DragAndDrop.dragState.destinationId
  const draggedItems = DragAndDrop.dragInfo!.items
  if (draggedItems.some((item) => !getTreeItem(item.uid))) {
    clearDragIndicators(DragAndDrop.dragState.prevEl)
    reset()
    return
  }
  const effectiveSourceType = getEffectiveDragType(draggedItems)
  if (effectiveSourceType === null) {
    clearDragIndicators(DragAndDrop.dragState.prevEl)
    reset()
    return
  }
  const copy = isInternalCopyDrag(e)
  const draggedItemsForMove = draggedItems
  const includeDescendantsForDraggedItems = shouldIncludeDescendantsForDrop(
    effectiveSourceType,
    draggedItems,
  )

  // if src and drop target is type tab
  if (
    DragAndDrop.dragState.destinationType === DropType.TAB &&
    (effectiveSourceType === DragType.TAB ||
      effectiveSourceType === DragType.NOTE ||
      effectiveSourceType === DragType.SEPARATOR)
  ) {
    const destinationTab = SessionTree.tabsByUid.get(id as UID)
    const destinationWindow = destinationTab
      ? SessionTree.windowsByUid.get(destinationTab.windowUid)
      : undefined
    targetWindowUid = destinationWindow?.uid
    if (!destinationWindow) return
    const destTab = destinationWindow.children.find((tab) => tab.uid === id)
    const destTabIndex = destinationWindow.children.findIndex(
      (tab) => tab.uid === id,
    )
    if (destTabIndex === -1 || !destTab) return

    // dropping as sibling above
    if (DragAndDrop.dragState.dropPosition === DropPosition.ABOVE) {
      dropIndex = destTabIndex
      dropParentUid = destTab.parentUid
    }
    // dropping as sibling below
    else if (DragAndDrop.dragState.dropPosition === DropPosition.BELOW) {
      // Scan forward to find the next tab with same or lower indent level
      const targetIndent = destTab.indentLevel ?? 1
      for (
        let i = destTabIndex + 1;
        i < destinationWindow.children.length;
        i++
      ) {
        const candidate = destinationWindow.children[i]
        if ((candidate.indentLevel ?? 1) <= targetIndent) {
          dropIndex = i
          break
        }
      }
      if (dropIndex === 0) dropIndex = destinationWindow.children.length
      dropParentUid = destTab.parentUid
    }
    // dropping as child
    else if (DragAndDrop.dragState.dropPosition === DropPosition.MID) {
      // TODO: Add setting to control whether new child tabs are added at start or end of children
      dropIndex = destTabIndex + 1 // currently always adds as first child
      dropParentUid = destTab.uid
    }
  }
  // if drop target is a window
  else if (DragAndDrop.dragState.destinationType === DropType.WINDOW) {
    const destinationWindow = SessionTree.windowsByUid.get(id as UID)
    targetWindowUid = destinationWindow?.uid
    const destinationWindowIndex = SessionTree.reactiveItems.value.findIndex(
      (item) => item.type === TreeItemType.WINDOW && item.uid === id,
    )
    if (destinationWindowIndex === -1 || !destinationWindow) return
    // dropping as window above (src window only)
    if (
      DragAndDrop.dragState.dropPosition === DropPosition.ABOVE &&
      (effectiveSourceType === DragType.WINDOW ||
        effectiveSourceType === DragType.NOTE ||
        effectiveSourceType === DragType.SEPARATOR)
    ) {
      dropIndex = destinationWindowIndex
      dropParentUid = destinationWindow.parentUid
      targetWindowUid = undefined
      if (
        effectiveSourceType === DragType.NOTE &&
        !includeDescendantsForDraggedItems
      ) {
        dropParentUid = getDropParentUidAfterMovingWithoutDescendants(
          draggedItems,
          dropParentUid,
        )
      }
    }
    // dropping as window below (src window only)
    else if (
      DragAndDrop.dragState.dropPosition === DropPosition.BELOW &&
      (effectiveSourceType === DragType.WINDOW ||
        effectiveSourceType === DragType.NOTE ||
        effectiveSourceType === DragType.SEPARATOR)
    ) {
      dropIndex = destinationWindowIndex + 1
      dropParentUid = destinationWindow.parentUid
      targetWindowUid = undefined
      if (
        effectiveSourceType === DragType.NOTE &&
        !includeDescendantsForDraggedItems
      ) {
        dropParentUid = getDropParentUidAfterMovingWithoutDescendants(
          draggedItems,
          dropParentUid,
        )
      }
    }
    // dropping as tab in window (mid) (src tab only)
    else if (
      DragAndDrop.dragState.dropPosition === DropPosition.MID &&
      (effectiveSourceType === DragType.TAB ||
        effectiveSourceType === DragType.NOTE ||
        effectiveSourceType === DragType.SEPARATOR)
    ) {
      // TODO: Add setting to control whether new child tabs are added at start or end of children
      dropIndex = 0 // currently always adds as first tab
    }
  }
  // if drop target is a note
  else if (DragAndDrop.dragState.destinationType === DropType.NOTE) {
    const destinationNote = SessionTree.notesByUid.get(id as UID)
    if (!destinationNote) return
    const destination = findItemLocation(
      SessionTree.reactiveItems.value as TreeItem[],
      destinationNote.uid,
    )
    if (!destination) return
    targetWindowUid = destinationNote.windowUid

    if (DragAndDrop.dragState.dropPosition === DropPosition.ABOVE) {
      dropIndex = destination.index
      dropParentUid = destination.parent
    } else if (DragAndDrop.dragState.dropPosition === DropPosition.BELOW) {
      const targetIndent = destinationNote.indentLevel ?? 0
      dropIndex = destination.children.length
      for (
        let i = destination.index + 1;
        i < destination.children.length;
        i++
      ) {
        const candidate = destination.children[i]
        if ((candidate.indentLevel ?? 0) <= targetIndent) {
          dropIndex = i
          break
        }
      }
      dropParentUid = destination.parent
    } else if (DragAndDrop.dragState.dropPosition === DropPosition.MID) {
      dropIndex = destination.index + 1
      dropParentUid = destinationNote.uid
    }
  }
  // if drop target is a separator
  else if (DragAndDrop.dragState.destinationType === DropType.SEPARATOR) {
    const destinationSeparator = SessionTree.separatorsByUid.get(id as UID)
    if (!destinationSeparator) return
    const destination = findItemLocation(
      SessionTree.reactiveItems.value as TreeItem[],
      destinationSeparator.uid,
    )
    if (!destination) return
    targetWindowUid = destinationSeparator.windowUid

    if (DragAndDrop.dragState.dropPosition === DropPosition.ABOVE) {
      dropIndex = destination.index
      dropParentUid = destination.parent
    } else if (DragAndDrop.dragState.dropPosition === DropPosition.BELOW) {
      dropIndex = destination.index + 1
      dropParentUid = destination.parent
    } else {
      clearDragIndicators(DragAndDrop.dragState.prevEl)
      reset()
      return
    }
  }
  // if drop target is the open space below the last visible tree item
  else if (DragAndDrop.dragState.destinationType === DropType.TREE_END) {
    if (effectiveSourceType === DragType.TAB) {
      const destinationWindow = getLastLogicalWindow()
      if (!destinationWindow) return
      dropIndex = destinationWindow.children.length
      targetWindowUid = destinationWindow.uid
    } else {
      dropIndex = SessionTree.reactiveItems.value.length
      targetWindowUid = undefined
    }
    dropParentUid = undefined
  }

  // if src is tab and dest is tab or window
  if (
    effectiveSourceType === DragType.TAB &&
    (DragAndDrop.dragState.destinationType === DropType.TAB ||
      DragAndDrop.dragState.destinationType === DropType.WINDOW ||
      DragAndDrop.dragState.destinationType === DropType.NOTE ||
      DragAndDrop.dragState.destinationType === DropType.SEPARATOR ||
      DragAndDrop.dragState.destinationType === DropType.TREE_END)
  ) {
    if (targetWindowUid) {
      Messages.moveTreeItems(
        draggedItemsForMove.map((item) => item.uid),
        dropIndex,
        dropParentUid,
        targetWindowUid,
        copy,
        includeDescendantsForDraggedItems,
      )
    }
  }
  // if src is window and dest is window or note
  else if (
    effectiveSourceType === DragType.WINDOW &&
    (DragAndDrop.dragState.destinationType === DropType.WINDOW ||
      DragAndDrop.dragState.destinationType === DropType.NOTE ||
      DragAndDrop.dragState.destinationType === DropType.SEPARATOR ||
      DragAndDrop.dragState.destinationType === DropType.TREE_END)
  ) {
    Messages.moveTreeItems(
      draggedItemsForMove
        .filter(
          (item) =>
            item.type === TreeItemType.WINDOW ||
            item.type === TreeItemType.NOTE ||
            item.type === TreeItemType.SEPARATOR,
        )
        .map((item) => item.uid),
      dropIndex,
      dropParentUid || undefined,
      undefined,
      copy,
    )
  }
  // if src is note and dest is anything
  else if (effectiveSourceType === DragType.NOTE) {
    if (
      targetWindowUid &&
      includeDescendantsForDraggedItems &&
      includedDraggedNoteDescendantsContainWindow(draggedItems)
    ) {
      clearDragIndicators(DragAndDrop.dragState.prevEl)
      reset()
      return
    }

    Messages.moveTreeItems(
      draggedItemsForMove.map((item) => item.uid),
      dropIndex,
      dropParentUid,
      targetWindowUid,
      copy,
      includeDescendantsForDraggedItems,
    )
  }
  // if src is separator and dest is anything
  else if (effectiveSourceType === DragType.SEPARATOR) {
    Messages.moveTreeItems(
      draggedItemsForMove.map((item) => item.uid),
      dropIndex,
      dropParentUid,
      targetWindowUid,
      copy,
      false,
    )
  }
  clearDragIndicators(DragAndDrop.dragState.prevEl)
  reset()
}

function handleExternalDrop(e: DragEvent): void {
  if (
    !Settings.values.enableDropFromExternalSources ||
    !hasSupportedExternalDropType(e.dataTransfer)
  ) {
    reset()
    return
  }

  const payload = parseExternalDrop(e.dataTransfer)
  const tabsByBrowserId = new Map(
    [...SessionTree.tabsByUid.values()]
      .filter((tab) => tab.id >= 0)
      .map((tab) => [tab.id, tab] as const),
  )
  const draggedTabs = payload.firefoxTabIds
    .map((tabId) => tabsByBrowserId.get(tabId))
    .filter((tab) => tab !== undefined)
  const isReliableNativeTabMove =
    payload.firefoxTabIds.length > 0 &&
    draggedTabs.length === payload.firefoxTabIds.length

  if (isReliableNativeTabMove) {
    DragAndDrop.dragInfo = {
      dragType: DragType.TAB,
      items: draggedTabs,
    }
    DragAndDrop.dragState.sourceType = DragType.TAB
  }

  updateDropTarget(e, DragType.TAB, true)
  const destination = getTabDropDestination()
  if (!DragAndDrop.dragState.isValidDropTarget || !destination) {
    reset()
    return
  }

  if (isReliableNativeTabMove && destination.targetWindowUid) {
    Messages.moveFirefoxNativeTabs(
      payload.firefoxTabIds,
      destination.dropIndex,
      destination.dropParentUid,
      destination.targetWindowUid,
    )
  } else if (payload.items.length > 0) {
    Messages.importExternalUrls(
      payload.items,
      destination.dropIndex,
      destination.dropParentUid,
      destination.targetWindowUid,
    )
  }

  reset()
}

function getTabDropDestination(): {
  dropIndex: number
  dropParentUid?: UID
  targetWindowUid?: UID
} | null {
  const id = DragAndDrop.dragState.destinationId
  const destinationType = DragAndDrop.dragState.destinationType
  const dropPosition = DragAndDrop.dragState.dropPosition
  if (!id || destinationType === null) return null

  if (destinationType === DropType.TAB) {
    const destinationTab = SessionTree.tabsByUid.get(id as UID)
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
      const targetIndent = destinationTab.indentLevel ?? 1
      let dropIndex = destinationWindow.children.length
      for (
        let index = destinationIndex + 1;
        index < destinationWindow.children.length;
        index++
      ) {
        if (
          (destinationWindow.children[index].indentLevel ?? 1) <= targetIndent
        ) {
          dropIndex = index
          break
        }
      }
      return {
        dropIndex,
        dropParentUid: destinationTab.parentUid,
        targetWindowUid: destinationWindow.uid,
      }
    }
    return null
  }

  if (destinationType === DropType.WINDOW) {
    const destinationWindow = SessionTree.windowsByUid.get(id as UID)
    if (!destinationWindow || dropPosition !== DropPosition.MID) return null
    return {
      dropIndex: 0,
      targetWindowUid: destinationWindow.uid,
    }
  }

  if (destinationType === DropType.NOTE) {
    const destinationNote = SessionTree.notesByUid.get(id as UID)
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
      const targetIndent = destinationNote.indentLevel ?? 0
      let dropIndex = destination.children.length
      for (
        let index = destination.index + 1;
        index < destination.children.length;
        index++
      ) {
        if ((destination.children[index].indentLevel ?? 0) <= targetIndent) {
          dropIndex = index
          break
        }
      }
      return {
        dropIndex,
        dropParentUid: destination.parent,
        targetWindowUid: destinationNote.windowUid,
      }
    }
    return null
  }

  if (destinationType === DropType.SEPARATOR) {
    const separator = SessionTree.separatorsByUid.get(id as UID)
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

function violatesPinnedTabOrder(draggedItems: TreeItem[]): boolean {
  const destination = getTabDropDestination()
  const targetWindow = destination?.targetWindowUid
    ? SessionTree.windowsByUid.get(destination.targetWindowUid)
    : undefined
  if (!destination || !targetWindow) return false

  if (
    DragAndDrop.dragState.destinationType === DropType.WINDOW &&
    DragAndDrop.dragState.dropPosition === DropPosition.MID
  ) {
    return false
  }

  const draggedTabs = draggedItems.filter(
    (item): item is Tab => item.type === TreeItemType.TAB,
  )
  if (draggedTabs.length === 0) return false

  const draggedUids = new Set(draggedItems.map((item) => item.uid))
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

function showDropIndicator(
  e: DragEvent,
  dropEffect: DataTransfer['dropEffect'],
  sourceType?: DragType,
): void {
  const element = (e.target as HTMLElement)?.closest(
    '.drag-and-drop-target',
  ) as HTMLElement | null
  if (!element?.getAttribute) return

  const indicator = getDropIndicator(element, sourceType)
  if (
    DragAndDrop.dragState.prevEl &&
    DragAndDrop.dragState.prevEl !== indicator.element
  ) {
    clearDragIndicators(DragAndDrop.dragState.prevEl)
  }

  if (DragAndDrop.dragState.isValidDropTarget && e.dataTransfer) {
    e.dataTransfer.dropEffect = dropEffect
  }
  // Leave the row alone when it already shows this marker.
  const signature = DragAndDrop.dragState.isValidDropTarget
    ? [
        DragAndDrop.dragState.destinationType,
        DragAndDrop.dragState.dropPosition,
        indicator.indentLevel,
      ].join('|')
    : 'none'
  if (
    DragAndDrop.dragState.prevEl === indicator.element &&
    appliedIndicators.get(indicator.element) === signature
  ) {
    return
  }
  appliedIndicators.set(indicator.element, signature)

  if (DragAndDrop.dragState.isValidDropTarget) {
    if (DragAndDrop.dragState.destinationType === DropType.TREE_END) {
      indicator.element.style.setProperty(
        '--drop-indent-level',
        String(indicator.indentLevel),
      )
      indicator.element.classList.add('drag-over-tree-end')
      indicator.element.classList.remove(
        'drag-over-above',
        'drag-over-mid',
        'drag-over-below',
      )
    } else {
      switch (DragAndDrop.dragState.dropPosition) {
        case DropPosition.ABOVE:
          element.classList.add('drag-over-above')
          element.classList.remove('drag-over-mid', 'drag-over-below')
          break
        case DropPosition.MID:
          element.classList.add('drag-over-mid')
          element.classList.remove('drag-over-above', 'drag-over-below')
          break
        case DropPosition.BELOW:
          element.classList.add('drag-over-below')
          element.classList.remove('drag-over-above', 'drag-over-mid')
          break
      }
    }
  }

  DragAndDrop.dragState.prevEl = indicator.element
}

function getInternalDropEffect(e: DragEvent): DataTransfer['dropEffect'] {
  return isInternalCopyDrag(e) ? 'copy' : 'move'
}

function isInternalCopyDrag(e: DragEvent): boolean {
  return (
    DragAndDrop.dragState.dragEventStarted &&
    Settings.values.enableCopyOnDragAndDrop &&
    e.altKey
  )
}

function reset(): void {
  clearDragCaches()
  clearDragIndicators(DragAndDrop.dragState.prevEl)
  DragAndDrop.dragState.dragEventStarted = false
  DragAndDrop.dragState.sourceType = null
  DragAndDrop.dragState.destinationId = null
  DragAndDrop.dragState.destinationType = null
  DragAndDrop.dragState.isValidDropTarget = false
  DragAndDrop.dragState.dropPosition = DropPosition.NONE
  DragAndDrop.dragInfo = null

  // clear any drag indicators anywhere in the DOM
  const elements = document.querySelectorAll<HTMLElement>(
    '.drag-over-above, .drag-over-mid, .drag-over-below, .drag-over-tree-end',
  )

  elements.forEach((el) => {
    clearDragIndicators(el)
  })

  DragAndDrop.dragState.prevEl = null

  Selection.clearSelection()
}

function getClosestDragTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target as HTMLElement | null)?.closest) return null
  return (target as HTMLElement).closest('.drag-and-drop-target')
}

/**
 * Clears drag indicator classes from the given element, cleaning up visual state.
 *
 * @param {HTMLElement | null} el - The element to clear drag indicators from.
 */
function clearDragIndicators(el: HTMLElement | null) {
  if (!el) return
  appliedIndicators.delete(el)
  el.classList.remove(
    'drag-over-above',
    'drag-over-mid',
    'drag-over-below',
    'drag-over-tree-end',
  )
  el.style.removeProperty('--drop-indent-level')
}

function getDropIndicator(
  defaultElement: HTMLElement,
  sourceType = getEffectiveDragType(DragAndDrop.dragInfo?.items ?? []),
): {
  element: HTMLElement
  indentLevel: number
} {
  if (
    DragAndDrop.dragState.destinationType !== DropType.TREE_END ||
    sourceType !== DragType.TAB
  ) {
    return { element: defaultElement, indentLevel: 0 }
  }

  const destinationWindow = getLastLogicalWindow()
  if (!destinationWindow) {
    return { element: defaultElement, indentLevel: 0 }
  }

  const anchorUid = getVisibleTabDestinationAnchor(destinationWindow).uid
  const anchorElement = document.querySelector<HTMLElement>(
    `.tree-item[drag-and-drop-id="${CSS.escape(anchorUid)}"]`,
  )

  return {
    element: anchorElement ?? defaultElement,
    indentLevel: destinationWindow.indentLevel + 1,
  }
}

function getLastLogicalWindow(): Window | undefined {
  const items = SessionTree.reactiveItems.value
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (item.type === TreeItemType.WINDOW) return item
  }
  return undefined
}

function getVisibleTabDestinationAnchor(destinationWindow: Window): TreeItem {
  let anchor: TreeItem = destinationWindow

  if (destinationWindow.isVisible !== false && !destinationWindow.collapsed) {
    for (
      let index = destinationWindow.children.length - 1;
      index >= 0;
      index--
    ) {
      const child = destinationWindow.children[index]
      if (child.isVisible !== false) {
        anchor = child
        break
      }
    }
  }

  while (anchor.isVisible === false && anchor.parentUid) {
    const parent = getTreeItem(anchor.parentUid)
    if (!parent) break
    anchor = parent
  }

  return anchor
}

function getTreeItem(uid: UID): TreeItem | undefined {
  return (
    SessionTree.windowsByUid.get(uid) ??
    SessionTree.tabsByUid.get(uid) ??
    SessionTree.notesByUid.get(uid) ??
    SessionTree.separatorsByUid.get(uid)
  )
}

/**
 * Updates destination type, id and drop position based on drag event.
 *
 * @param {DragEvent} e - The drag event.
 */
function updateDropTarget(
  e: DragEvent,
  sourceTypeOverride?: DragType,
  allowTreeEndWithoutWindow: boolean = false,
): void {
  const el = (e.target as HTMLElement)?.closest(
    '.drag-and-drop-target',
  ) as HTMLElement | null
  const key = dropTargetCacheKey(
    e,
    el,
    sourceTypeOverride,
    allowTreeEndWithoutWindow,
  )
  const revision = SessionTree.revision.value
  if (
    revision !== dropTargetCacheRevision ||
    DragAndDrop.dragInfo !== dropTargetCacheDragInfo
  ) {
    dropTargetCache = new Map()
    dropTargetCacheRevision = revision
    dropTargetCacheDragInfo = DragAndDrop.dragInfo
  }
  const cached = key === undefined ? undefined : dropTargetCache.get(key)
  if (cached) {
    Object.assign(DragAndDrop.dragState, cached)
    return
  }

  resolveDropTarget(e, el, sourceTypeOverride, allowTreeEndWithoutWindow)
  if (key !== undefined) {
    const { destinationId, destinationType, dropPosition, isValidDropTarget } =
      DragAndDrop.dragState
    dropTargetCache.set(key, {
      destinationId,
      destinationType,
      dropPosition,
      isValidDropTarget,
    })
  }
}

/**
 * Identifies everything a drop target's validation depends on: the row, the
 * zone of the row under the pointer and whether the drag copies. Undefined
 * when the event is not over a drop target.
 */
function dropTargetCacheKey(
  e: DragEvent,
  el: HTMLElement | null,
  sourceTypeOverride: DragType | undefined,
  allowTreeEndWithoutWindow: boolean,
): string | undefined {
  if (!el?.getAttribute) return undefined
  const type = el.getAttribute('drag-and-drop-type')
  const id = el.getAttribute('drag-and-drop-id')
  if (!type || !id) return undefined
  const sourceType =
    sourceTypeOverride ??
    getEffectiveDragType(DragAndDrop.dragInfo?.items ?? [])
  const zone =
    sourceType === null
      ? DropPosition.NONE
      : getDropPositionForTarget(
          sourceType,
          dropTypeForAttribute(type),
          e.clientY,
          el.getBoundingClientRect(),
        )
  return [
    type,
    id,
    zone,
    sourceType,
    isInternalCopyDrag(e),
    allowTreeEndWithoutWindow,
    Settings.values.allowDropOntoDescendantItems,
    Settings.values.includeChildrenOfSelectedItems,
  ].join('|')
}

function dropTypeForAttribute(type: string): DropType {
  if (type === 'tab') return DropType.TAB
  if (type === 'window') return DropType.WINDOW
  if (type === 'note') return DropType.NOTE
  if (type === 'separator') return DropType.SEPARATOR
  if (type === 'tree-end') return DropType.TREE_END
  return DropType.OTHER
}

function resolveDropTarget(
  e: DragEvent,
  el: HTMLElement | null,
  sourceTypeOverride?: DragType,
  allowTreeEndWithoutWindow: boolean = false,
): void {
  DragAndDrop.dragState.isValidDropTarget = false
  DragAndDrop.dragState.dropPosition = DropPosition.NONE
  DragAndDrop.dragState.destinationId = null
  DragAndDrop.dragState.destinationType = null

  if (!el) return
  if (!el.getAttribute) return

  const type = el.getAttribute('drag-and-drop-type')
  const id = el.getAttribute('drag-and-drop-id')

  if (!id || !type) return

  DragAndDrop.dragState.destinationId = id

  const destType = dropTypeForAttribute(type)
  DragAndDrop.dragState.destinationType = destType

  if (destType === DropType.OTHER) return
  if (destType === DropType.TAB && !SessionTree.tabsByUid.has(id as UID)) {
    return
  }
  if (
    destType === DropType.WINDOW &&
    !SessionTree.windowsByUid.has(id as UID)
  ) {
    return
  }
  if (destType === DropType.NOTE && !SessionTree.notesByUid.has(id as UID)) {
    return
  }
  if (
    destType === DropType.SEPARATOR &&
    !SessionTree.separatorsByUid.has(id as UID)
  ) {
    return
  }

  const draggedItems = DragAndDrop.dragInfo?.items ?? []
  const copyRequested = isInternalCopyDrag(e)
  const disabledDescendantDrop =
    !Settings.values.allowDropOntoDescendantItems &&
    includedDraggedDescendantsContainDestination(draggedItems, id as UID)

  if (disabledDescendantDrop) {
    return
  }

  // Cannot drop onto the dragged root itself. An included descendant target is
  // allowed because it represents a descendant drop, not a self drop.
  if (
    DragAndDrop.dragInfo?.items.find((item) => item.uid === id) &&
    !isIncludedDescendantTarget(draggedItems, id as UID) &&
    !copyRequested
  ) {
    return
  }

  // check if this is a valid drop target
  const sourceType =
    sourceTypeOverride ??
    getEffectiveDragType(DragAndDrop.dragInfo?.items ?? [])
  if (sourceType === null) return
  if (
    sourceType === DragType.TAB &&
    DragAndDrop.dragState.destinationType === DropType.TREE_END &&
    !getLastLogicalWindow() &&
    !allowTreeEndWithoutWindow
  ) {
    return
  }
  // don't allow dropping tabs onto notes that are not in a window
  if (
    sourceType === DragType.TAB &&
    DragAndDrop.dragState.destinationType === DropType.NOTE
  ) {
    const destinationNote = SessionTree.notesByUid.get(id as UID)
    if (!destinationNote?.windowUid) return
  }
  if (
    sourceType === DragType.TAB &&
    DragAndDrop.dragState.destinationType === DropType.SEPARATOR
  ) {
    const destinationSeparator = SessionTree.separatorsByUid.get(id as UID)
    if (!destinationSeparator?.windowUid) return
  }

  // don't allow dropping windows onto notes that are in a window
  if (
    sourceType === DragType.WINDOW &&
    DragAndDrop.dragState.destinationType === DropType.NOTE
  ) {
    const destinationNote = SessionTree.notesByUid.get(id as UID)
    if (destinationNote?.windowUid) return
  }

  if (sourceType === DragType.TAB) {
    if (
      DragAndDrop.dragState.destinationType !== DropType.WINDOW &&
      DragAndDrop.dragState.destinationType !== DropType.TAB &&
      DragAndDrop.dragState.destinationType !== DropType.NOTE &&
      DragAndDrop.dragState.destinationType !== DropType.SEPARATOR &&
      DragAndDrop.dragState.destinationType !== DropType.TREE_END
    )
      return
  } else if (sourceType === DragType.WINDOW) {
    if (
      DragAndDrop.dragState.destinationType !== DropType.WINDOW &&
      DragAndDrop.dragState.destinationType !== DropType.NOTE &&
      DragAndDrop.dragState.destinationType !== DropType.SEPARATOR &&
      DragAndDrop.dragState.destinationType !== DropType.TREE_END
    )
      return
  } else if (sourceType === DragType.NOTE) {
    if (
      DragAndDrop.dragState.destinationType !== DropType.WINDOW &&
      DragAndDrop.dragState.destinationType !== DropType.TAB &&
      DragAndDrop.dragState.destinationType !== DropType.NOTE &&
      DragAndDrop.dragState.destinationType !== DropType.SEPARATOR &&
      DragAndDrop.dragState.destinationType !== DropType.TREE_END
    )
      return
  } else if (sourceType === DragType.SEPARATOR) {
    if (
      DragAndDrop.dragState.destinationType !== DropType.WINDOW &&
      DragAndDrop.dragState.destinationType !== DropType.TAB &&
      DragAndDrop.dragState.destinationType !== DropType.NOTE &&
      DragAndDrop.dragState.destinationType !== DropType.SEPARATOR &&
      DragAndDrop.dragState.destinationType !== DropType.TREE_END
    )
      return
  }

  const dropPosition = getDropPositionForTarget(
    sourceType,
    DragAndDrop.dragState.destinationType,
    e.clientY,
    el.getBoundingClientRect(),
  )
  const includeDescendants = shouldIncludeDescendantsForDrop(
    sourceType,
    draggedItems,
  )
  const allowedDescendantDrop =
    Settings.values.allowDropOntoDescendantItems &&
    includedDraggedDescendantsContainDestination(draggedItems, id as UID)

  // When descendant drops are explicitly allowed, the background move code
  // handles detaching the root before validating note parent constraints.
  if (
    sourceType === DragType.NOTE &&
    !copyRequested &&
    !allowedDescendantDrop &&
    isSelfOrDescendantParentDrop(
      draggedItems,
      DragAndDrop.dragState.destinationType,
      id as UID,
      dropPosition,
      includeDescendants,
    )
  ) {
    return
  }

  if (
    sourceType === DragType.NOTE &&
    !allowedDescendantDrop &&
    includeDescendants &&
    includedDraggedNoteDescendantsContainWindow(draggedItems) &&
    isWindowBackedDropTarget(
      DragAndDrop.dragState.destinationType,
      id as UID,
      dropPosition,
    )
  ) {
    return
  }

  if (!copyRequested) {
    const targetWindow = getTargetWindowForDrop(
      DragAndDrop.dragState.destinationType,
      id as UID,
      dropPosition,
    )
    if (
      targetWindow &&
      draggedItemsCrossPrivateWindowBoundary(
        draggedItems,
        targetWindow,
        includeDescendants,
      )
    ) {
      return
    }
  }

  DragAndDrop.dragState.dropPosition = dropPosition
  if (sourceType === DragType.TAB && violatesPinnedTabOrder(draggedItems)) {
    return
  }
  DragAndDrop.dragState.isValidDropTarget = true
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

function getDropPositionForTarget(
  sourceType: DragType,
  destinationType: DropType,
  clientY: number,
  rect: Pick<DOMRect, 'top' | 'height'>,
): DropPosition {
  if (destinationType === DropType.TREE_END) {
    return DropPosition.BELOW
  }

  if (sourceType === DragType.TAB && destinationType === DropType.WINDOW) {
    return DropPosition.MID
  }

  if (destinationType === DropType.SEPARATOR) {
    return getDropPosition(clientY, rect, false)
  }

  if (sourceType === DragType.WINDOW && destinationType === DropType.WINDOW) {
    return getDropPosition(clientY, rect, false)
  }

  return getDropPosition(clientY, rect, true)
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

function getEffectiveDragType(items: TreeItem[]): DragType | null {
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
 * Checks whether a destination is a descendant included in the drag payload.
 * An item is never its own descendant, so this matches
 * includedDraggedDescendantsContainDestination; it is kept as a separate name
 * for the self-drop check that reads it.
 *
 * @param {TreeItem[]} items - Dragged items to inspect.
 * @param {UID} destinationId - UID of the current drop destination.
 * @returns {boolean} Whether the destination is included as a descendant target.
 */
function isIncludedDescendantTarget(
  items: TreeItem[],
  destinationId: UID,
): boolean {
  return includedDraggedDescendantsContainDestination(items, destinationId)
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

/**
 * Draws text on a canvas context, truncating it with an ellipsis if it exceeds the specified maximum width.
 *
 * @param {CanvasRenderingContext2D} ctx - The canvas rendering context.
 * @param {string} text - The text to be drawn.
 * @param {number} x - The x-coordinate where the text should start.
 * @param {number} y - The y-coordinate where the text should be drawn.
 * @param {number} maxWidth - The maximum width allowed for the text.
 */
export function drawTextEllipsisOnCanvas(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
) {
  if (ctx.measureText(text).width <= maxWidth) {
    ctx.fillText(text, x, y)
    return
  }
  const ell = '…'
  let low = 0
  let high = text.length
  let fit = ''
  // binary search for the max substring that fits
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const substr = text.slice(0, mid) + ell
    if (ctx.measureText(substr).width <= maxWidth) {
      low = mid + 1
      fit = substr
    } else {
      high = mid
    }
  }
  if (!fit) {
    // fallback: draw ellipsis only
    ctx.fillText(ell, x, y)
  } else {
    ctx.fillText(fit, x, y)
  }
}
