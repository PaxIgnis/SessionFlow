import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { SessionSnapshotService } from '@/services/background-session-snapshots'
import { FaviconService } from '@/services/favicons'
import { Settings } from '@/services/settings'
import type {
  SessionSnapshotMetadata,
  SnapshotTab,
  SnapshotWindow,
} from '@/types/session-snapshots'
import { State, TreeItemType } from '@/types/session-tree'
import { installFakeBrowser } from '../../helpers/fake-browser'
import { MemoryRepository } from '../../helpers/memory-snapshot-repository'

function tab(url: string): SnapshotTab {
  return {
    type: TreeItemType.TAB,
    uid: url as UID,
    url,
    title: url,
    state: State.SAVED,
    windowUid: 'window' as UID,
    indentLevel: 1,
    pinned: false,
  } as SnapshotTab
}

function window(urls: string[], incognito = false): SnapshotWindow {
  return {
    type: TreeItemType.WINDOW,
    uid: (incognito ? 'private' : 'normal') as UID,
    incognito,
    state: State.SAVED,
    indentLevel: 0,
    children: urls.map(tab),
  } as SnapshotWindow
}

const cachedEntry = {
  url: 'cached.test',
  dataUrl: 'data:image/png;base64,cached',
  timestamp: 1,
}

describe('snapshot favicon fetching', () => {
  let fakeBrowser: ReturnType<typeof installFakeBrowser>
  let repository: MemoryRepository
  let favicons: FaviconService
  let service: SessionSnapshotService

  beforeEach(async () => {
    fakeBrowser = installFakeBrowser()
    vi.mocked(browser.permissions.contains).mockResolvedValue(true)
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
    repository = new MemoryRepository()
    await repository.create({ id: 'snapshot-1' } as SessionSnapshotMetadata, {
      schemaVersion: 1,
      items: [
        window([
          'https://cached.test/a',
          'https://missing.test/a',
          'https://missing.test/b',
          'about:config',
        ]),
        window(['https://private.test/a'], true),
      ],
    })
    favicons = new FaviconService(
      undefined,
      new Map([['cached.test', { ...cachedEntry }]]),
    )
    vi.spyOn(favicons, 'init').mockResolvedValue(undefined)
    vi.spyOn(favicons, 'saveCacheToStorage').mockResolvedValue(undefined)
    service = new SessionSnapshotService({
      repository,
      getTreeItems: () => [],
      favicons,
    })
    await service.initialize()
  })

  function fetchFavicons(mode: 'missing' | 'all') {
    return service.handleRuntimeMessage({
      action: 'fetchSessionSnapshotFavicons',
      snapshotId: 'snapshot-1',
      mode,
    })
  }

  it('fetches only uncached domains of normal windows and announces the update', async () => {
    const fetchAndStore = vi
      .spyOn(favicons, 'fetchAndStoreFavicon')
      .mockImplementation(async (url) => {
        const domain = new URL(url).hostname
        await favicons.updateFavicon(
          `data:image/png;base64,${domain.replace(/\W/g, '')}`,
          {
            url,
          } as browser.tabs.Tab,
        )
      })

    expect(
      favicons.summarizeFaviconDomains(['https://missing.test/a']),
    ).toEqual({ domains: 1, missing: 1 })

    await expect(fetchFavicons('missing')).resolves.toEqual({
      ok: true,
      data: { requested: 1, updated: 1 },
    })
    expect(fetchAndStore.mock.calls).toEqual([['https://missing.test/a']])
    expect(fakeBrowser.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'FAVICON_CACHE_UPDATED',
    })
  })

  it('includes private windows when private favicons are cached', async () => {
    Settings.values.cachePrivateTabFavicons = true
    const fetchAndStore = vi
      .spyOn(favicons, 'fetchAndStoreFavicon')
      .mockResolvedValue(undefined)

    await expect(fetchFavicons('missing')).resolves.toEqual({
      ok: true,
      data: { requested: 2, updated: 0 },
    })
    expect(fetchAndStore.mock.calls.map(([url]) => url).sort()).toEqual([
      'https://missing.test/a',
      'https://private.test/a',
    ])
    expect(fakeBrowser.runtime.sendMessage).not.toHaveBeenCalledWith({
      type: 'FAVICON_CACHE_UPDATED',
    })
  })

  it('refreshes cached domains too and prefers an open tab icon', async () => {
    fakeBrowser.tabs.query.mockResolvedValue([
      {
        id: 4,
        url: 'https://cached.test/open',
        favIconUrl: 'data:image/png;base64,live',
      },
    ])
    const fetchAndStore = vi
      .spyOn(favicons, 'fetchAndStoreFavicon')
      .mockResolvedValue(undefined)

    await expect(fetchFavicons('all')).resolves.toEqual({
      ok: true,
      data: { requested: 2, updated: 1 },
    })
    expect(fetchAndStore.mock.calls).toEqual([['https://missing.test/a']])
    expect(favicons.getFavicon('https://cached.test/a')).toBe(
      'data:image/png;base64,live',
    )
  })

  it('reports nothing to fetch without checking permission when no icon is missing', async () => {
    favicons = new FaviconService(
      undefined,
      new Map([
        ['cached.test', { ...cachedEntry }],
        ['missing.test', { ...cachedEntry, url: 'missing.test' }],
      ]),
    )
    vi.spyOn(favicons, 'init').mockResolvedValue(undefined)
    service = new SessionSnapshotService({
      repository,
      getTreeItems: () => [],
      favicons,
    })
    await service.initialize()

    await expect(fetchFavicons('missing')).resolves.toEqual({
      ok: true,
      data: { requested: 0, updated: 0 },
    })
    expect(browser.permissions.contains).not.toHaveBeenCalled()
  })

  it('fails with a permission code when website access is not granted', async () => {
    vi.mocked(browser.permissions.contains).mockResolvedValue(false)
    const fetchAndStore = vi.spyOn(favicons, 'fetchAndStoreFavicon')

    await expect(fetchFavicons('all')).resolves.toMatchObject({
      ok: false,
      code: 'favicon-permission-missing',
    })
    expect(fetchAndStore).not.toHaveBeenCalled()
  })

  it('joins a running fetch and lists it until it finishes', async () => {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetchAndStore = vi
      .spyOn(favicons, 'fetchAndStoreFavicon')
      .mockImplementation(() => blocked)

    const first = fetchFavicons('all')
    await vi.waitFor(() => expect(fetchAndStore).toHaveBeenCalled())
    // A reloaded page asks again, here with the other mode.
    const second = fetchFavicons('missing')

    await expect(service.list()).resolves.toMatchObject({
      faviconFetches: [{ snapshotId: 'snapshot-1', mode: 'all' }],
    })

    release()
    const expected = {
      ok: true,
      data: { requested: 2, updated: 0 },
    }
    await expect(first).resolves.toEqual(expected)
    await expect(second).resolves.toEqual(expected)
    expect(fetchAndStore).toHaveBeenCalledTimes(2)
    await expect(service.list()).resolves.toMatchObject({
      faviconFetches: [],
    })
  })

  it('starts a new fetch once a failed one has finished', async () => {
    vi.mocked(browser.permissions.contains).mockResolvedValueOnce(false)
    await expect(fetchFavicons('missing')).resolves.toMatchObject({
      ok: false,
    })

    vi.spyOn(favicons, 'fetchAndStoreFavicon').mockResolvedValue(undefined)
    await expect(fetchFavicons('missing')).resolves.toEqual({
      ok: true,
      data: { requested: 1, updated: 0 },
    })
  })

  it('does not claim malformed favicon requests', () => {
    expect(
      service.handleRuntimeMessage({
        action: 'fetchSessionSnapshotFavicons',
        snapshotId: 'snapshot-1',
        mode: 'stale',
      }),
    ).toBeUndefined()
  })
})
