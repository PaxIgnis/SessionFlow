import type { ExternalDropItem } from '@/types/external-drop'
import type { TabGroupColor } from '@/types/session-tree'

export interface Message {
  action: string
  [key: string]: unknown
}

export type ContainerRecoveryStrategy = 'recreate' | 'without-container'
export const CONTAINER_RECOVERY_STALE_ERROR =
  'Missing Firefox containers changed after recovery choices were shown'

// ==============================
// Tab Messages
// ==============================

export interface CloseTabMessage {
  action: 'closeTab'
  tabId: number
  tabUid: UID
}

export interface FocusTabMessage {
  action: 'focusTab'
  tabId: number
  tabUid: UID
  windowId: number
}

export interface OpenTabMessage {
  action: 'openTab'
  tabUid: UID
  windowUid: UID
  url?: string | undefined
  discarded?: boolean | undefined
  active?: boolean | undefined
  deferGroupRestore?: boolean | undefined
  containerRecovery?: ContainerRecoveryStrategy
  containerRecoveryStoreIds?: string[]
}

export interface PinTabsMessage {
  action: 'pinTabs'
  /** Tabs to pin, in the order they should end up. */
  tabUids: UID[]
}

export interface SetTabsContainerMessage {
  action: 'setTabsContainer'
  tabUids: UID[]
  /** Omit to clear the container. */
  cookieStoreId?: string
}

export interface SetTabsGroupMessage {
  action: 'setTabsGroup'
  tabUids: UID[]
  /** Joins the group with this Session Flow UID in the tabs' window. */
  groupUid?: UID
  /** Creates a group with these properties. */
  newGroup?: { title: string; color: TabGroupColor }
  // With neither, the tabs leave their groups.
}

export interface SetTabContainerMessage {
  action: 'setTabContainer'
  tabUid: UID
  /** Omit to clear the container. */
  cookieStoreId?: string
}

export interface CreateContainerMessage {
  action: 'createContainer'
  name: string
  color: string
  icon: string
}

export interface ReloadTabMessage {
  action: 'reloadTab'
  tabId: number
  tabUid: UID
}

export interface UnloadTabMessage {
  action: 'unloadTab'
  tabId: number
  tabUid: UID
}

export interface SaveTabMessage {
  action: 'saveTab'
  tabId: number
  tabUid: UID
}

export interface ToggleCollapseTabMessage {
  action: 'toggleCollapseTab'
  tabUid: UID
}

export interface UnpinTabsMessage {
  action: 'unpinTabs'
  /** Tabs to unpin, last pinned first. */
  tabUids: UID[]
}

export interface UpdateCustomLabelMessage {
  action: 'updateCustomLabel'
  uid: UID
  customLabel?: string
}

// ==============================
// Window Messages
// ==============================

export interface CloseWindowMessage {
  action: 'closeWindow'
  windowId: number
  windowUid: UID
}

export interface FocusWindowMessage {
  action: 'focusWindow'
  windowId: number
}

export interface MoveWindowsMessage {
  action: 'moveWindows'
  windowUIDs: UID[]
  targetIndex: number
  copy: boolean
}

export interface MoveTreeItemsMessage {
  action: 'moveTreeItems'
  itemUIDs: UID[]
  targetIndex: number
  parentUid?: UID
  targetWindowUid?: UID
  copy: boolean
  includeDescendants?: boolean
  /** With copy: open each copied tab whose original is open. */
  matchCopiedTabStates?: boolean
}

export interface MoveFirefoxNativeTabsMessage {
  action: 'moveFirefoxNativeTabs'
  firefoxTabIds: number[]
  targetIndex: number
  parentUid?: UID
  targetWindowUid: UID
}

export interface ImportExternalUrlsMessage {
  action: 'importExternalUrls'
  items: ExternalDropItem[]
  targetIndex: number
  parentUid?: UID
  targetWindowUid?: UID
}

export interface DuplicateTreeItemsMessage {
  action: 'duplicateTreeItems'
  itemUIDs: UID[]
  includeDescendants?: boolean
}

export interface DeleteTreeItemsMessage {
  action: 'deleteTreeItems'
  itemUIDs: UID[]
}

export interface TreeItemIndentIncreaseMessage {
  action: 'treeItemIndentIncrease'
  itemUIDs: UID[]
}

export interface TreeItemIndentDecreaseMessage {
  action: 'treeItemIndentDecrease'
  itemUIDs: UID[]
}

export interface OpenWindowMessage {
  action: 'openWindow'
  windowUid: UID
  containerRecovery?: ContainerRecoveryStrategy
  containerRecoveryStoreIds?: string[]
}

export interface OpenWindowsInSameLocationUpdatedMessage {
  action: 'openWindowsInSameLocationUpdated'
}

export interface RegisterSessionTreeWindowMessage {
  action: 'registerSessionTreeWindow'
  windowId: number
}

export interface SaveAndRemoveWindowMessage {
  action: 'saveWindow'
  windowId: number
  windowUid: UID
}

export interface ToggleCollapseWindowMessage {
  action: 'toggleCollapseWindow'
  windowUid: UID
}

export interface UpdateWindowTitleMessage {
  action: 'updateWindowTitle'
  windowUid: UID
  newTitle: string
}

// ==============================
// Note Messages
// ==============================

export interface CreateNoteMessage {
  action: 'createNote'
  parentUid?: UID
  index?: number
  text?: string
}

export interface RemoveNoteMessage {
  action: 'removeNote'
  noteUid: UID
}

export interface ToggleCollapseNoteMessage {
  action: 'toggleCollapseNote'
  noteUid: UID
}

export interface UpdateNoteTextMessage {
  action: 'updateNoteText'
  noteUid: UID
  text: string
}

// ==============================
// Separator Messages
// ==============================

export interface CreateSeparatorMessage {
  action: 'createSeparator'
  parentUid?: UID
  index?: number
}

export interface RemoveSeparatorMessage {
  action: 'removeSeparator'
  separatorUid: UID
}

export interface CreateSeparatorBelowMessage {
  action: 'createSeparatorBelow'
  separatorUid: UID
}

// ==============================
// Debug Messages
// ==============================

export interface PrintSessionTreeMessage {
  action: 'printSessionTree'
}

// ==============================
// Tree Messages
// ==============================

export interface DeselectAllItemsMessage {
  action: 'deselectAllItems'
}

export type SessionTreeMessage =
  | CloseTabMessage
  | CreateContainerMessage
  | CloseWindowMessage
  | CreateSeparatorMessage
  | CreateSeparatorBelowMessage
  | CreateNoteMessage
  | DeselectAllItemsMessage
  | DeleteTreeItemsMessage
  | DuplicateTreeItemsMessage
  | FocusTabMessage
  | FocusWindowMessage
  | ImportExternalUrlsMessage
  | MoveFirefoxNativeTabsMessage
  | MoveTreeItemsMessage
  | MoveWindowsMessage
  | OpenTabMessage
  | OpenWindowMessage
  | OpenWindowsInSameLocationUpdatedMessage
  | RegisterSessionTreeWindowMessage
  | PinTabsMessage
  | PrintSessionTreeMessage
  | ReloadTabMessage
  | RemoveNoteMessage
  | RemoveSeparatorMessage
  | SaveAndRemoveWindowMessage
  | SaveTabMessage
  | SetTabsContainerMessage
  | SetTabsGroupMessage
  | TreeItemIndentDecreaseMessage
  | TreeItemIndentIncreaseMessage
  | ToggleCollapseTabMessage
  | ToggleCollapseNoteMessage
  | ToggleCollapseWindowMessage
  | UnloadTabMessage
  | UnpinTabsMessage
  | UpdateCustomLabelMessage
  | UpdateNoteTextMessage
  | UpdateWindowTitleMessage
