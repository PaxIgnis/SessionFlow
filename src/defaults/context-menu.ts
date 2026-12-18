import { ContextMenuConfig, ContextMenuItemType } from '@/types/context-menu'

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
