export const TREE_SHORTCUT_KEYS = [
  'shortcutSearch',
  'shortcutActivate',
  'shortcutCollapse',
  'shortcutClose',
  'shortcutDuplicate',
  'shortcutCut',
  'shortcutCopy',
  'shortcutPaste',
  'shortcutPin',
  'shortcutReload',
  'shortcutUnload',
  'shortcutSave',
  'shortcutEdit',
  'shortcutAddNote',
  'shortcutAddSeparator',
] as const

export type TreeShortcutKey = (typeof TREE_SHORTCUT_KEYS)[number]
export type KeyboardSettings = Record<TreeShortcutKey, string>
export type BrowserShortcutName =
  | 'open-session-tree'
  | 'open-settings'
  | 'shortcutSnapshot'

export interface KeyboardNotification {
  action: 'keyboard-notification'
  message: string
}

export const DEFAULT_TREE_SHORTCUTS: KeyboardSettings = {
  shortcutSearch: 'Ctrl+F',
  shortcutActivate: 'Enter',
  shortcutCollapse: 'Space',
  shortcutClose: '',
  shortcutDuplicate: '',
  shortcutCut: 'Ctrl+X',
  shortcutCopy: 'Ctrl+C',
  shortcutPaste: 'Ctrl+V',
  shortcutPin: '',
  shortcutReload: '',
  shortcutUnload: '',
  shortcutSave: '',
  shortcutEdit: '',
  shortcutAddNote: '',
  shortcutAddSeparator: '',
}
