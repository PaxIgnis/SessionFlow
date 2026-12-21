import * as Actions from '@/services/context-menu-actions'
import { contextMenuItemsNote } from './context-menu-items-note'
import { contextMenuItemsSeparator } from './context-menu-items-separator'
import { contextMenuItemsTab } from './context-menu-items-tab'
import { contextMenuItemsTree } from './context-menu-items-tree'
import { contextMenuItemsWindow } from './context-menu-items-window'

export const ContextMenu = {
  contextMenuItems: {
    ...contextMenuItemsTab,
    ...contextMenuItemsWindow,
    ...contextMenuItemsNote,
    ...contextMenuItemsSeparator,
    ...contextMenuItemsTree,
  },
  ...Actions,
}
