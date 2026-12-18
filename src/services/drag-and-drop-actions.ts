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
  clearDropTargetMemo,
  getEffectiveDragType,
  getLastLogicalWindow,
  getTabDropDestination,
  getTreeItem,
  isValidDropTarget,
  resolveDropCommand,
} from '@/services/drop-target'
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
const appliedIndicators = new WeakMap<HTMLElement, string>()

function clearDragCaches(): void {
  dropTargetCache = new Map()
  clearDropTargetMemo()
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

  const { destinationId, destinationType, dropPosition } = DragAndDrop.dragState
  const draggedItems = DragAndDrop.dragInfo?.items ?? []
  const sourceType = getEffectiveDragType(draggedItems)
  const command =
    DragAndDrop.dragState.isValidDropTarget &&
    destinationId &&
    destinationType !== null &&
    destinationType !== DropType.OTHER &&
    sourceType !== null &&
    draggedItems.every((item) => getTreeItem(item.uid))
      ? resolveDropCommand({
          items: draggedItems,
          sourceType,
          destinationType,
          destinationUid: destinationId as UID,
          dropPosition,
        })
      : null

  if (command) {
    Messages.moveTreeItems(
      command.itemUids,
      command.targetIndex,
      command.parentUid,
      command.targetWindowUid,
      isInternalCopyDrag(e),
      command.includeDescendants,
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
  const destination = getTabDropDestination(
    DragAndDrop.dragState.destinationType,
    DragAndDrop.dragState.destinationId as UID | null,
    DragAndDrop.dragState.dropPosition,
  )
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

  const destinationType = dropTypeForAttribute(type)
  DragAndDrop.dragState.destinationType = destinationType
  if (destinationType === DropType.OTHER) return

  const items = DragAndDrop.dragInfo?.items ?? []
  const sourceType = sourceTypeOverride ?? getEffectiveDragType(items)
  if (sourceType === null) return

  const dropPosition = getDropPositionForTarget(
    sourceType,
    destinationType,
    e.clientY,
    el.getBoundingClientRect(),
  )
  if (
    !isValidDropTarget({
      items,
      sourceType,
      destinationType,
      destinationUid: id as UID,
      dropPosition,
      copy: isInternalCopyDrag(e),
      allowTreeEndWithoutWindow,
    })
  ) {
    return
  }

  DragAndDrop.dragState.dropPosition = dropPosition
  DragAndDrop.dragState.isValidDropTarget = true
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
