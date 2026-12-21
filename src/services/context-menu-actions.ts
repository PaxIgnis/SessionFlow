import { CONTEXT_MENU_LAYOUT_KEYS } from '@/defaults/context-menu'
import { ContextMenu } from '@/services/context-menu'
import { contextMenuConfigFromLayout } from '@/services/context-menu-layout'
import { SessionTree } from '@/services/foreground-tree'
import { Selection } from '@/services/selection'
import { withActionItemsCache } from '@/services/selection-actions'
import { Settings } from '@/services/settings'
import {
  ContextMenuConfig,
  ContextMenuItem,
  ContextMenuItemType,
  type ContextMenuKind,
  ContextMenuType,
} from '@/types/context-menu'
import type { TreeItem } from '@/types/session-tree'
import {
  Note,
  SelectionType,
  Separator,
  Tab,
  TreeItemType,
  Window,
} from '@/types/session-tree'

interface ItemLocation {
  item: TreeItem
  children: TreeItem[]
  index: number
}

const CONTEXT_MENU_KIND_BY_TYPE: Record<ContextMenuType, ContextMenuKind> = {
  [ContextMenuType.Window]: 'window',
  [ContextMenuType.Tab]: 'tab',
  [ContextMenuType.Note]: 'note',
  [ContextMenuType.Separator]: 'separator',
  [ContextMenuType.Panel]: 'panel',
}

let contextMenuTrigger: HTMLElement | null = null
let contextMenuTarget: TreeItem | null = null
let menuGeneration = 0

/**
 * The row the open context menu was opened on, or null for the empty panel.
 * Read while the menu is built: the selection can hold several items, and a
 * paste lands relative to the clicked one.
 */
export function getContextMenuTarget(): TreeItem | null {
  return contextMenuTarget
}

/**
 * Controls logic opening of context menu based on selected type.
 *
 * @param type - The type of context menu to open.
 */
export function open(type: ContextMenuType): void {
  try {
    browser.menus.overrideContext({ showDefaults: false })
  } catch (e) {
    console.error('Error overriding context menu:', e)
  }
  // These WebExtension calls are issued in order, but this function must stay
  // synchronous so Firefox still associates menu creation with the user's
  // contextmenu gesture. Awaiting removeAll() here can suppress the native menu.
  void ContextMenu.clear()
  const kind = CONTEXT_MENU_KIND_BY_TYPE[type]
  if (!kind) return
  const items = createContextMenuItems(contextMenuConfig(kind))
  // No items to display
  if (!items.length) return

  createContextMenu(items)
}

/** The actions the user shows in a menu, in the order they chose. */
export function contextMenuConfig(kind: ContextMenuKind): ContextMenuConfig {
  return contextMenuConfigFromLayout(
    Settings.values[CONTEXT_MENU_LAYOUT_KEYS[kind]],
  )
}

/**
 * Creates array of context menu items from the given configuration.
 * Returns an array of ContextMenuItem.
 *
 * @param config - The context menu configuration.
 * @returns items - The array of context menu items.
 */
export function createContextMenuItems(
  config: ContextMenuConfig,
): ContextMenuItem[] {
  return withActionItemsCache(() => buildContextMenuItems(config))
}

function buildContextMenuItems(config: ContextMenuConfig): ContextMenuItem[] {
  const items: ContextMenuItem[] = []
  config.forEach((item) => {
    if (item.type === ContextMenuItemType.Action) {
      const menuItem = ContextMenu.contextMenuItems[item.id]
      if (menuItem) {
        items.push(menuItem())
      }
    } else if (item.type === ContextMenuItemType.Separator) {
      items.push({ id: item.id, label: '', type: 'separator' })
    } else if (item.type === ContextMenuItemType.Submenu) {
      // TODO: Implement submenu items
    }
  })
  return visibleMenuItems(items)
}

/**
 * The items a menu shows: without the ones the user cannot click when they
 * chose to hide those, and without separators at either end or one after
 * another, which hidden items or the user's own dividers can leave behind.
 *
 * @param followsItems - Items already shown above these, so a separator may
 *   lead: a submenu's loaded items follow its first ones.
 */
function visibleMenuItems(
  items: ContextMenuItem[],
  followsItems = false,
): ContextMenuItem[] {
  const hideUnavailable = Settings.values.contextMenuHideUnavailableItems
  const visible: ContextMenuItem[] = []
  let separatorAllowed = followsItems
  for (const item of items) {
    if (item.type === 'separator') {
      if (separatorAllowed) visible.push(item)
      separatorAllowed = false
    } else if (!hideUnavailable || item.enabled !== false) {
      visible.push(item)
      separatorAllowed = true
    }
  }
  if (visible.at(-1)?.type === 'separator') visible.pop()
  return visible
}

/**
 * Creates the context menu in the browser. Adds each ContextMenuItem to the browser context menu.
 *
 * @param items - The array of context menu items to add to browser context menu.
 */
export function createContextMenu(items: ContextMenuItem[]): void {
  const generation = ++menuGeneration
  const selectionSnapshot = Selection.selectedItems.value.slice()
  let nextId = 0
  function createItems(items: ContextMenuItem[], parentId?: string): void {
    for (const item of items) {
      const id = `sessionflow-menu-${generation}-${nextId++}`
      const optionProperties: browser.menus._CreateCreateProperties = {
        id,
        ...(parentId ? { parentId } : {}),
        ...(item.icons ? { icons: item.icons } : {}),
        type: item.type ?? 'normal',
        title: item.label,
        contexts: ['all'],
        onclick: () => {
          menuGeneration++
          const currentSelection = Selection.selectedItems.value
          Selection.selectedItems.value = selectionSnapshot
          try {
            item.action?.()
          } finally {
            selectionSnapshot.forEach(({ item: selectedItem }) => {
              selectedItem.selected = false
            })
            Selection.selectedItems.value = currentSelection
            Selection.clearSelection()
          }
        },
      }
      if (item.type === 'separator') {
        delete optionProperties.title
        delete optionProperties.onclick
      }
      if (item.submenu || item.loadSubmenu) delete optionProperties.onclick
      if (item.enabled === false) {
        optionProperties.enabled = false
      }
      try {
        browser.menus.create(optionProperties)
        const submenu = item.submenu ? visibleMenuItems(item.submenu) : []
        createItems(submenu, id)
        if (item.loadSubmenu && item.enabled !== false) {
          void item
            .loadSubmenu()
            .then(async (loaded) => {
              const children = visibleMenuItems(loaded, submenu.length > 0)
              if (generation !== menuGeneration || !children.length) return
              createItems(children, id)
              await browser.menus.refresh()
            })
            .catch((error) => {
              console.error(
                `Failed to load context submenu "${item.label}":`,
                error,
              )
            })
        }
      } catch (error) {
        console.error(
          `Failed to create context menu item "${item.label}":`,
          error,
        )
      }
    }
  }
  createItems(items)
}

/**
 * Clears all context menu items that have been added.
 */
export async function clear(): Promise<void> {
  menuGeneration++
  try {
    await browser.menus.removeAll()
  } catch (error) {
    console.error('Failed to remove context menu items:', error)
  }
}

export function handleContextMenuHidden(): void {
  menuGeneration++
  Selection.clearSelection()
  contextMenuTrigger?.focus({ preventScroll: true })
  contextMenuTrigger = null
}

export function setupContextMenuLifecycle(): () => void {
  browser.menus.onHidden.addListener(handleContextMenuHidden)
  return () => {
    browser.menus.onHidden.removeListener(handleContextMenuHidden)
  }
}

export function canIncreaseIndentSelectedItems(items: TreeItem[]): boolean {
  return items.some((item) => canIncreaseIndent(item))
}

export function canDecreaseIndentSelectedItems(items: TreeItem[]): boolean {
  return items.some((item) => canDecreaseIndent(item))
}

function canIncreaseIndent(item: TreeItem): boolean {
  const location = findItemLocation(item.uid)
  if (!location || location.index === 0) return false

  const previous = findPreviousSiblingAtSameIndent(
    location.children,
    location.index,
    location.item.indentLevel ?? 0,
  )
  if (!previous || previous.type === TreeItemType.SEPARATOR) return false

  if (
    location.item.type === TreeItemType.WINDOW &&
    previous.type === TreeItemType.WINDOW
  ) {
    return false
  }

  return true
}

function canDecreaseIndent(item: TreeItem): boolean {
  const location = findItemLocation(item.uid)
  if (!location) return false

  if (location.item.parentUid) return true
  if (location.item.type === TreeItemType.WINDOW) return false
  if (!location.item.windowUid) return false

  return location.item.type !== TreeItemType.TAB
}

function findItemLocation(uid: UID): ItemLocation | undefined {
  const topLevelItems = SessionTree.reactiveItems.value as TreeItem[]
  const topLevelIndex = topLevelItems.findIndex((item) => item.uid === uid)
  if (topLevelIndex !== -1) {
    return {
      item: topLevelItems[topLevelIndex],
      children: topLevelItems,
      index: topLevelIndex,
    }
  }

  for (const window of SessionTree.windowsByUid.values()) {
    const children = window.children as TreeItem[]
    const index = children.findIndex((item) => item.uid === uid)
    if (index !== -1) return { item: children[index], children, index }
  }
  return undefined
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

/**
 * First step when right-clicking to open context menu.
 * Controls selection of the item being right-clicked, then opens the context menu.
 *
 * @param type - The type of context menu.
 * @param e - The mouse event.
 * @param window - The window object (if applicable).
 * @param tab - The tab object (if applicable).
 * @param selectionType - The type of selection.
 */
export function handleContextMenuClick(
  type: ContextMenuType,
  e: MouseEvent,
  window?: Window,
  tab?: Tab,
  note?: Note,
  separator?: Separator,
  selectionType?: SelectionType,
): void {
  const currentTarget = e.currentTarget as HTMLElement | null
  contextMenuTrigger =
    currentTarget && typeof currentTarget.focus === 'function'
      ? currentTarget
      : null
  contextMenuTrigger?.focus({ preventScroll: true })
  contextMenuTarget =
    type === ContextMenuType.Panel
      ? null
      : (window ?? tab ?? note ?? separator ?? null)

  if (type === ContextMenuType.Window && window) {
    Selection.selectItemForContextMenu(
      window,
      selectionType || SelectionType.WINDOW,
      e,
    )
  } else if (type === ContextMenuType.Tab && tab) {
    Selection.selectItemForContextMenu(
      tab,
      selectionType || SelectionType.TAB,
      e,
    )
  } else if (type === ContextMenuType.Note && note) {
    Selection.selectItemForContextMenu(
      note,
      selectionType || SelectionType.NOTE,
      e,
    )
  } else if (type === ContextMenuType.Separator && separator) {
    Selection.selectItemForContextMenu(
      separator,
      selectionType || SelectionType.SEPARATOR,
      e,
    )
  }
  ContextMenu.open(type)
}

export function getTreeItemContextMenuArgs(
  item: TreeItem,
  event: MouseEvent,
): Parameters<typeof handleContextMenuClick> {
  if (item.type === TreeItemType.WINDOW) {
    return [
      ContextMenuType.Window,
      event,
      item,
      undefined,
      undefined,
      undefined,
      SelectionType.WINDOW,
    ]
  }
  if (item.type === TreeItemType.TAB) {
    return [
      ContextMenuType.Tab,
      event,
      undefined,
      item,
      undefined,
      undefined,
      SelectionType.TAB,
    ]
  }
  if (item.type === TreeItemType.NOTE) {
    return [
      ContextMenuType.Note,
      event,
      undefined,
      undefined,
      item,
      undefined,
      SelectionType.NOTE,
    ]
  }
  return [
    ContextMenuType.Separator,
    event,
    undefined,
    undefined,
    undefined,
    item,
    SelectionType.SEPARATOR,
  ]
}
