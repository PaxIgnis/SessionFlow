import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { Settings } from '@/services/settings'
import { FakeBrowser, installFakeBrowser } from '../../helpers/fake-browser'

describe('settings actions', () => {
  let fakeBrowser: FakeBrowser

  beforeEach(() => {
    fakeBrowser = installFakeBrowser()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
  })

  it('loads valid settings and ignores invalid keys or values', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: {
        openSessionTreeOnStartup: true,
        doubleClickOnOpenTab: 'duplicate',
        notASetting: true,
        openWindowWithTabsDiscarded: 'yes',
        doubleClickOnSavedTab: 'bad-option',
      },
    })
    const { loadSettingsFromStorage } =
      await import('@/services/settings-actions')

    await loadSettingsFromStorage()

    expect(Settings.values.openSessionTreeOnStartup).toBe(true)
    expect(Settings.values.doubleClickOnOpenTab).toBe('duplicate')
    expect(Settings.values.openWindowWithTabsDiscarded).toBe(
      DEFAULT_SETTINGS.openWindowWithTabsDiscarded,
    )
    expect(Settings.values.doubleClickOnSavedTab).toBe(
      DEFAULT_SETTINGS.doubleClickOnSavedTab,
    )
    expect(consoleError).toHaveBeenCalledWith(
      'Invalid settings key: notASetting',
    )
    expect(consoleError).toHaveBeenCalledWith(
      'Error validating settings openWindowWithTabsDiscarded:',
      expect.any(Error),
    )
    expect(consoleError).toHaveBeenCalledWith(
      'Error validating settings doubleClickOnSavedTab:',
      expect.any(Error),
    )
  })

  it('does nothing when storage has no settings object', async () => {
    Settings.values.openSessionTreeOnStartup = true
    Settings.values.refreshFaviconsAfterPeriodOfTimeValue = 42
    vi.mocked(browser.storage.local.get).mockResolvedValue({})
    const { loadSettingsFromStorage } =
      await import('@/services/settings-actions')

    await loadSettingsFromStorage()

    expect(Settings.values).toEqual(DEFAULT_SETTINGS)
    expect(Object.keys(Settings.values).sort()).toEqual(
      Object.keys(DEFAULT_SETTINGS).sort(),
    )
    expect(Settings.values.cachePrivateTabFavicons).toBe(false)
    expect(Settings.values.retainPrivateWindows).toBe(false)
    expect(Settings.values.includePrivateWindowsInSessionSnapshots).toBe(false)
  })

  it('fills every missing legacy setting from current defaults', async () => {
    Settings.values.enableDragAndDrop = false
    Settings.values.containerFadeSide = 'left'
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: {
        openSessionTreeOnStartup: true,
      },
    })
    const { loadSettingsFromStorage } =
      await import('@/services/settings-actions')

    await loadSettingsFromStorage()

    expect(Settings.values).toEqual({
      ...DEFAULT_SETTINGS,
      openSessionTreeOnStartup: true,
      retainPrivateWindows: true,
      includePrivateWindowsInSessionSnapshots: true,
      cachePrivateTabFavicons: true,
    })
  })

  it.each([
    ['openWindowsInSameLocationUpdateInterval', -1, 1],
    ['openWindowsInSameLocationUpdateInterval', 0, 1],
    ['openWindowsInSameLocationUpdateInterval', 9_999_999, 3600],
    ['refreshFaviconsAfterPeriodOfTimeValue', -5, 1],
    ['refreshFaviconsAfterPeriodOfTimeValue', 0, 1],
    ['refreshFaviconsAfterPeriodOfTimeValue', 1_000_000, 999],
  ] as const)('clamps %s value %s to %s', async (key, value, expected) => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: { [key]: value },
    })
    const { loadSettingsFromStorage } =
      await import('@/services/settings-actions')

    await loadSettingsFromStorage()

    expect(Settings.values[key]).toBe(expected)
  })

  it.each([NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects non-finite numeric setting %s',
    async (value) => {
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {})
      vi.mocked(browser.storage.local.get).mockResolvedValue({
        settings: { refreshFaviconsAfterPeriodOfTimeValue: value },
      })
      const { loadSettingsFromStorage } =
        await import('@/services/settings-actions')

      await loadSettingsFromStorage()

      expect(Settings.values.refreshFaviconsAfterPeriodOfTimeValue).toBe(
        DEFAULT_SETTINGS.refreshFaviconsAfterPeriodOfTimeValue,
      )
      expect(consoleError).toHaveBeenCalledWith(
        'Error validating settings refreshFaviconsAfterPeriodOfTimeValue:',
        expect.any(Error),
      )
    },
  )

  it('normalizes a settings object without retaining unknown keys', async () => {
    const { normalizeSettings } = await import('@/services/settings-actions')

    expect(
      normalizeSettings({
        openSessionTreeOnStartup: true,
        unknownSetting: 'ignored',
      }),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      openSessionTreeOnStartup: true,
      retainPrivateWindows: true,
      includePrivateWindowsInSessionSnapshots: true,
      cachePrivateTabFavicons: true,
    })
  })

  it('keeps the previous retention policy for installs that predate the setting', async () => {
    const { normalizeSettings } = await import('@/services/settings-actions')

    expect(
      normalizeSettings({ automaticSessionSnapshots: true }),
    ).toMatchObject({
      pruneSessionSnapshots: true,
      sessionSnapshotKeepRecentHours: 6,
      sessionSnapshotKeepNewest: 10,
      sessionSnapshotKeepDays: 10,
      sessionSnapshotKeepWeeks: 8,
      sessionSnapshotKeepMonths: 12,
      sessionSnapshotKeepYears: 5,
    })
  })

  it('clamps retention limits to their bounds', async () => {
    const { normalizeSettings } = await import('@/services/settings-actions')

    expect(
      normalizeSettings({
        sessionSnapshotKeepRecentHours: -3,
        sessionSnapshotKeepNewest: 0,
        sessionSnapshotKeepDays: 9_999,
        sessionSnapshotKeepYears: 101,
      }),
    ).toMatchObject({
      sessionSnapshotKeepRecentHours: 0,
      sessionSnapshotKeepNewest: 1,
      sessionSnapshotKeepDays: 365,
      sessionSnapshotKeepYears: 100,
    })
  })

  it('fills missing snapshot settings and validates snapshot intervals', async () => {
    const { normalizeSettings } = await import('@/services/settings-actions')

    expect(normalizeSettings({})).toMatchObject({
      automaticSessionSnapshots: true,
      sessionSnapshotInterval: 30,
      sessionSnapshotIntervalUnit: 'minutes',
      protectManualSessionSnapshots: true,
      includePrivateWindowsInSessionSnapshots: true,
    })
    expect(
      normalizeSettings({
        sessionSnapshotInterval: 1,
        sessionSnapshotIntervalUnit: 'minutes',
      }),
    ).toMatchObject({ sessionSnapshotInterval: 5 })
    expect(
      normalizeSettings({
        sessionSnapshotInterval: 1,
        sessionSnapshotIntervalUnit: 'hours',
      }),
    ).toMatchObject({ sessionSnapshotInterval: 1 })
    expect(
      normalizeSettings({
        sessionSnapshotInterval: 100,
        sessionSnapshotIntervalUnit: 'hours',
      }),
    ).toMatchObject({ sessionSnapshotInterval: 24 })
    expect(
      normalizeSettings({ sessionSnapshotIntervalUnit: 'days' }),
    ).toMatchObject({ sessionSnapshotIntervalUnit: 'minutes' })
  })

  it('validates the session tree window detection setting (#73)', async () => {
    const { normalizeSettings } = await import('@/services/settings-actions')

    expect(normalizeSettings({})).toMatchObject({
      sessionTreeWindowDetection: 'popup-only',
    })
    expect(
      normalizeSettings({ sessionTreeWindowDetection: 'popup-and-single-tab' }),
    ).toMatchObject({ sessionTreeWindowDetection: 'popup-and-single-tab' })
    expect(
      normalizeSettings({ sessionTreeWindowDetection: 'always' }),
    ).toMatchObject({ sessionTreeWindowDetection: 'popup-only' })
  })

  it('keeps default settings immutable when runtime settings change', () => {
    Settings.values.refreshFaviconsAfterPeriodOfTime = true

    expect(DEFAULT_SETTINGS.refreshFaviconsAfterPeriodOfTime).toBe(false)
  })

  it('does not let a slow earlier save overwrite a newer one', async () => {
    const { loadSettingsFromStorage, saveSettingsToStorage } =
      await import('@/services/settings-actions')

    // Storage that behaves like the real thing: reads see the last write.
    let storedSettings = structuredClone(DEFAULT_SETTINGS)
    vi.mocked(browser.storage.local.get).mockImplementation(async () => ({
      settings: structuredClone(storedSettings),
    }))
    vi.mocked(browser.storage.local.set).mockImplementation(async (items) => {
      storedSettings = structuredClone(
        (items as { settings: typeof storedSettings }).settings,
      )
    })
    await loadSettingsFromStorage()

    // Only now start delaying reads, so the slow one belongs to the first
    // save rather than to the load above. An unserialised first write would
    // then merge onto fresher data and still land last, reverting the newer
    // choice in storage even though memory looks right.
    let reads = 0
    vi.mocked(browser.storage.local.get).mockImplementation(async () => {
      reads += 1
      if (reads === 1) await new Promise((resolve) => setTimeout(resolve, 20))
      return { settings: structuredClone(storedSettings) }
    })

    Settings.values.contextMenuDeleteDescendants = 'always'
    const first = saveSettingsToStorage()
    Settings.values.contextMenuDeleteDescendants = 'never'
    const second = saveSettingsToStorage()
    await Promise.all([first, second])

    expect(Settings.values.contextMenuDeleteDescendants).toBe('never')
    expect(storedSettings.contextMenuDeleteDescendants).toBe('never')
  })

  it('keeps a change made while an earlier save is still in flight', async () => {
    const { loadSettingsFromStorage, saveSettingsToStorage } =
      await import('@/services/settings-actions')
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: structuredClone(DEFAULT_SETTINGS),
    })
    await loadSettingsFromStorage()

    // Hold the first save inside its storage read, the way a real round trip
    // does, then make a second change before it resolves. Writes are queued,
    // so wait for the read to actually begin rather than assuming it starts
    // synchronously.
    let releaseRead = () => {}
    const readStarted = new Promise<void>((readHasStarted) => {
      vi.mocked(browser.storage.local.get).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseRead = () =>
              resolve({ settings: structuredClone(DEFAULT_SETTINGS) })
            readHasStarted()
          }),
      )
    })

    Settings.values.contextMenuDeleteDescendants = 'always'
    const firstSave = saveSettingsToStorage()
    await readStarted
    Settings.values.contextMenuDeleteDescendants = 'never'
    releaseRead()
    await firstSave

    // The in-flight save must not restore its own stale snapshot over the
    // newer choice.
    expect(Settings.values.contextMenuDeleteDescendants).toBe('never')
  })

  it('saves settings and broadcasts the update message', async () => {
    const { saveSettingsToStorage } =
      await import('@/services/settings-actions')
    const { loadSettingsFromStorage } =
      await import('@/services/settings-actions')
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: structuredClone(DEFAULT_SETTINGS),
    })
    await loadSettingsFromStorage()
    Settings.values.openSessionTreeOnStartup = true

    await saveSettingsToStorage()

    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'settingsUpdated',
    })
    expect(browser.storage.local.set).toHaveBeenCalledWith({
      settings: expect.objectContaining({
        openSessionTreeOnStartup: true,
      }),
    })
    expect(
      vi.mocked(browser.storage.local.set).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(browser.runtime.sendMessage).mock.invocationCallOrder[0],
    )
  })

  it('preserves current values and reports context when storage reading fails', async () => {
    const currentValues = {
      ...DEFAULT_SETTINGS,
      openSessionTreeOnStartup: true,
    }
    Object.assign(Settings.values, currentValues)
    vi.mocked(browser.storage.local.get).mockRejectedValue(
      new Error('storage unavailable'),
    )
    const { loadSettingsFromStorage } =
      await import('@/services/settings-actions')

    await expect(loadSettingsFromStorage()).rejects.toThrow(
      'Failed to read settings from storage',
    )
    expect(Settings.values).toEqual(currentValues)
  })

  it('rolls back local edits and does not broadcast when storage writing fails', async () => {
    const { loadSettingsFromStorage, saveSettingsToStorage } =
      await import('@/services/settings-actions')
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: structuredClone(DEFAULT_SETTINGS),
    })
    await loadSettingsFromStorage()
    Settings.values.openSessionTreeOnStartup = true
    vi.mocked(browser.storage.local.set).mockRejectedValue(
      new Error('write failed'),
    )

    await expect(saveSettingsToStorage()).rejects.toThrow(
      'Failed to write settings to storage',
    )

    expect(Settings.values.openSessionTreeOnStartup).toBe(
      DEFAULT_SETTINGS.openSessionTreeOnStartup,
    )
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled()
  })

  it('keeps a successful write when broadcasting the update fails', async () => {
    const { loadSettingsFromStorage, saveSettingsToStorage } =
      await import('@/services/settings-actions')
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: structuredClone(DEFAULT_SETTINGS),
    })
    await loadSettingsFromStorage()
    Settings.values.openSessionTreeOnStartup = true
    vi.mocked(browser.runtime.sendMessage).mockRejectedValue(
      new Error('no listeners'),
    )

    await expect(saveSettingsToStorage()).rejects.toThrow(
      'Settings were saved but the update broadcast failed',
    )

    expect(browser.storage.local.set).toHaveBeenCalledWith({
      settings: expect.objectContaining({ openSessionTreeOnStartup: true }),
    })
    expect(Settings.values.openSessionTreeOnStartup).toBe(true)
  })

  it('merges only local changes into newer settings from another context', async () => {
    const { loadSettingsFromStorage, saveSettingsToStorage } =
      await import('@/services/settings-actions')
    vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
      settings: structuredClone(DEFAULT_SETTINGS),
    })
    await loadSettingsFromStorage()
    Settings.values.openSessionTreeOnStartup = true
    vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
      settings: {
        ...DEFAULT_SETTINGS,
        enableDragAndDrop: false,
      },
    })

    await saveSettingsToStorage()

    expect(browser.storage.local.set).toHaveBeenCalledWith({
      settings: {
        ...DEFAULT_SETTINGS,
        openSessionTreeOnStartup: true,
        enableDragAndDrop: false,
      },
    })
    expect(Settings.values.enableDragAndDrop).toBe(false)
  })

  it('queues rapid settings broadcasts and finishes on the newest values', async () => {
    let releaseFirstCallback: () => void = () => {}
    const firstCallback = new Promise<void>((resolve) => {
      releaseFirstCallback = resolve
    })
    vi.mocked(browser.storage.local.get)
      .mockResolvedValueOnce({
        settings: {
          ...DEFAULT_SETTINGS,
          openSessionTreeOnStartup: true,
        },
      })
      .mockResolvedValueOnce({
        settings: {
          ...DEFAULT_SETTINGS,
          openSessionTreeOnStartup: false,
        },
      })
    const callbackValues: boolean[] = []
    const onSettingsUpdated = vi.fn(async () => {
      callbackValues.push(Settings.values.openSessionTreeOnStartup)
      if (callbackValues.length === 1) await firstCallback
    })
    const { setupSettingsUpdatedListener } =
      await import('@/services/settings-actions')
    setupSettingsUpdatedListener(onSettingsUpdated)

    fakeBrowser.runtime.onMessage.emit({ type: 'settingsUpdated' })
    fakeBrowser.runtime.onMessage.emit({ type: 'settingsUpdated' })
    await vi.waitFor(() => expect(onSettingsUpdated).toHaveBeenCalledTimes(1))
    expect(browser.storage.local.get).toHaveBeenCalledTimes(1)

    releaseFirstCallback()
    await vi.waitFor(() => expect(onSettingsUpdated).toHaveBeenCalledTimes(2))
    expect(callbackValues).toEqual([true, false])
    expect(Settings.values.openSessionTreeOnStartup).toBe(false)
  })

  it('turns off favicon features when website access is revoked', async () => {
    const storedSettings = {
      ...DEFAULT_SETTINGS,
      fetchMissingFaviconsOnStartup: true,
      refreshFaviconsAfterPeriodOfTime: true,
      refreshFaviconsAfterPeriodOfTimeValue: 12,
      refreshFaviconsAfterPeriodOfTimeUnit: 'hours' as const,
      faviconRefreshTiming: 'expiration-and-startup' as const,
    }
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: storedSettings,
    })
    const { loadSettingsFromStorage, setupPermissionRemovalListener } =
      await import('@/services/settings-actions')
    await loadSettingsFromStorage()
    setupPermissionRemovalListener()

    fakeBrowser.permissions.onRemoved.emit({ origins: ['https://*/*'] })

    await vi.waitFor(() => {
      expect(browser.storage.local.set).toHaveBeenCalled()
    })
    expect(Settings.values.fetchMissingFaviconsOnStartup).toBe(false)
    expect(Settings.values.refreshFaviconsAfterPeriodOfTime).toBe(false)
    expect(Settings.values.refreshFaviconsAfterPeriodOfTimeValue).toBe(12)
    expect(Settings.values.refreshFaviconsAfterPeriodOfTimeUnit).toBe('hours')
    expect(Settings.values.faviconRefreshTiming).toBe('expiration-and-startup')
    expect(browser.storage.local.set).toHaveBeenLastCalledWith({
      settings: {
        ...storedSettings,
        fetchMissingFaviconsOnStartup: false,
        refreshFaviconsAfterPeriodOfTime: false,
      },
    })
  })

  it('turns off copying to the system clipboard when clipboard access is revoked', async () => {
    const storedSettings = {
      ...DEFAULT_SETTINGS,
      copyToSystemClipboard: true,
      fetchMissingFaviconsOnStartup: true,
    }
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: storedSettings,
    })
    const { loadSettingsFromStorage, setupPermissionRemovalListener } =
      await import('@/services/settings-actions')
    await loadSettingsFromStorage()
    setupPermissionRemovalListener()

    fakeBrowser.permissions.onRemoved.emit({ permissions: ['clipboardWrite'] })

    await vi.waitFor(() => {
      expect(browser.storage.local.set).toHaveBeenLastCalledWith({
        settings: { ...storedSettings, copyToSystemClipboard: false },
      })
    })
    expect(Settings.values.fetchMissingFaviconsOnStartup).toBe(true)
  })

  it('turns off pasting from the system clipboard when read access is revoked', async () => {
    const storedSettings = {
      ...DEFAULT_SETTINGS,
      copyToSystemClipboard: true,
      pasteFromSystemClipboard: true,
    }
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: storedSettings,
    })
    const { loadSettingsFromStorage, setupPermissionRemovalListener } =
      await import('@/services/settings-actions')
    await loadSettingsFromStorage()
    setupPermissionRemovalListener()

    fakeBrowser.permissions.onRemoved.emit({ permissions: ['clipboardRead'] })

    await vi.waitFor(() => {
      expect(browser.storage.local.set).toHaveBeenLastCalledWith({
        settings: { ...storedSettings, pasteFromSystemClipboard: false },
      })
    })
  })

  it('turns off copying to the system clipboard in open pages', async () => {
    Settings.values.copyToSystemClipboard = true
    Settings.values.fetchMissingFaviconsOnStartup = true
    const { setupSettingsUpdatedListener } =
      await import('@/services/settings-actions')
    setupSettingsUpdatedListener()

    fakeBrowser.runtime.onMessage.emit({
      type: 'permissionsRemoved',
      removed: { permissions: ['clipboardWrite'] },
    })

    await vi.waitFor(() => {
      expect(Settings.values.copyToSystemClipboard).toBe(false)
    })
    expect(Settings.values.fetchMissingFaviconsOnStartup).toBe(true)
  })

  it('ignores removal of unrelated optional permissions', async () => {
    const { setupPermissionRemovalListener } =
      await import('@/services/settings-actions')
    setupPermissionRemovalListener()

    fakeBrowser.permissions.onRemoved.emit({
      origins: ['file:///*'],
      permissions: ['downloads'],
    })
    await Promise.resolve()

    expect(browser.storage.local.set).not.toHaveBeenCalled()
  })

  it('keeps favicon features off in open contexts when revocation cannot be persisted', async () => {
    const storedSettings = {
      ...DEFAULT_SETTINGS,
      fetchMissingFaviconsOnStartup: true,
      refreshFaviconsAfterPeriodOfTime: true,
    }
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: storedSettings,
    })
    vi.mocked(browser.storage.local.set).mockRejectedValue(
      new Error('write failed'),
    )
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onPermissionRemoved = vi.fn(() => {
      expect(Settings.values.fetchMissingFaviconsOnStartup).toBe(false)
      expect(Settings.values.refreshFaviconsAfterPeriodOfTime).toBe(false)
    })
    const { loadSettingsFromStorage, setupPermissionRemovalListener } =
      await import('@/services/settings-actions')
    await loadSettingsFromStorage()
    setupPermissionRemovalListener(onPermissionRemoved)

    fakeBrowser.permissions.onRemoved.emit({ origins: ['http://*/*'] })

    await vi.waitFor(() => {
      expect(consoleError).toHaveBeenCalledWith(
        'Failed to turn off settings after permission removal:',
        expect.any(Error),
      )
    })
    expect(Settings.values.fetchMissingFaviconsOnStartup).toBe(false)
    expect(Settings.values.refreshFaviconsAfterPeriodOfTime).toBe(false)
    expect(onPermissionRemoved).toHaveBeenCalledOnce()
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'permissionsRemoved',
      removed: { origins: ['http://*/*'] },
    })
    expect(browser.runtime.sendMessage).not.toHaveBeenCalledWith({
      type: 'settingsUpdated',
    })
  })

  it('applies favicon permission removal messages without reloading stale storage', async () => {
    Settings.values.fetchMissingFaviconsOnStartup = true
    Settings.values.refreshFaviconsAfterPeriodOfTime = true
    const onSettingsUpdated = vi.fn()
    const { setupSettingsUpdatedListener } =
      await import('@/services/settings-actions')
    setupSettingsUpdatedListener(onSettingsUpdated)

    fakeBrowser.runtime.onMessage.emit({
      type: 'permissionsRemoved',
      removed: { origins: ['https://*/*'] },
    })

    await vi.waitFor(() => {
      expect(onSettingsUpdated).toHaveBeenCalledOnce()
    })
    expect(Settings.values.fetchMissingFaviconsOnStartup).toBe(false)
    expect(Settings.values.refreshFaviconsAfterPeriodOfTime).toBe(false)
    expect(browser.storage.local.get).not.toHaveBeenCalled()
  })

  it('applies permission removal after an older settings load finishes', async () => {
    let resolveSettingsLoad: (value: Record<string, unknown>) => void = () => {}
    vi.mocked(browser.storage.local.get).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSettingsLoad = resolve
        }),
    )
    const callbackValues: boolean[] = []
    const onSettingsUpdated = vi.fn(() => {
      callbackValues.push(Settings.values.refreshFaviconsAfterPeriodOfTime)
    })
    const { setupSettingsUpdatedListener } =
      await import('@/services/settings-actions')
    setupSettingsUpdatedListener(onSettingsUpdated)

    fakeBrowser.runtime.onMessage.emit({ type: 'settingsUpdated' })
    await vi.waitFor(() => {
      expect(browser.storage.local.get).toHaveBeenCalledOnce()
    })
    fakeBrowser.runtime.onMessage.emit({
      type: 'permissionsRemoved',
      removed: { origins: ['https://*/*'] },
    })
    resolveSettingsLoad({
      settings: {
        ...DEFAULT_SETTINGS,
        fetchMissingFaviconsOnStartup: true,
        refreshFaviconsAfterPeriodOfTime: true,
      },
    })

    await vi.waitFor(() => {
      expect(onSettingsUpdated).toHaveBeenCalledTimes(2)
    })
    expect(callbackValues).toEqual([true, false])
    expect(Settings.values.fetchMissingFaviconsOnStartup).toBe(false)
    expect(Settings.values.refreshFaviconsAfterPeriodOfTime).toBe(false)
  })

  it('registers a settings updated listener that reloads storage', async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: {
        openSessionTreeOnStartup: true,
      },
    })
    const { setupSettingsUpdatedListener } =
      await import('@/services/settings-actions')

    setupSettingsUpdatedListener()
    fakeBrowser.runtime.onMessage.emit({ type: 'settingsUpdated' })

    await vi.waitFor(() => {
      expect(Settings.values.openSessionTreeOnStartup).toBe(true)
    })
  })

  it('runs an update callback after reloading settings storage', async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: {
        refreshFaviconsAfterPeriodOfTime: true,
      },
    })
    const onSettingsUpdated = vi.fn(() => {
      expect(Settings.values.refreshFaviconsAfterPeriodOfTime).toBe(true)
    })
    const { setupSettingsUpdatedListener } =
      await import('@/services/settings-actions')

    setupSettingsUpdatedListener(onSettingsUpdated)
    fakeBrowser.runtime.onMessage.emit({ type: 'settingsUpdated' })

    await vi.waitFor(() => {
      expect(onSettingsUpdated).toHaveBeenCalledTimes(1)
    })
  })

  it('reports update callback failures separately from storage failures', async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: {
        refreshFaviconsAfterPeriodOfTime: true,
      },
    })
    const error = new Error('alarms API unavailable')
    const onSettingsUpdated = vi.fn().mockRejectedValue(error)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { setupSettingsUpdatedListener } =
      await import('@/services/settings-actions')

    setupSettingsUpdatedListener(onSettingsUpdated)
    fakeBrowser.runtime.onMessage.emit({ type: 'settingsUpdated' })

    await vi.waitFor(() => {
      expect(consoleError).toHaveBeenCalledWith(
        'Failed to apply settings update:',
        error,
      )
    })
    expect(consoleError).not.toHaveBeenCalledWith(
      'Failed to load settings from storage:',
      error,
    )
  })

  it('ignores unrelated runtime messages in the settings listener', async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: {
        openSessionTreeOnStartup: true,
      },
    })
    const { setupSettingsUpdatedListener } =
      await import('@/services/settings-actions')

    setupSettingsUpdatedListener()
    fakeBrowser.runtime.onMessage.emit({ type: 'otherMessage' })
    await Promise.resolve()

    expect(Settings.values.openSessionTreeOnStartup).toBe(
      DEFAULT_SETTINGS.openSessionTreeOnStartup,
    )
    expect(browser.storage.local.get).not.toHaveBeenCalled()
  })

  it('loads valid enum and numeric setting values', async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: {
        openWindowsInSameLocationUpdateInterval: 15,
        openWindowsInSameLocationUpdateIntervalUnit: 'minutes',
        includeChildrenOfSelectedItems: 'always',
        includeChildrenOfSelectedItemsWhenIndenting: 'never',
        duplicateTreeItemDescendants: 'complete-subtree',
        duplicatedItemState: 'match-original',
        reconnectFirefoxRestoredItems: false,
        allowDropOntoDescendantItems: false,
        enableCopyOnDragAndDrop: false,
        tabGroupDropBehavior: 'any-adjacent-group',
        tabGroupColorIndicator: 'left',
        containerColorIndicator: 'strong-fade',
        containerFadeSide: 'left',
        containerIconPosition: 'right',
        saveTabsWhenTabGroupDeleted: true,
        showTabTitleOnHover: false,
        showTabUrlOnHover: false,
        tabGroupInfoOnHover: 'grouped-only',
        refreshFaviconsAfterPeriodOfTimeUnit: 'hours',
        faviconRefreshTiming: 'expiration-and-startup',
      },
    })
    const { loadSettingsFromStorage } =
      await import('@/services/settings-actions')

    await loadSettingsFromStorage()

    expect(Settings.values.openWindowsInSameLocationUpdateInterval).toBe(15)
    expect(Settings.values.openWindowsInSameLocationUpdateIntervalUnit).toBe(
      'minutes',
    )
    expect(Settings.values.includeChildrenOfSelectedItems).toBe('always')
    expect(Settings.values.includeChildrenOfSelectedItemsWhenIndenting).toBe(
      'never',
    )
    expect(Settings.values.duplicateTreeItemDescendants).toBe(
      'complete-subtree',
    )
    expect(Settings.values.duplicatedItemState).toBe('match-original')
    expect(Settings.values.reconnectFirefoxRestoredItems).toBe(false)
    expect(Settings.values.allowDropOntoDescendantItems).toBe(false)
    expect(Settings.values.enableCopyOnDragAndDrop).toBe(false)
    expect(Settings.values.tabGroupDropBehavior).toBe('any-adjacent-group')
    expect(Settings.values.tabGroupColorIndicator).toBe('left')
    expect(Settings.values.containerColorIndicator).toBe('strong-fade')
    expect(Settings.values.containerFadeSide).toBe('left')
    expect(Settings.values.containerIconPosition).toBe('right')
    expect(Settings.values.saveTabsWhenTabGroupDeleted).toBe(true)
    expect(Settings.values.showTabTitleOnHover).toBe(false)
    expect(Settings.values.showTabUrlOnHover).toBe(false)
    expect(Settings.values.tabGroupInfoOnHover).toBe('grouped-only')
    expect(Settings.values.refreshFaviconsAfterPeriodOfTimeUnit).toBe('hours')
    expect(Settings.values.faviconRefreshTiming).toBe('expiration-and-startup')
  })

  it('defaults duplication to selected items saved in the tree', () => {
    expect(DEFAULT_SETTINGS.duplicateTreeItemDescendants).toBe('selected-only')
    expect(DEFAULT_SETTINGS.duplicatedItemState).toBe('saved')
  })

  it('defaults new context-menu actions to collapsed descendants while preserving existing scopes', () => {
    expect(DEFAULT_SETTINGS.contextMenuDeleteDescendants).toBe('collapsed')
    expect(DEFAULT_SETTINGS.contextMenuOpenDescendants).toBe('collapsed')
    expect(DEFAULT_SETTINGS.contextMenuReloadDescendants).toBe('collapsed')
    expect(DEFAULT_SETTINGS.contextMenuSaveDescendants).toBe('collapsed')
    expect(DEFAULT_SETTINGS.contextMenuPinDescendants).toBe('collapsed')
    expect(DEFAULT_SETTINGS.duplicateTreeItemDescendants).toBe('selected-only')
    expect(DEFAULT_SETTINGS.includeChildrenOfSelectedItemsWhenIndenting).toBe(
      'always',
    )
  })

  it('loads independent context-menu descendant scopes including collapsed duplication', async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: {
        contextMenuDeleteDescendants: 'never',
        contextMenuOpenDescendants: 'always',
        contextMenuReloadDescendants: 'never',
        contextMenuSaveDescendants: 'always',
        contextMenuPinDescendants: 'never',
        duplicateTreeItemDescendants: 'collapsed',
        includeChildrenOfSelectedItemsWhenIndenting: 'collapsed',
      },
    })
    const { loadSettingsFromStorage } =
      await import('@/services/settings-actions')

    await loadSettingsFromStorage()

    expect(Settings.values.contextMenuDeleteDescendants).toBe('never')
    expect(Settings.values.contextMenuOpenDescendants).toBe('always')
    expect(Settings.values.contextMenuReloadDescendants).toBe('never')
    expect(Settings.values.contextMenuSaveDescendants).toBe('always')
    expect(Settings.values.contextMenuPinDescendants).toBe('never')
    expect(Settings.values.duplicateTreeItemDescendants).toBe('collapsed')
    expect(Settings.values.includeChildrenOfSelectedItemsWhenIndenting).toBe(
      'collapsed',
    )
  })

  it('loads the actions and order the user chose for each context menu', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const tabItems = [
      ...DEFAULT_SETTINGS.contextMenuTabItems.slice(1),
      { ...DEFAULT_SETTINGS.contextMenuTabItems[0], visible: false },
    ]
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: {
        contextMenuTabItems: tabItems,
        contextMenuPanelItems: 'not a list',
      },
    })
    const { loadSettingsFromStorage } =
      await import('@/services/settings-actions')

    await loadSettingsFromStorage()

    expect(Settings.values.contextMenuTabItems).toEqual(tabItems)
    expect(Settings.values.contextMenuPanelItems).toEqual(
      DEFAULT_SETTINGS.contextMenuPanelItems,
    )
    expect(consoleError).toHaveBeenCalledWith(
      'Error validating settings contextMenuPanelItems:',
      expect.any(Error),
    )
  })

  it('keeps a context menu layout saved by another context when saving an unrelated setting', async () => {
    const { loadSettingsFromStorage, saveSettingsToStorage } =
      await import('@/services/settings-actions')
    vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
      settings: structuredClone(DEFAULT_SETTINGS),
    })
    await loadSettingsFromStorage()
    const otherLayout = DEFAULT_SETTINGS.contextMenuWindowItems.map(
      (entry) => ({ ...entry, visible: entry.id !== 'newTab' }),
    )
    Settings.values.openSessionTreeOnStartup = true
    vi.mocked(browser.storage.local.get).mockResolvedValueOnce({
      settings: {
        ...structuredClone(DEFAULT_SETTINGS),
        contextMenuWindowItems: otherLayout,
      },
    })

    await saveSettingsToStorage()

    expect(browser.storage.local.set).toHaveBeenCalledWith({
      settings: {
        ...DEFAULT_SETTINGS,
        openSessionTreeOnStartup: true,
        contextMenuWindowItems: otherLayout,
      },
    })
    expect(Settings.values.contextMenuWindowItems).toEqual(otherLayout)
  })

  it('reconnects Firefox-restored items by default', () => {
    expect(DEFAULT_SETTINGS.reconnectFirefoxRestoredItems).toBe(true)
  })

  it('loads container presentation settings', async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: {
        containerColorIndicator: 'strong-fade',
        containerFadeSide: 'left',
        containerIconPosition: 'right',
      },
    })
    const { loadSettingsFromStorage } =
      await import('@/services/settings-actions')

    await loadSettingsFromStorage()

    expect(Settings.values.containerColorIndicator).toBe('strong-fade')
    expect(Settings.values.containerFadeSide).toBe('left')
    expect(Settings.values.containerIconPosition).toBe('right')
  })

  it('retains new container defaults for obsolete prototype settings', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      settings: {
        containerColorIndicator: 'top',
        showContainerIcon: false,
      },
    })
    const { loadSettingsFromStorage } =
      await import('@/services/settings-actions')

    await loadSettingsFromStorage()

    expect(Settings.values.containerColorIndicator).toBe('soft-fade')
    expect(Settings.values.containerFadeSide).toBe('right')
    expect(Settings.values.containerIconPosition).toBe('left')
    expect(consoleError).toHaveBeenCalledWith(
      'Invalid settings key: showContainerIcon',
    )
  })
})
