import type { GeneratedI18nStructure } from '#i18n'
import {
  ContextMenuConfig,
  ContextMenuItemType,
  type ContextMenuKind,
  type ContextMenuLayout,
} from '@/types/context-menu'

export const WINDOW_MENU: ContextMenuConfig = [
  { type: ContextMenuItemType.Action, id: 'createNote' },
  { type: ContextMenuItemType.Action, id: 'createSeparator' },
  { type: ContextMenuItemType.Action, id: 'duplicateTreeItem' },
  { type: ContextMenuItemType.Action, id: 'cutTreeItem' },
  { type: ContextMenuItemType.Action, id: 'copyTreeItem' },
  { type: ContextMenuItemType.Action, id: 'pasteTreeItem' },
  { type: ContextMenuItemType.Action, id: 'newTab' },
  { type: ContextMenuItemType.Action, id: 'openWindow' },
  { type: ContextMenuItemType.Action, id: 'reloadWindow' },
  { type: ContextMenuItemType.Action, id: 'unloadWindow' },
  { type: ContextMenuItemType.Action, id: 'saveWindow' },
  { type: ContextMenuItemType.Action, id: 'copyWindowUrls' },
  { type: ContextMenuItemType.Action, id: 'deleteTreeItem' },
  { type: ContextMenuItemType.Action, id: 'editWindowTitle' },
  { type: ContextMenuItemType.Action, id: 'treeItemIndentIncrease' },
  { type: ContextMenuItemType.Action, id: 'treeItemIndentDecrease' },
  // 'minimizeWindow',
  // 'maximizeWindow',
]

export const TAB_MENU: ContextMenuConfig = [
  { type: ContextMenuItemType.Action, id: 'createNote' },
  { type: ContextMenuItemType.Action, id: 'createSeparator' },
  { type: ContextMenuItemType.Action, id: 'openTab' },
  { type: ContextMenuItemType.Action, id: 'reloadTab' },
  { type: ContextMenuItemType.Action, id: 'unloadTab' },
  { type: ContextMenuItemType.Action, id: 'saveTab' },
  { type: ContextMenuItemType.Action, id: 'deleteTreeItem' },
  { type: ContextMenuItemType.Action, id: 'editLabel' },
  { type: ContextMenuItemType.Action, id: 'pinTab' },
  { type: ContextMenuItemType.Action, id: 'unpinTab' },
  { type: ContextMenuItemType.Action, id: 'setContainer' },
  { type: ContextMenuItemType.Action, id: 'setTabGroup' },
  { type: ContextMenuItemType.Action, id: 'duplicateTreeItem' },
  { type: ContextMenuItemType.Action, id: 'cutTreeItem' },
  { type: ContextMenuItemType.Action, id: 'copyTreeItem' },
  { type: ContextMenuItemType.Action, id: 'pasteTreeItem' },
  { type: ContextMenuItemType.Action, id: 'treeItemIndentIncrease' },
  { type: ContextMenuItemType.Action, id: 'treeItemIndentDecrease' },
]

export const NOTE_MENU: ContextMenuConfig = [
  { type: ContextMenuItemType.Action, id: 'createNote' },
  { type: ContextMenuItemType.Action, id: 'createSeparator' },
  { type: ContextMenuItemType.Action, id: 'duplicateTreeItem' },
  { type: ContextMenuItemType.Action, id: 'cutTreeItem' },
  { type: ContextMenuItemType.Action, id: 'copyTreeItem' },
  { type: ContextMenuItemType.Action, id: 'pasteTreeItem' },
  { type: ContextMenuItemType.Action, id: 'treeItemIndentIncrease' },
  { type: ContextMenuItemType.Action, id: 'treeItemIndentDecrease' },
  { type: ContextMenuItemType.Action, id: 'editNote' },
  { type: ContextMenuItemType.Action, id: 'deleteTreeItem' },
]

export const SEPARATOR_MENU: ContextMenuConfig = [
  { type: ContextMenuItemType.Action, id: 'createNote' },
  { type: ContextMenuItemType.Action, id: 'createSeparatorBelow' },
  { type: ContextMenuItemType.Action, id: 'treeItemIndentIncrease' },
  { type: ContextMenuItemType.Action, id: 'treeItemIndentDecrease' },
  { type: ContextMenuItemType.Action, id: 'cutTreeItem' },
  { type: ContextMenuItemType.Action, id: 'copyTreeItem' },
  { type: ContextMenuItemType.Action, id: 'pasteTreeItem' },
  { type: ContextMenuItemType.Action, id: 'deleteTreeItem' },
]

export const PANEL_MENU: ContextMenuConfig = [
  { type: ContextMenuItemType.Action, id: 'createNote' },
  { type: ContextMenuItemType.Action, id: 'createSeparator' },
  { type: ContextMenuItemType.Action, id: 'newWindow' },
  { type: ContextMenuItemType.Action, id: 'pasteTreeItem' },
  // 'collapseAllWindows',
  // 'expandAllWindows',
  // 'saveAllWindows',
]

/** Every action a menu can show, in its default order. */
export const CONTEXT_MENU_DEFAULTS: Record<ContextMenuKind, ContextMenuConfig> =
  {
    window: WINDOW_MENU,
    tab: TAB_MENU,
    note: NOTE_MENU,
    separator: SEPARATOR_MENU,
    panel: PANEL_MENU,
  }

/** The setting that holds the user's layout of each menu. */
export const CONTEXT_MENU_LAYOUT_KEYS = {
  window: 'contextMenuWindowItems',
  tab: 'contextMenuTabItems',
  note: 'contextMenuNoteItems',
  separator: 'contextMenuSeparatorItems',
  panel: 'contextMenuPanelItems',
} as const satisfies Record<ContextMenuKind, string>

export function defaultContextMenuLayout(
  kind: ContextMenuKind,
): ContextMenuLayout {
  return CONTEXT_MENU_DEFAULTS[kind].map(({ id }) => ({ id, visible: true }))
}

/** A message that takes no count and no substitutions. */
type PlainMessageKey = {
  [K in keyof GeneratedI18nStructure]: GeneratedI18nStructure[K] extends {
    plural: false
    substitutions: 0
  }
    ? K
    : never
}[keyof GeneratedI18nStructure]

/**
 * The label each action shows in the menu, for the settings page, where the
 * menu items themselves cannot be built without a selection.
 */
export const CONTEXT_MENU_ACTION_LABELS: Record<string, PlainMessageKey> = {
  createNote: 'addNoteLabel',
  createSeparator: 'addSeparatorLabel',
  createSeparatorBelow: 'addSeparatorLabel',
  duplicateTreeItem: 'duplicate',
  cutTreeItem: 'cut',
  copyTreeItem: 'copy',
  pasteTreeItem: 'paste',
  deleteTreeItem: 'delete',
  treeItemIndentIncrease: 'increaseIndent',
  treeItemIndentDecrease: 'decreaseIndent',
  newWindow: 'newWindowLabel',
  newTab: 'newTab',
  openWindow: 'open',
  reloadWindow: 'reloadTabs',
  unloadWindow: 'unloadTabs',
  saveWindow: 'save',
  copyWindowUrls: 'copyAllUrls',
  editWindowTitle: 'editTitle',
  openTab: 'open',
  reloadTab: 'reload',
  unloadTab: 'unload',
  saveTab: 'save',
  editLabel: 'editLabel',
  pinTab: 'pin',
  unpinTab: 'unpin',
  setContainer: 'setContainer',
  setTabGroup: 'setTabGroup',
  editNote: 'editNote',
}
