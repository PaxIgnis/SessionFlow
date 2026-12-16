import { i18n } from '@/services/i18n'
import * as Messages from '@/services/foreground-messages'
import { openModal } from '@/services/modal-state'
import { Selection } from '@/services/selection'
import { SessionTree } from '@/services/foreground-tree'
import { containerMenuIcon } from '@/services/container-menu-icons'
import { TAB_GROUP_COLOR_CODES } from '@/defaults/tab-group-colors'
import {
  collectContextMenuActionItems,
  type ContextMenuDescendantScope,
} from '@/services/selection-actions'
import { Settings } from '@/services/settings'
import { canUnloadTab } from '@/services/tree-utils'
import { ContextMenuItem } from '@/types/context-menu'
import {
  State,
  type Tab,
  type TabGroupColor,
  type TabGroupMetadata,
  TreeItemType,
} from '@/types/session-tree'
import { toRaw } from 'vue'

export const contextMenuItemsTab: Record<string, () => ContextMenuItem> = {
  setContainer: () => {
    const selectedTabs = Selection.getSelectedTabs()
    const tabs = selectedTabs.filter(
      (tab) => SessionTree.windowsByUid.get(tab.windowUid)?.incognito === false,
    )
    return {
      id: 'setContainer',
      label: i18n.t('setContainer'),
      enabled: tabs.length > 0 || selectedTabs.some((tab) => tab.container),
      submenu: [
        {
          id: 'noContainer',
          label: i18n.t('noContainer'),
          enabled: selectedTabs.some((tab) => tab.container),
          action: () =>
            Messages.setTabsContainer(
              selectedTabs.filter((tab) => tab.container).map((tab) => tab.uid),
            ),
        },
      ],
      loadSubmenu: async () => {
        if (!tabs.length) return []
        try {
          const containers = await browser.contextualIdentities.query({})
          const choices = await Promise.all(
            containers.map(async (container) => ({
              id: `container-${container.cookieStoreId}`,
              label: container.name,
              icons: { '16': await containerMenuIcon(container) },
              action: () =>
                Messages.setTabsContainer(
                  tabs.map((tab) => tab.uid),
                  container.cookieStoreId,
                ),
            })),
          )
          return [
            { id: 'afterNoContainer', label: '', type: 'separator' },
            ...choices,
            ...(choices.length
              ? [
                  {
                    id: 'beforeNewContainer',
                    label: '',
                    type: 'separator' as const,
                  },
                ]
              : []),
            {
              id: 'newContainer',
              label: i18n.t('newContainer'),
              action: () =>
                openModal({
                  kind: 'createContainer',
                  tabUids: tabs.map((tab) => tab.uid),
                }),
            },
          ]
        } catch {
          // Clearing saved metadata remains available with containers disabled.
          return []
        }
      },
    }
  },

  setTabGroup: () => {
    const selectedTabs = Selection.getSelectedTabs()
    const groupedTabs = selectedTabs.filter((tab) => tab.tabGroup)
    // Firefox cannot group pinned tabs, and a group lives in one window.
    const groupableTabs = selectedTabs.filter((tab) => !tab.pinned)
    const windowUids = new Set(groupableTabs.map((tab) => tab.windowUid))
    const windowUid = windowUids.size === 1 ? [...windowUids][0] : undefined
    const groupableUids = groupableTabs.map((tab) => tab.uid)
    const groups = windowUid ? tabGroupsInWindow(windowUid) : []
    return {
      id: 'setTabGroup',
      label: i18n.t('setTabGroup'),
      enabled: windowUid !== undefined || groupedTabs.length > 0,
      submenu: [
        {
          id: 'noTabGroup',
          label: i18n.t('noTabGroup'),
          enabled: groupedTabs.length > 0,
          action: () =>
            Messages.setTabsGroup(groupedTabs.map((tab) => tab.uid)),
        },
        ...(windowUid === undefined
          ? []
          : [
              { id: 'afterNoTabGroup', label: '', type: 'separator' as const },
              ...groups.map((group) => ({
                id: `tabGroup-${group.uid}`,
                label: group.title?.trim() || i18n.t('unnamedTabGroup'),
                icons: { '16': tabGroupMenuIcon(group.color) },
                enabled: groupableTabs.some(
                  (tab) => tab.tabGroup?.uid !== group.uid,
                ),
                action: () => Messages.setTabsGroup(groupableUids, group.uid),
              })),
              ...(groups.length
                ? [
                    {
                      id: 'beforeNewTabGroup',
                      label: '',
                      type: 'separator' as const,
                    },
                  ]
                : []),
              {
                id: 'newTabGroup',
                label: i18n.t('newTabGroup'),
                action: () =>
                  openModal({ kind: 'createTabGroup', tabUids: groupableUids }),
              },
            ]),
      ],
    }
  },

  openTab: () => {
    const tabs = selectedTabsForScope(
      Settings.values.contextMenuOpenDescendants,
    )
    return {
      id: 'openTab',
      label: i18n.t('open'),
      icon: 'open',
      enabled: tabs.some((tab) => tab.state === State.SAVED),
      action: () => Messages.openTabs(tabs),
    }
  },

  reloadTab: () => {
    const tabs = selectedTabsForScope(
      Settings.values.contextMenuReloadDescendants,
    )
    return {
      id: 'reloadTab',
      label: i18n.t('reload'),
      icon: 'reload',
      enabled: tabs.some(isOpenTab),
      action: () => Messages.reloadTabs(tabs),
    }
  },

  unloadTab: () => {
    const tabs = selectedTabsForScope(
      Settings.values.contextMenuUnloadDescendants,
    )
    return {
      id: 'unloadTab',
      label: i18n.t('unload'),
      enabled: tabs.some(canUnloadTab),
      action: () => Messages.unloadTabs(tabs),
    }
  },

  saveTab: () => {
    const tabs = selectedTabsForScope(
      Settings.values.contextMenuSaveDescendants,
    )
    return {
      id: 'saveTab',
      label: i18n.t('save'),
      icon: 'save',
      enabled: tabs.some(isOpenTab),
      action: () => Messages.saveTabs(tabs),
    }
  },

  pinTab: () => {
    const tabs = selectedTabsForScope(Settings.values.contextMenuPinDescendants)
    return {
      id: 'pinTab',
      label: i18n.t('pin'),
      icon: 'pin',
      enabled: tabs.some((tab) => !tab.pinned),
      action: () => Messages.pinTabs(tabs),
    }
  },

  unpinTab: () => {
    const tabs = selectedTabsForScope(Settings.values.contextMenuPinDescendants)
    return {
      id: 'unpinTab',
      label: i18n.t('unpin'),
      icon: 'unpin',
      enabled: tabs.some((tab) => tab.pinned),
      action: () => Messages.unpinTabs(tabs),
    }
  },

  editLabel: () => {
    return {
      id: 'editLabel',
      label: i18n.t('editLabel'),
      icon: 'edit',
      enabled: onlySingleTabSelected(),
      action: () => {
        const selectedTabs = Selection.getSelectedTabs()
        if (selectedTabs.length === 1) {
          openModal({
            kind: 'editCustomLabel',
            uid: selectedTabs[0].uid,
            customLabel: selectedTabs[0].customLabel,
          })
        }
      },
    }
  },
}

function selectedTabsForScope(scope: ContextMenuDescendantScope): Tab[] {
  return collectContextMenuActionItems(
    toRaw(Selection.selectedItems.value).map((selected) => selected.item),
    scope,
  ).filter((item): item is Tab => item.type === TreeItemType.TAB)
}

/** Each group with a member in the window, in tree order. */
function tabGroupsInWindow(windowUid: UID): TabGroupMetadata[] {
  const window = SessionTree.windowsByUid.get(windowUid)
  if (!window) return []
  const groups = new Map<UID, TabGroupMetadata>()
  for (const item of window.children) {
    if (item.type !== TreeItemType.TAB || !item.tabGroup) continue
    if (!groups.has(item.tabGroup.uid)) {
      groups.set(item.tabGroup.uid, item.tabGroup)
    }
  }
  return [...groups.values()]
}

/** A filled circle in the group's color, for browser.menus item icons. */
function tabGroupMenuIcon(color: TabGroupColor): string {
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="6" fill="${TAB_GROUP_COLOR_CODES[color]}" stroke="#7c7c7d" stroke-width="1"/></svg>`,
  )}`
}

function isOpenTab(tab: Tab): boolean {
  return tab.state === State.OPEN || tab.state === State.DISCARDED
}

function onlySingleTabSelected(): boolean {
  const selectedTabs = Selection.getSelectedTabs()
  return selectedTabs.length === 1
}
