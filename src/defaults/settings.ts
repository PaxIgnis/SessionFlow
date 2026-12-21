import { Settings } from '../types/settings'
import { DEFAULT_TREE_SHORTCUTS } from '../types/keyboard'
import { defaultContextMenuLayout } from './context-menu'

export const DEFAULT_SETTINGS: Settings = {
  ...DEFAULT_TREE_SHORTCUTS,
  // General
  matchOpenedWindowsWithSavedWindowsOnStartup: true,
  openSessionTreeInSameLocation: true,
  openSessionTreeOnStartup: false,
  restorePreviousSessionOnStartup: false,
  showIndentLinesWithoutChildren: false,
  includeChildrenOfSelectedItemsWhenIndenting: 'always',
  duplicateTreeItemDescendants: 'selected-only',
  duplicatedItemState: 'saved',
  reconnectFirefoxRestoredItems: true,
  sessionTreeWindowDetection: 'popup-only',

  // Context Menu
  contextMenuDeleteDescendants: 'collapsed',
  contextMenuOpenDescendants: 'collapsed',
  contextMenuReloadDescendants: 'collapsed',
  contextMenuUnloadDescendants: 'collapsed',
  contextMenuSaveDescendants: 'collapsed',
  contextMenuPinDescendants: 'collapsed',
  contextMenuWindowItems: defaultContextMenuLayout('window'),
  contextMenuTabItems: defaultContextMenuLayout('tab'),
  contextMenuNoteItems: defaultContextMenuLayout('note'),
  contextMenuSeparatorItems: defaultContextMenuLayout('separator'),
  contextMenuPanelItems: defaultContextMenuLayout('panel'),
  contextMenuHideUnavailableItems: false,

  // Storage
  retainPrivateWindows: false,

  // Snapshots
  automaticSessionSnapshots: true,
  sessionSnapshotInterval: 30,
  sessionSnapshotIntervalUnit: 'minutes',
  protectManualSessionSnapshots: true,
  includePrivateWindowsInSessionSnapshots: false,
  pruneSessionSnapshots: true,
  sessionSnapshotKeepRecentHours: 6,
  sessionSnapshotKeepNewest: 10,
  sessionSnapshotKeepDays: 10,
  sessionSnapshotKeepWeeks: 8,
  sessionSnapshotKeepMonths: 12,
  sessionSnapshotKeepYears: 5,

  // Backup & restore
  backupIncludeFavicons: true,
  automaticBackups: false,
  automaticBackupInterval: 1,
  automaticBackupIntervalUnit: 'days',
  automaticBackupFolder: 'Session Flow',
  automaticBackupKeepCount: 5,

  // Windows
  focusWindowOnOpen: true,
  openWindowsInSameLocation: true,
  openWindowsInSameLocationUpdateInterval: 60,
  openWindowsInSameLocationUpdateIntervalUnit: 'seconds',
  openWindowWithTabsDiscarded: true,
  saveWindowOnClose: false,
  saveWindowOnCloseIfContainsSavedTabs: true,
  saveWindowOnCloseIfPreviouslySaved: true,
  saveWindowOnCloseIfContainsNotes: true,

  // Tabs
  focusTabOnOpen: true,
  saveTabOnClose: false,
  saveTabOnCloseIfPreviouslySaved: true,
  doubleClickOnOpenTab: 'focus',
  doubleClickOnSavedTab: 'open',
  showTabTitleOnHover: true,
  showTabUrlOnHover: true,
  tabGroupInfoOnHover: 'grouped-only',

  // Containers
  containerColorIndicator: 'soft-fade',
  containerFadeSide: 'right',
  containerIconPosition: 'left',

  // Tab Groups
  tabGroupDropBehavior: 'same-group-both-adjacent',
  tabGroupColorIndicator: 'right',
  saveTabsWhenTabGroupDeleted: true,

  // Drag and Drop
  enableDragAndDrop: true,
  enableCopyOnDragAndDrop: true,
  enableDropFromExternalSources: true,
  includeSelectedItemsWithDraggedItem: true,
  includeChildrenOfSelectedItems: 'collapsed',
  allowDropOntoDescendantItems: true,
  tryToMaintainHierarchyOfDraggedItems: true,
  tryToMaintainCollapsedStateOfDraggedItems: true,

  // Clipboard
  clipboardIncludeChildren: 'collapsed',
  pastedCopyState: 'saved',
  pasteTabsIntoWindowPosition: 'bottom',
  copyToSystemClipboard: false,
  systemClipboardFormat: 'url',
  systemClipboardKeepHierarchy: true,
  pasteFromSystemClipboard: false,

  // Favicons
  cachePrivateTabFavicons: false,
  fetchMissingFaviconsOnStartup: false,
  refreshFaviconsAfterPeriodOfTime: false,
  refreshFaviconsAfterPeriodOfTimeValue: 7,
  refreshFaviconsAfterPeriodOfTimeUnit: 'days',
  faviconRefreshTiming: 'startup-only',
  dimUnloadedAndSavedFavicons: true,
}
