import { i18n } from '@/services/i18n'
import * as Messages from '@/services/foreground-messages'
import { openDeleteTreeItemsModal } from '@/services/modal-state'
import { Selection } from '@/services/selection'
import {
  collectContextMenuActionItems,
  type ContextMenuDescendantScope,
} from '@/services/selection-actions'
import { Settings } from '@/services/settings'
import { ContextMenuItem } from '@/types/context-menu'
import { toRaw } from 'vue'
import {
  canDecreaseIndentSelectedItems,
  canIncreaseIndentSelectedItems,
  getContextMenuTarget,
} from '@/services/context-menu-actions'
import { showNotification } from '@/services/notification-state'
import {
  copyTreeItems,
  cutTreeItems,
  getClipboardRejection,
  pasteTreeItems,
  planPaste,
} from '@/services/tree-clipboard'

function selectedItems() {
  return toRaw(Selection.selectedItems.value).map((selected) => selected.item)
}

function duplicateScope(): ContextMenuDescendantScope {
  if (Settings.values.duplicateTreeItemDescendants === 'complete-subtree') {
    return 'always'
  }
  if (Settings.values.duplicateTreeItemDescendants === 'collapsed') {
    return 'collapsed'
  }
  return 'never'
}

export const contextMenuItemsTree: Record<string, () => ContextMenuItem> = {
  deleteTreeItem: () => {
    const items = collectContextMenuActionItems(
      selectedItems(),
      Settings.values.contextMenuDeleteDescendants,
    )
    return {
      id: 'deleteTreeItem',
      label: i18n.t('delete'),
      icon: 'close',
      enabled: items.length > 0,
      action: () => openDeleteTreeItemsModal(items),
    }
  },

  duplicateTreeItem: () => {
    const items = collectContextMenuActionItems(
      selectedItems(),
      duplicateScope(),
    )
    return {
      id: 'duplicateTreeItem',
      label: i18n.t('duplicate'),
      icon: 'duplicate',
      enabled: items.length > 0,
      action: () =>
        Messages.duplicateTreeItems(
          items.map((item) => item.uid),
          false,
        ),
    }
  },

  cutTreeItem: () => {
    const items = selectedItems()
    return {
      id: 'cutTreeItem',
      label: i18n.t('cut'),
      enabled: getClipboardRejection(items) === undefined,
      action: () => notifyOnFailure(cutTreeItems(items)),
    }
  },

  copyTreeItem: () => {
    const items = selectedItems()
    return {
      id: 'copyTreeItem',
      label: i18n.t('copy'),
      enabled: getClipboardRejection(items) === undefined,
      action: () => notifyOnFailure(copyTreeItems(items)),
    }
  },

  pasteTreeItem: () => {
    const target = getContextMenuTarget()
    return {
      id: 'pasteTreeItem',
      label: i18n.t('paste'),
      // Links on the system clipboard are only known once it is read.
      enabled: planPaste(target).ok || Settings.values.pasteFromSystemClipboard,
      action: () => void pasteTreeItems(target).then(notifyOnFailure),
    }
  },

  treeItemIndentIncrease: () => {
    const items = selectedItems()
    const uids = items.map((item) => item.uid)
    return {
      id: 'treeItemIndentIncrease',
      label: i18n.t('increaseIndent'),
      icon: 'indent-increase',
      enabled: canIncreaseIndentSelectedItems(items),
      action: () => Messages.treeItemIndentIncrease(uids),
    }
  },

  treeItemIndentDecrease: () => {
    const items = selectedItems()
    const uids = items.map((item) => item.uid)
    return {
      id: 'treeItemIndentDecrease',
      label: i18n.t('decreaseIndent'),
      icon: 'indent-decrease',
      enabled: canDecreaseIndentSelectedItems(items),
      action: () => Messages.treeItemIndentDecrease(uids),
    }
  },
}

function notifyOnFailure(error: string | undefined): void {
  if (error) showNotification(error)
}
