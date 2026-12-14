import type {
  Note,
  Separator,
  Tab,
  TabGroupMetadata,
  Window,
} from '@/types/session-tree'

export const SESSION_SNAPSHOT_SCHEMA_VERSION = 1 as const

export type SessionSnapshotTrigger =
  | 'periodic'
  | 'startup'
  | 'before-restore'
  | 'manual'
  | 'import'

export interface SessionSnapshotCounts {
  windows: number
  tabs: number
  notes: number
  separators: number
}

export type SessionSnapshotImportSource =
  | 'session-flow'
  | 'tabs-outliner'
  | 'session-buddy'
  | 'tab-session-manager'
  | 'simple-tab-groups'
  | 'onetab'
  | 'tab-stash'

export const SESSION_SNAPSHOT_IMPORT_SOURCE_LABELS: Record<
  SessionSnapshotImportSource,
  string
> = {
  'session-flow': 'Session Flow',
  'tabs-outliner': 'Tabs Outliner',
  'session-buddy': 'Session Buddy',
  'tab-session-manager': 'Tab Session Manager',
  'simple-tab-groups': 'Simple Tab Groups',
  onetab: 'OneTab',
  'tab-stash': 'Tab Stash',
}

export const SESSION_SNAPSHOT_IMPORT_SOURCE_FILE_TYPES: Record<
  SessionSnapshotImportSource,
  string
> = {
  'session-flow': '.json',
  'tabs-outliner': '.json, .mhtml, .html',
  'session-buddy': '.json',
  'tab-session-manager': '.json',
  'simple-tab-groups': '.json',
  onetab: '.txt, .html',
  'tab-stash': '.md',
}

export interface SessionSnapshotImportWarning {
  code:
    | 'nested-windows'
    | 'empty-windows'
    | 'groups-as-notes'
    | 'tabs-without-window'
    | 'separator-children'
    | 'browser-specific-urls'
    | 'unsupported-appearance'
    | 'collections-as-notes'
    | 'history-not-imported'
    | 'tab-group-metadata'
    | 'window-presentation'
    | 'sessions-as-notes'
    | 'containers-not-imported'
    | 'invalid-parent-links'
    | 'tab-order'
    | 'groups-as-windows'
    | 'pinned-tabs-window'
    | 'dates-not-imported'
  count: number
  message: string
}

export interface SessionSnapshotImportSummary {
  source: SessionSnapshotImportSource
  sourceCreatedAt?: number
  counts: SessionSnapshotCounts
  warnings: SessionSnapshotImportWarning[]
}

export interface ParsedSessionSnapshotImport {
  payload: SessionSnapshotPayload
  summary: SessionSnapshotImportSummary
}

export interface SessionSnapshotImportResult extends SessionSnapshotMetadata {
  importSummary: SessionSnapshotImportSummary
}

export interface SessionSnapshotMetadata {
  id: string
  schemaVersion: typeof SESSION_SNAPSHOT_SCHEMA_VERSION
  createdAt: number
  trigger: SessionSnapshotTrigger
  protected: boolean
  digest: string
  sizeBytes: number
  counts: SessionSnapshotCounts
  containsPrivateWindows: boolean
  available: boolean
  importSummary?: SessionSnapshotImportSummary
}

export type SnapshotTabGroupMetadata = Omit<TabGroupMetadata, 'id'>

export type SnapshotTab = Omit<
  Tab,
  'id' | 'active' | 'selected' | 'loadingStatus' | 'isVisible' | 'tabGroup'
> & {
  tabGroup?: SnapshotTabGroupMetadata
}

export type SnapshotNote = Omit<Note, 'selected' | 'isVisible'>
export type SnapshotSeparator = Omit<Separator, 'selected' | 'isVisible'>
export type SnapshotWindowChild = SnapshotTab | SnapshotNote | SnapshotSeparator

export type SnapshotWindow = Omit<
  Window,
  'id' | 'active' | 'activeTabId' | 'selected' | 'children' | 'isVisible'
> & {
  children: SnapshotWindowChild[]
}

export type SnapshotTopLevelItem =
  | SnapshotWindow
  | SnapshotNote
  | SnapshotSeparator
export type SnapshotTreeItem = SnapshotTopLevelItem | SnapshotWindowChild

export interface SessionSnapshotPayload {
  schemaVersion: typeof SESSION_SNAPSHOT_SCHEMA_VERSION
  items: SnapshotTopLevelItem[]
}

export interface SessionSnapshotExport {
  format: 'session-flow-snapshot'
  schemaVersion: typeof SESSION_SNAPSHOT_SCHEMA_VERSION
  metadata: SessionSnapshotMetadata
  payload: SessionSnapshotPayload
}

export type SessionSnapshotRestoreMode = 'all' | 'selected'

/** missing: only domains with no cached icon. all: every domain, again. */
export type SessionSnapshotFaviconFetchMode = 'missing' | 'all'

export interface SessionSnapshotFaviconFetch {
  snapshotId: string
  mode: SessionSnapshotFaviconFetchMode
}

export interface SessionSnapshotFaviconFetchResult {
  /** Domains the fetch tried. */
  requested: number
  /** Domains whose cached icon was added or replaced. */
  updated: number
}

export type SessionSnapshotRequest =
  | { action: 'listSessionSnapshots' }
  | { action: 'getSessionSnapshot'; snapshotId: string }
  | { action: 'createSessionSnapshot' }
  | { action: 'importSessionSnapshot'; json: string }
  | {
      action: 'setSessionSnapshotProtected'
      snapshotId: string
      protected: boolean
    }
  | { action: 'deleteSessionSnapshot'; snapshotId: string }
  | { action: 'clearSessionSnapshots' }
  | { action: 'applySessionSnapshotRetention' }
  | { action: 'getSessionSnapshotExport'; snapshotId: string }
  | {
      action: 'fetchSessionSnapshotFavicons'
      snapshotId: string
      mode: SessionSnapshotFaviconFetchMode
    }
  | {
      action: 'getSessionSnapshotRestoreSummary'
      snapshotId: string
      mode: SessionSnapshotRestoreMode
      selectedUids: UID[]
    }
  | {
      action: 'restoreSessionSnapshot'
      snapshotId: string
      mode: SessionSnapshotRestoreMode
      selectedUids: UID[]
      allowWithoutSafetySnapshot: boolean
    }

export interface SessionSnapshotListResult {
  snapshots: SessionSnapshotMetadata[]
  totalBytes: number
  activeTreeEmpty: boolean
  /** Favicon fetches still running, so a reloaded page can follow them. */
  faviconFetches: SessionSnapshotFaviconFetch[]
}

export interface SessionSnapshotRecord {
  metadata: SessionSnapshotMetadata
  payload: SessionSnapshotPayload
}

export type SessionSnapshotResponse<T = unknown> =
  | { ok: true; data: T }
  | {
      ok: false
      error: string
      code?: 'safety-snapshot-failed' | 'favicon-permission-missing'
    }
