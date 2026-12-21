import { i18n } from '@/services/i18n'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { CONTEXT_MENU_LAYOUT_KEYS } from '@/defaults/context-menu'
import { normalizeContextMenuLayout } from '@/services/context-menu-layout'
import { isValidShortcut } from '@/services/keyboard-shortcuts'
import { Settings as SettingsValues } from '@/services/settings'
import { TREE_SHORTCUT_KEYS } from '@/types/keyboard'
import {
  ONBOARDING_STORAGE_KEY,
  ONBOARDING_VERSION,
  type OnboardingRecord,
} from '@/types/onboarding'
import {
  Settings,
  SETTINGS_TYPES,
  type SettingsSaveOptions,
} from '@/types/settings'

export interface SettingsSectionPosition {
  id: string
  offsetTop: number
}

export const NUMERIC_SETTING_BOUNDS: Partial<
  Record<keyof Settings, { min: number; max: number }>
> = {
  openWindowsInSameLocationUpdateInterval: { min: 1, max: 3600 },
  refreshFaviconsAfterPeriodOfTimeValue: { min: 1, max: 999 },
  sessionSnapshotKeepRecentHours: { min: 0, max: 168 },
  sessionSnapshotKeepNewest: { min: 1, max: 1000 },
  sessionSnapshotKeepDays: { min: 0, max: 365 },
  sessionSnapshotKeepWeeks: { min: 0, max: 520 },
  sessionSnapshotKeepMonths: { min: 0, max: 240 },
  sessionSnapshotKeepYears: { min: 0, max: 100 },
  automaticBackupInterval: { min: 1, max: 999 },
  automaticBackupKeepCount: { min: 1, max: 50 },
}
const FAVICON_PERMISSION_ORIGINS = new Set(['http://*/*', 'https://*/*'])
const PERMISSIONS_REMOVED_MESSAGE = 'permissionsRemoved'
const permissionListenerApis = new WeakSet<object>()

type InvalidSettingReporter = (key: string, error: Error) => void

const CONTEXT_MENU_KIND_BY_LAYOUT_KEY = new Map(
  Object.entries(CONTEXT_MENU_LAYOUT_KEYS).map(([kind, key]) => [
    key as string,
    kind as keyof typeof CONTEXT_MENU_LAYOUT_KEYS,
  ]),
)

let lastSynchronizedSettings = structuredClone(DEFAULT_SETTINGS)
let settingsUpdateQueue = Promise.resolve()
let settingsWriteQueue: Promise<unknown> = Promise.resolve()

function validateSettingValue<K extends keyof Settings>(
  key: K,
  value: unknown,
): Settings[K] {
  const contextMenuKind = CONTEXT_MENU_KIND_BY_LAYOUT_KEY.get(key)
  if (contextMenuKind) {
    return normalizeContextMenuLayout(contextMenuKind, value) as Settings[K]
  }
  if (key.startsWith('shortcut') && !isValidShortcut(value)) {
    throw new Error(`Invalid keyboard shortcut for ${key}`)
  }
  if (key in SETTINGS_TYPES) {
    const allowedValues: readonly string[] =
      SETTINGS_TYPES[key as keyof typeof SETTINGS_TYPES]
    if (typeof value !== 'string' || !allowedValues.includes(value)) {
      throw new Error(
        `Invalid value for ${String(key)}: ${String(
          value,
        )}. Expected one of: ${allowedValues.join(', ')}`,
      )
    }
    return value as Settings[K]
  }

  const defaultValue = DEFAULT_SETTINGS[key]
  if (typeof value !== typeof defaultValue) {
    throw new Error(
      `Invalid type for ${String(key)}: expected ${typeof defaultValue}, got ${typeof value}`,
    )
  }

  if (typeof defaultValue === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(
        `Invalid finite number for ${String(key)}: ${String(value)}`,
      )
    }
    const bounds = NUMERIC_SETTING_BOUNDS[key]
    if (bounds) {
      return Math.min(Math.max(value, bounds.min), bounds.max) as Settings[K]
    }
  }

  return value as Settings[K]
}

export function normalizeSettings(
  value: unknown,
  reportInvalid?: InvalidSettingReporter,
): Settings {
  const normalized = structuredClone(DEFAULT_SETTINGS)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return normalized
  }

  // Preserve private-data preferences on installations predating onboarding.
  // A missing settings object uses the opt-in defaults for new users.
  if (!('retainPrivateWindows' in value)) {
    normalized.retainPrivateWindows = true
    normalized.includePrivateWindowsInSessionSnapshots = true
    normalized.cachePrivateTabFavicons = true
  }

  for (const [key, candidate] of Object.entries(value)) {
    if (!(key in DEFAULT_SETTINGS)) {
      reportInvalid?.(key, new Error(`Invalid settings key: ${key}`))
      continue
    }
    try {
      const typedKey = key as keyof Settings
      normalized[typedKey] = validateSettingValue(typedKey, candidate) as never
    } catch (error) {
      reportInvalid?.(
        key,
        error instanceof Error ? error : new Error(String(error)),
      )
    }
  }
  clearClashingNewShortcutDefaults(normalized, value)
  normalized.sessionSnapshotInterval = Math.min(
    Math.max(
      normalized.sessionSnapshotInterval,
      normalized.sessionSnapshotIntervalUnit === 'hours' ? 1 : 5,
    ),
    normalized.sessionSnapshotIntervalUnit === 'hours' ? 24 : 1440,
  )
  return normalized
}

/**
 * A shortcut added in an update starts with its default key, unless the user
 * already gave that key to another tree shortcut: theirs keeps it.
 */
function clearClashingNewShortcutDefaults(
  normalized: Settings,
  stored: object,
): void {
  const userKeys = new Set(
    TREE_SHORTCUT_KEYS.filter((key) => key in stored).map(
      (key) => normalized[key],
    ),
  )
  userKeys.delete('')
  for (const key of TREE_SHORTCUT_KEYS) {
    if (!(key in stored) && userKeys.has(normalized[key])) normalized[key] = ''
  }
}

/**
 * Whether two values of a setting are the same. List settings are compared by
 * content: each read and normalization produces new arrays.
 */
function sameSettingValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (!Array.isArray(left) || !Array.isArray(right)) return false
  return JSON.stringify(left) === JSON.stringify(right)
}

function replaceSettingsValues(settings: Settings): void {
  Object.assign(SettingsValues.values, settings)
}

/**
 * Applies a settings snapshot without discarding edits made while the write
 * that produced it was in flight. `saveSettingsToStorage` awaits storage
 * twice, so a second change — arrow-keying along a row of options, say —
 * would otherwise be overwritten by the first change's stale snapshot.
 */
function applySettingsPreservingLiveEdits(
  settings: Settings,
  snapshotAtStart: Settings,
): void {
  const live = toRaw(SettingsValues.values)
  const next = { ...settings } as Record<keyof Settings, unknown>
  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>) {
    if (!sameSettingValue(live[key], snapshotAtStart[key])) {
      next[key] = live[key]
    }
  }
  Object.assign(SettingsValues.values, next)
}

interface RemovedPermissions {
  origins?: string[]
  permissions?: string[]
}

function removesFaviconAccess(removed: RemovedPermissions): boolean {
  return !!removed.origins?.some((origin) =>
    FAVICON_PERMISSION_ORIGINS.has(origin),
  )
}

type ClipboardSetting = 'copyToSystemClipboard' | 'pasteFromSystemClipboard'

/** Each optional clipboard permission and the setting that needs it. */
const CLIPBOARD_PERMISSION_SETTINGS: Record<string, ClipboardSetting> = {
  clipboardRead: 'pasteFromSystemClipboard',
  clipboardWrite: 'copyToSystemClipboard',
}

function removedClipboardSettings(
  removed: RemovedPermissions,
): ClipboardSetting[] {
  return (removed.permissions ?? []).flatMap((permission) =>
    Object.hasOwn(CLIPBOARD_PERMISSION_SETTINGS, permission)
      ? [CLIPBOARD_PERMISSION_SETTINGS[permission]]
      : [],
  )
}

/** Turns off the settings that need a permission Firefox no longer grants. */
function disableSettingsForRemovedPermissions(
  removed: RemovedPermissions,
): void {
  if (removesFaviconAccess(removed)) {
    SettingsValues.values.fetchMissingFaviconsOnStartup = false
    SettingsValues.values.refreshFaviconsAfterPeriodOfTime = false
  }
  for (const setting of removedClipboardSettings(removed)) {
    SettingsValues.values[setting] = false
  }
}

function contextualError(message: string, error: unknown): Error {
  return new Error(`${message}: ${String(error)}`)
}

function settingsPatch(
  current: Settings,
  baseline: Settings,
): Partial<Settings> {
  const patch: Partial<Settings> = {}
  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>) {
    if (!sameSettingValue(current[key], baseline[key])) {
      ;(patch as Record<keyof Settings, Settings[keyof Settings]>)[key] =
        current[key]
    }
  }
  return patch
}

/**
 * Loads the settings from the browser storage and adds them to the global Settings object.
 *
 * @returns a Promise that resolves when the settings have been loaded
 */
export async function loadSettingsFromStorage(): Promise<void> {
  let settingsFromStorage: Record<string, unknown>
  let migrateImplicitLegacyPreferences = false
  try {
    settingsFromStorage = await browser.storage.local.get('settings')
    if (settingsFromStorage.settings === undefined) {
      const legacy = await browser.storage.local.get([
        'sessionTree',
        ONBOARDING_STORAGE_KEY,
      ])
      const onboarding = legacy[ONBOARDING_STORAGE_KEY] as
        | OnboardingRecord
        | undefined
      const hasExistingTree =
        Array.isArray(legacy.sessionTree) && legacy.sessionTree.length > 0
      const hasLegacyIntroduction =
        onboarding?.status === 'pending' || onboarding?.status === 'completed'
      migrateImplicitLegacyPreferences =
        onboarding?.version !== ONBOARDING_VERSION &&
        (hasExistingTree || hasLegacyIntroduction)
    }
  } catch (error) {
    throw contextualError('Failed to read settings from storage', error)
  }
  const normalized = normalizeSettings(
    migrateImplicitLegacyPreferences ? {} : settingsFromStorage.settings,
    (key, error) => {
      if (!(key in DEFAULT_SETTINGS)) {
        console.error(`Invalid settings key: ${key}`)
      } else {
        console.error(`Error validating settings ${key}:`, error)
      }
    },
  )
  replaceSettingsValues(normalized)
  if (migrateImplicitLegacyPreferences) {
    // Older users could keep all defaults without ever writing settings.
    // Persist that legacy policy before a replay marks the new introduction.
    lastSynchronizedSettings = structuredClone(DEFAULT_SETTINGS)
    await saveSettingsToStorage({ broadcast: false })
    return
  }
  lastSynchronizedSettings = structuredClone(normalized)
}

/**
 * Saves the settings from the global Settings object to the browser storage.
 * And send out a message that settings in local storage have been updated.
 *
 * Writes are serialized: each one reads, merges and rewrites the whole
 * settings object, so two overlapping writes would both merge onto the same
 * pre-write snapshot and the last to land would drop the other's change.
 * Queueing also means each write snapshots the live values when it actually
 * runs rather than when it was requested.
 *
 * @returns a Promise that resolves when the settings have been saved
 */
export function saveSettingsToStorage(
  options: SettingsSaveOptions = {},
): Promise<void> {
  const write = settingsWriteQueue.then(
    () => writeSettingsToStorage(options),
    () => writeSettingsToStorage(options),
  )
  // The queue itself must survive a failed write, while callers still see it.
  settingsWriteQueue = write.catch(() => undefined)
  return write
}

async function writeSettingsToStorage(
  options: SettingsSaveOptions,
): Promise<void> {
  const previous = structuredClone(lastSynchronizedSettings)
  const current = normalizeSettings(toRaw(SettingsValues.values))
  const patch = settingsPatch(current, previous)

  let stored: Record<string, unknown>
  try {
    stored = await browser.storage.local.get('settings')
  } catch (error) {
    applySettingsPreservingLiveEdits(previous, current)
    throw contextualError(i18n.t('settingsLatestReadFailed'), error)
  }
  const latest = normalizeSettings(stored.settings)
  const merged = normalizeSettings({ ...latest, ...patch })

  try {
    await browser.storage.local.set({ settings: merged })
  } catch (error) {
    applySettingsPreservingLiveEdits(previous, current)
    throw contextualError(i18n.t('settingsWriteFailed'), error)
  }

  applySettingsPreservingLiveEdits(merged, current)
  lastSynchronizedSettings = structuredClone(merged)
  if (options.broadcast === false) return
  try {
    await browser.runtime.sendMessage({ type: 'settingsUpdated' })
  } catch (error) {
    throw contextualError(i18n.t('settingsBroadcastFailed'), error)
  }
}

export function setupSettingsUpdatedListener(
  onSettingsUpdated?: () => void | Promise<void>,
): void {
  // receives the settings updated message
  browser.runtime.onMessage.addListener((message) => {
    if (
      message.type !== 'settingsUpdated' &&
      message.type !== PERMISSIONS_REMOVED_MESSAGE
    ) {
      return
    }

    settingsUpdateQueue = settingsUpdateQueue.then(async () => {
      if (message.type === 'settingsUpdated') {
        try {
          await loadSettingsFromStorage()
        } catch (error) {
          console.error('Failed to load settings from storage:', error)
          return
        }
      } else {
        disableSettingsForRemovedPermissions(message.removed ?? {})
      }

      try {
        await onSettingsUpdated?.()
      } catch (error) {
        console.error('Failed to apply settings update:', error)
      }
    })
  })
}

/**
 * Turns settings off when the user takes away the permission they need, in
 * this context and every open page.
 */
export function setupPermissionRemovalListener(
  onPermissionRemoved?: () => void | Promise<void>,
): void {
  const permissions = browser.permissions as typeof browser.permissions & {
    onRemoved?: {
      addListener: (listener: (removed: RemovedPermissions) => void) => void
    }
  }
  if (!permissions.onRemoved || permissionListenerApis.has(permissions)) return
  permissionListenerApis.add(permissions)

  permissions.onRemoved.addListener((removed) => {
    if (
      !removesFaviconAccess(removed) &&
      removedClipboardSettings(removed).length === 0
    ) {
      return
    }
    settingsUpdateQueue = settingsUpdateQueue.then(async () => {
      disableSettingsForRemovedPermissions(removed)
      void browser.runtime
        .sendMessage({ type: PERMISSIONS_REMOVED_MESSAGE, removed })
        .catch((error) => {
          console.error('Failed to broadcast permission removal:', error)
        })
      try {
        await saveSettingsToStorage()
      } catch (error) {
        disableSettingsForRemovedPermissions(removed)
        console.error(
          'Failed to turn off settings after permission removal:',
          error,
        )
      }

      try {
        await onPermissionRemoved?.()
      } catch (error) {
        console.error('Failed to apply permission removal:', error)
      }
    })
  })
}

export function normalizeBoundedNumberInput(
  rawValue: string,
  min?: number,
  max?: number,
): number | undefined {
  const normalizedText = rawValue.trim()
  if (
    normalizedText === '' ||
    !/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalizedText)
  ) {
    return undefined
  }
  const value = Number(normalizedText)
  if (!Number.isFinite(value)) return undefined
  if (min !== undefined && value < min) return min
  if (max !== undefined && value > max) return max
  return value
}

export function findActiveSettingsSection(
  sections: SettingsSectionPosition[],
  scrollTop: number,
  scrollHeight?: number,
  clientHeight?: number,
): string | undefined {
  if (
    scrollHeight !== undefined &&
    clientHeight !== undefined &&
    scrollHeight > clientHeight + 1 &&
    scrollTop + clientHeight >= scrollHeight - 1
  ) {
    return sections.at(-1)?.id
  }

  let active = sections[0]?.id
  for (const section of sections) {
    if (section.offsetTop > scrollTop) break
    active = section.id
  }
  return active
}
