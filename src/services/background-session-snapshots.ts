import { i18n } from '@/services/i18n'
import { Tree } from '@/services/background-tree'
import { Favicons, type FaviconService } from '@/services/favicons'
import {
  captureSessionSnapshot,
  exportValidatedSessionSnapshot,
  describeSessionSnapshot,
  snapshotFaviconUrls,
} from '@/services/session-snapshot-codec'
import {
  IndexedDbSessionSnapshotRepository,
  type SessionSnapshotRepository,
} from '@/services/session-snapshot-repository'
import { parseSessionSnapshotImport } from '@/services/session-snapshot-import'
import {
  snapshotIdsToRetain,
  snapshotRetentionPolicy,
} from '@/services/session-snapshot-retention'
import { projectSnapshotForRestore } from '@/services/session-snapshot-restore'
import { Settings } from '@/services/settings'
import type {
  SessionSnapshotCounts,
  SessionSnapshotExport,
  SessionSnapshotFaviconFetchMode,
  SessionSnapshotFaviconFetchResult,
  SessionSnapshotImportResult,
  SessionSnapshotListResult,
  SessionSnapshotMetadata,
  SessionSnapshotPayload,
  SessionSnapshotRecord,
  SessionSnapshotRestoreMode,
  SessionSnapshotRequest,
  SessionSnapshotResponse,
  SessionSnapshotTrigger,
} from '@/types/session-snapshots'
import { SESSION_SNAPSHOT_SCHEMA_VERSION } from '@/types/session-snapshots'
import type { TopLevelTreeItem } from '@/types/session-tree'

export const SNAPSHOT_ALARM_NAME = 'session-flow-periodic-snapshot'

interface SessionSnapshotServiceOptions {
  repository: SessionSnapshotRepository
  getTreeItems: () => readonly TopLevelTreeItem[]
  now?: () => number
  createId?: () => string
  persistRestoreItems?: (
    restoredItems: TopLevelTreeItem[],
    expectedCurrentItems: readonly TopLevelTreeItem[],
  ) => Promise<void>
  favicons?: SnapshotFaviconService
}

type SnapshotFaviconService = Pick<
  FaviconService,
  'init' | 'hasFetchPermissions' | 'refreshFavicons' | 'summarizeFaviconDomains'
>

interface RestoreOptions {
  snapshotId: string
  mode: SessionSnapshotRestoreMode
  selectedUids: UID[]
  allowWithoutSafetySnapshot: boolean
}

export class SessionSnapshotService {
  private static readonly MAX_RESTORE_COMMIT_ATTEMPTS = 3
  private operationQueue = Promise.resolve()
  private treeInitialized = false
  private pruneRetryPending = false
  private readonly treeInitializedPromise: Promise<void>
  private resolveTreeInitialized!: () => void
  private alarmListenerRegistered = false
  private runtimeListenerRegistered = false
  private initialized = false
  // Requests that arrive before initialize() finishes wait on this.
  private initialization: Promise<void> = Promise.resolve()
  private resolveInitialization: (() => void) | undefined
  private readonly repository: SessionSnapshotRepository
  private readonly getTreeItems: () => readonly TopLevelTreeItem[]
  private readonly now: () => number
  private readonly createId: () => string
  private readonly persistRestoreItems: (
    restoredItems: TopLevelTreeItem[],
    expectedCurrentItems: readonly TopLevelTreeItem[],
  ) => Promise<void>
  private readonly favicons: SnapshotFaviconService
  // One running fetch per snapshot. A page reloaded mid-fetch, or a second
  // settings tab, joins it instead of fetching every site again.
  private readonly faviconFetches = new Map<
    string,
    {
      mode: SessionSnapshotFaviconFetchMode
      result: Promise<SessionSnapshotFaviconFetchResult>
    }
  >()

  constructor(options: SessionSnapshotServiceOptions) {
    this.treeInitializedPromise = new Promise<void>((resolve) => {
      this.resolveTreeInitialized = resolve
    })
    this.repository = options.repository
    this.getTreeItems = options.getTreeItems
    this.now = options.now ?? Date.now
    this.createId = options.createId ?? (() => crypto.randomUUID())
    this.persistRestoreItems =
      options.persistRestoreItems ??
      ((restoredItems, expectedCurrentItems) =>
        Tree.appendTreeItemsAfterPersist(restoredItems, expectedCurrentItems))
    this.favicons = options.favicons ?? Favicons
  }

  /**
   * Answers snapshot requests from the moment the background starts. Without
   * a listener, a request sent while startup is still loading settings (such
   * as from an options page Firefox restored) resolves with no response.
   * Requests wait until initialize() finishes.
   */
  listenForRequests(): void {
    if (this.runtimeListenerRegistered) return
    if (!this.initialized && !this.resolveInitialization) {
      this.initialization = new Promise<void>((resolve) => {
        this.resolveInitialization = resolve
      })
    }
    browser.runtime.onMessage.addListener(this.handleRuntimeMessage)
    this.runtimeListenerRegistered = true
  }

  async initialize(): Promise<void> {
    try {
      this.listenForRequests()
      if (!this.alarmListenerRegistered) {
        browser.alarms.onAlarm.addListener(this.handleAlarm)
        this.alarmListenerRegistered = true
      }
      await this.repository.initialize()
      await this.rescheduleAlarm()
    } finally {
      // Release waiting requests even when startup failed; each one then
      // reports its own error.
      this.initialized = true
      this.resolveInitialization?.()
      this.resolveInitialization = undefined
    }
  }

  async handleSettingsUpdated(): Promise<void> {
    await this.rescheduleAlarm()
    await this.applyRetention()
  }

  /** Prunes immediately, so a tighter retention policy takes effect now. */
  applyRetention(): Promise<void> {
    return this.serialize(async () => {
      this.pruneRetryPending = true
      await this.retryPendingPrune()
    })
  }

  markTreeInitialized(): void {
    if (this.treeInitialized) return
    this.treeInitialized = true
    this.resolveTreeInitialized()
  }

  capture(
    trigger: SessionSnapshotTrigger,
    sourceItems: readonly TopLevelTreeItem[] = this.getTreeItems(),
  ): Promise<SessionSnapshotMetadata | undefined> {
    return this.serialize(() => this.captureNow(trigger, sourceItems))
  }

  async listMetadata(): Promise<SessionSnapshotMetadata[]> {
    return this.repository.listMetadata()
  }

  readonly handleRuntimeMessage = (
    message: unknown,
  ): Promise<SessionSnapshotResponse> | undefined => {
    // Only claim responses for snapshot requests. An async listener would also
    // claim onboarding messages, resolving them before their settings are saved.
    if (!isSnapshotRequest(message)) return undefined
    return this.handleSnapshotRequest(message)
  }

  private async handleSnapshotRequest(
    message: SessionSnapshotRequest,
  ): Promise<SessionSnapshotResponse> {
    try {
      await this.initialization
      if (message.action === 'listSessionSnapshots') {
        return { ok: true, data: await this.list() }
      }
      if (message.action === 'getSessionSnapshot') {
        return { ok: true, data: await this.get(message.snapshotId) }
      }
      if (message.action === 'createSessionSnapshot') {
        return { ok: true, data: await this.capture('manual') }
      }
      if (message.action === 'importSessionSnapshot') {
        return { ok: true, data: await this.importSnapshot(message.json) }
      }
      if (message.action === 'setSessionSnapshotProtected') {
        await this.setProtected(message.snapshotId, message.protected)
        return { ok: true, data: {} }
      }
      if (message.action === 'deleteSessionSnapshot') {
        await this.delete(message.snapshotId)
        return { ok: true, data: {} }
      }
      if (message.action === 'clearSessionSnapshots') {
        await this.clear()
        return { ok: true, data: {} }
      }
      if (message.action === 'applySessionSnapshotRetention') {
        // The settings page saved the policy just before asking; read it
        // rather than racing the settingsUpdated message that reloads it.
        await Settings.loadSettingsFromStorage()
        await this.applyRetention()
        return { ok: true, data: {} }
      }
      if (message.action === 'getSessionSnapshotExport') {
        return {
          ok: true,
          data: await this.exportSnapshot(message.snapshotId),
        }
      }
      if (message.action === 'fetchSessionSnapshotFavicons') {
        return {
          ok: true,
          data: await this.fetchFavicons(message.snapshotId, message.mode),
        }
      }
      if (message.action === 'getSessionSnapshotRestoreSummary') {
        return { ok: true, data: await this.restoreSummary(message) }
      }
      return { ok: true, data: await this.restore(message) }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        code:
          error instanceof SafetySnapshotError
            ? 'safety-snapshot-failed'
            : error instanceof FaviconPermissionError
              ? 'favicon-permission-missing'
              : undefined,
      }
    }
  }

  async capturePersistedStartupTree(): Promise<
    SessionSnapshotMetadata | undefined
  > {
    const stored = await browser.storage.local.get('sessionTree')
    if (!Array.isArray(stored.sessionTree)) return undefined
    return this.capture(
      'startup',
      stored.sessionTree as unknown as TopLevelTreeItem[],
    )
  }

  async list(): Promise<SessionSnapshotListResult> {
    return {
      snapshots: await this.repository.listMetadata(),
      totalBytes: await this.repository.approximateBytes(),
      activeTreeEmpty: this.getTreeItems().length === 0,
      faviconFetches: Array.from(
        this.faviconFetches,
        ([snapshotId, { mode }]) => ({ snapshotId, mode }),
      ),
    }
  }

  async get(id: string): Promise<SessionSnapshotRecord> {
    return this.repository.get(id)
  }

  setProtected(id: string, value: boolean): Promise<void> {
    return this.serialize(async () => {
      await this.repository.setProtected(id, value)
      this.pruneRetryPending = true
      await this.retryPendingPrune()
    })
  }

  delete(id: string): Promise<void> {
    return this.serialize(() => this.repository.delete(id))
  }

  clear(): Promise<void> {
    return this.serialize(() => this.repository.clear())
  }

  async exportSnapshot(id: string): Promise<SessionSnapshotExport> {
    // The repository validates every payload it reads.
    const record = await this.repository.get(id)
    return exportValidatedSessionSnapshot(record.metadata, record.payload)
  }

  /**
   * Fetches favicons for the domains of one snapshot's tabs into the shared
   * cache. A request for a snapshot whose fetch is already running joins it
   * and gets its result, whatever mode it asked for.
   *
   * Not serialized with the other snapshot operations: it only reads the
   * snapshot, and a slow site must not hold up captures or restores.
   */
  fetchFavicons(
    id: string,
    mode: SessionSnapshotFaviconFetchMode,
  ): Promise<SessionSnapshotFaviconFetchResult> {
    const running = this.faviconFetches.get(id)
    if (running) return running.result

    const result = this.fetchFaviconsNow(id, mode).finally(() => {
      this.faviconFetches.delete(id)
    })
    this.faviconFetches.set(id, { mode, result })
    return result
  }

  private async fetchFaviconsNow(
    id: string,
    mode: SessionSnapshotFaviconFetchMode,
  ): Promise<SessionSnapshotFaviconFetchResult> {
    const includePrivate = Settings.values.cachePrivateTabFavicons
    const record = await this.repository.get(id)
    const urls = snapshotFaviconUrls(record.payload.items, includePrivate)

    await this.favicons.init()
    const summary = this.favicons.summarizeFaviconDomains(urls)
    const requested = mode === 'all' ? summary.domains : summary.missing
    if (requested === 0) return { requested: 0, updated: 0 }
    if (!(await this.favicons.hasFetchPermissions())) {
      throw new FaviconPermissionError()
    }

    // An open tab's icon is what Firefox shows now, so prefer it to a fetch.
    let openTabs: browser.tabs.Tab[] = []
    try {
      openTabs = await browser.tabs.query({})
      if (!includePrivate) openTabs = openTabs.filter((tab) => !tab.incognito)
    } catch (error) {
      console.error('Failed to query open tabs for snapshot favicons', error)
    }

    const updated = await this.favicons.refreshFavicons(
      urls,
      mode === 'all' ? 0 : Number.POSITIVE_INFINITY,
      openTabs,
    )
    if (updated.length > 0) {
      try {
        await browser.runtime.sendMessage({ type: 'FAVICON_CACHE_UPDATED' })
      } catch {
        console.debug('No open Session Tree to receive favicon cache updates')
      }
    }
    return { requested, updated: updated.length }
  }

  importSnapshot(json: string): Promise<SessionSnapshotImportResult> {
    return this.serialize(async () => {
      const { payload, summary } = parseSessionSnapshotImport(json)
      const capture = await describeSessionSnapshot(payload)
      const metadata: SessionSnapshotImportResult = {
        id: this.createId(),
        schemaVersion: payload.schemaVersion,
        createdAt: this.now(),
        trigger: 'import',
        protected: true,
        digest: capture.digest,
        sizeBytes: capture.sizeBytes,
        counts: capture.counts,
        containsPrivateWindows: capture.containsPrivateWindows,
        available: true,
        importSummary: summary,
      }
      await this.repository.create(metadata, payload)
      this.pruneRetryPending = true
      await this.retryPendingPrune()
      return metadata
    })
  }

  restore(options: RestoreOptions): Promise<SessionSnapshotCounts> {
    return this.waitForTreeInitialized().then(() =>
      this.serialize(async () => {
        const record = await this.repository.get(options.snapshotId)
        return this.restoreNow(record.payload, options)
      }),
    )
  }

  /** Appends a whole payload that is not stored as a snapshot, such as a backup's tree. */
  restorePayload(
    payload: SessionSnapshotPayload,
    allowWithoutSafetySnapshot: boolean,
  ): Promise<SessionSnapshotCounts> {
    return this.waitForTreeInitialized().then(() =>
      this.serialize(() =>
        this.restoreNow(payload, {
          mode: 'all',
          selectedUids: [],
          allowWithoutSafetySnapshot,
        }),
      ),
    )
  }

  restorePayloadSummary(
    payload: SessionSnapshotPayload,
  ): SessionSnapshotCounts {
    return projectSnapshotForRestore({
      payload,
      mode: 'all',
      selectedUids: new Set(),
      existingUids: collectUids(this.getTreeItems()),
    }).counts
  }

  /** Every readable snapshot, oldest first. Unreadable ones are left out. */
  exportAll(): Promise<SessionSnapshotExport[]> {
    return this.serialize(async () => {
      const metadata = await this.repository.listMetadata()
      const exported: SessionSnapshotExport[] = []
      for (const item of [...metadata].reverse()) {
        if (!item.available) continue
        try {
          const record = await this.repository.get(item.id)
          exported.push(
            exportValidatedSessionSnapshot(record.metadata, record.payload),
          )
        } catch (error) {
          console.error(`Skipping unreadable snapshot ${item.id}:`, error)
        }
      }
      return exported
    })
  }

  async countNewSnapshots(
    exports: readonly SessionSnapshotExport[],
  ): Promise<number> {
    const existing = new Set(
      (await this.repository.listMetadata()).map((item) => item.id),
    )
    return exports.filter((entry) => !existing.has(entry.metadata.id)).length
  }

  /**
   * Adds snapshots from a backup, keeping their ids, dates and protection.
   * Snapshots already present are skipped, so restoring twice adds nothing.
   */
  importExports(
    exports: readonly SessionSnapshotExport[],
  ): Promise<{ added: number; skipped: number }> {
    return this.serialize(async () => {
      const existing = new Set(
        (await this.repository.listMetadata()).map((item) => item.id),
      )
      let added = 0
      for (const entry of exports) {
        if (existing.has(entry.metadata.id)) continue
        const capture = await describeSessionSnapshot(entry.payload)
        const metadata: SessionSnapshotMetadata = {
          id: entry.metadata.id,
          schemaVersion: SESSION_SNAPSHOT_SCHEMA_VERSION,
          createdAt: entry.metadata.createdAt,
          trigger: entry.metadata.trigger,
          protected: entry.metadata.protected,
          digest: capture.digest,
          sizeBytes: capture.sizeBytes,
          counts: capture.counts,
          containsPrivateWindows: capture.containsPrivateWindows,
          available: true,
          ...(entry.metadata.importSummary
            ? { importSummary: structuredClone(entry.metadata.importSummary) }
            : {}),
        }
        await this.repository.create(metadata, capture.payload)
        existing.add(metadata.id)
        added += 1
      }
      if (added > 0) {
        this.pruneRetryPending = true
        await this.retryPendingPrune()
      }
      return { added, skipped: exports.length - added }
    })
  }

  async restoreSummary(
    options: Omit<RestoreOptions, 'allowWithoutSafetySnapshot'>,
  ): Promise<SessionSnapshotCounts> {
    const record = await this.repository.get(options.snapshotId)
    return projectSnapshotForRestore({
      payload: record.payload,
      mode: options.mode,
      selectedUids: new Set(options.selectedUids),
      existingUids: collectUids(this.getTreeItems()),
    }).counts
  }

  private readonly handleAlarm = (alarm: browser.alarms.Alarm): void => {
    if (
      alarm.name !== SNAPSHOT_ALARM_NAME ||
      !Settings.values.automaticSessionSnapshots
    ) {
      return
    }
    void this.capture('periodic').catch((error) => {
      console.error('Failed to create periodic session snapshot:', error)
    })
  }

  private async rescheduleAlarm(): Promise<void> {
    await browser.alarms.clear(SNAPSHOT_ALARM_NAME)
    if (!Settings.values.automaticSessionSnapshots) return
    await browser.alarms.create(SNAPSHOT_ALARM_NAME, {
      periodInMinutes: snapshotIntervalMinutes(),
    })
  }

  private async captureNow(
    trigger: SessionSnapshotTrigger,
    sourceItems: readonly TopLevelTreeItem[],
  ): Promise<SessionSnapshotMetadata | undefined> {
    const capture = await captureSessionSnapshot(sourceItems, {
      includePrivateWindows:
        Settings.values.includePrivateWindowsInSessionSnapshots,
    })
    const totalItems = Object.values(capture.counts).reduce(
      (total, count) => total + count,
      0,
    )
    if (totalItems === 0) {
      await this.retryPendingPrune()
      return undefined
    }

    const currentMetadata = await this.repository.listMetadata()
    if (
      trigger !== 'manual' &&
      currentMetadata[0]?.available === true &&
      currentMetadata[0].digest === capture.digest
    ) {
      await this.retryPendingPrune(currentMetadata)
      return undefined
    }
    const metadata: SessionSnapshotMetadata = {
      id: this.createId(),
      schemaVersion: 1,
      createdAt: this.now(),
      trigger,
      protected:
        trigger === 'manual' && Settings.values.protectManualSessionSnapshots,
      digest: capture.digest,
      sizeBytes: capture.sizeBytes,
      counts: capture.counts,
      containsPrivateWindows: capture.containsPrivateWindows,
      available: true,
    }
    await this.repository.create(metadata, capture.payload)
    this.pruneRetryPending = true
    await this.retryPendingPrune(
      [...currentMetadata, metadata],
      metadata.createdAt,
    )
    return metadata
  }

  private async restoreNow(
    payload: SessionSnapshotPayload,
    options: Omit<RestoreOptions, 'snapshotId'>,
  ): Promise<SessionSnapshotCounts> {
    const itemsBeforeSafetySnapshot = structuredClone(this.getTreeItems())
    if (itemsBeforeSafetySnapshot.length > 0) {
      try {
        await this.captureNow('before-restore', itemsBeforeSafetySnapshot)
      } catch (error) {
        if (!options.allowWithoutSafetySnapshot) {
          throw new SafetySnapshotError(error)
        }
      }
    }
    for (
      let attempt = 0;
      attempt < SessionSnapshotService.MAX_RESTORE_COMMIT_ATTEMPTS;
      attempt += 1
    ) {
      const currentItems = structuredClone(this.getTreeItems())
      const projection = projectSnapshotForRestore({
        payload,
        mode: options.mode,
        selectedUids: new Set(options.selectedUids),
        existingUids: collectUids(currentItems),
      })
      try {
        await this.persistRestoreItems(projection.items, currentItems)
        return projection.counts
      } catch (error) {
        if (!isTreeChangedDuringPersistError(error)) throw error
      }
    }

    throw new Error(i18n.t('restoreTreeChanged'))
  }

  private async prune(
    metadata?: SessionSnapshotMetadata[],
    now: number = this.now(),
  ): Promise<void> {
    const current = metadata ?? (await this.repository.listMetadata())
    await this.repository.deleteExcept(
      snapshotIdsToRetain(
        current,
        now,
        snapshotRetentionPolicy(Settings.values),
      ),
    )
  }

  private async retryPendingPrune(
    metadata?: SessionSnapshotMetadata[],
    now: number = this.now(),
  ): Promise<void> {
    if (!this.pruneRetryPending) return
    try {
      await this.prune(metadata, now)
      this.pruneRetryPending = false
    } catch (error) {
      console.error('Failed to prune session snapshots; will retry:', error)
    }
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation, operation)
    this.operationQueue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  waitForTreeInitialized(): Promise<void> {
    return this.treeInitialized
      ? Promise.resolve()
      : this.treeInitializedPromise
  }
}

export class SafetySnapshotError extends Error {
  constructor(cause: unknown) {
    super(i18n.t('safetySnapshotFailedDetail', [String(cause)]), { cause })
    this.name = 'SafetySnapshotError'
  }
}

export class FaviconPermissionError extends Error {
  constructor() {
    super(i18n.t('faviconWebsiteAccessRequired'))
    this.name = 'FaviconPermissionError'
  }
}

export const SessionSnapshots = new SessionSnapshotService({
  repository: new IndexedDbSessionSnapshotRepository(),
  getTreeItems: () => Tree.Items,
})

function snapshotIntervalMinutes(): number {
  const value = Settings.values.sessionSnapshotInterval
  const minutes =
    Settings.values.sessionSnapshotIntervalUnit === 'hours' ? value * 60 : value
  return Math.min(Math.max(minutes, 5), 24 * 60)
}

function collectUids(items: readonly TopLevelTreeItem[]): Set<UID> {
  const uids = new Set<UID>()
  for (const item of items) {
    uids.add(item.uid)
    if (item.type !== 0) continue
    for (const child of item.children) {
      uids.add(child.uid)
      if (child.type === 1 && child.tabGroup) uids.add(child.tabGroup.uid)
    }
  }
  return uids
}

function isSnapshotRequest(value: unknown): value is SessionSnapshotRequest {
  if (typeof value !== 'object' || value === null) return false
  const message = value as Record<string, unknown>
  if (
    message.action === 'listSessionSnapshots' ||
    message.action === 'createSessionSnapshot' ||
    message.action === 'clearSessionSnapshots' ||
    message.action === 'applySessionSnapshotRetention'
  ) {
    return true
  }
  if (
    message.action === 'getSessionSnapshot' ||
    message.action === 'deleteSessionSnapshot' ||
    message.action === 'getSessionSnapshotExport'
  ) {
    return typeof message.snapshotId === 'string'
  }
  if (message.action === 'importSessionSnapshot') {
    return typeof message.json === 'string'
  }
  if (message.action === 'fetchSessionSnapshotFavicons') {
    return (
      typeof message.snapshotId === 'string' &&
      (message.mode === 'missing' || message.mode === 'all')
    )
  }
  if (message.action === 'setSessionSnapshotProtected') {
    return (
      typeof message.snapshotId === 'string' &&
      typeof message.protected === 'boolean'
    )
  }
  if (
    message.action === 'getSessionSnapshotRestoreSummary' ||
    message.action === 'restoreSessionSnapshot'
  ) {
    return (
      typeof message.snapshotId === 'string' &&
      (message.mode === 'all' || message.mode === 'selected') &&
      Array.isArray(message.selectedUids) &&
      message.selectedUids.every((uid) => typeof uid === 'string') &&
      (message.action === 'getSessionSnapshotRestoreSummary' ||
        typeof message.allowWithoutSafetySnapshot === 'boolean')
    )
  }
  return false
}

function isTreeChangedDuringPersistError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === 'SessionTreeChangedDuringPersistError'
  )
}
