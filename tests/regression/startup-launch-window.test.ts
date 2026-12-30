import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { OnCreatedQueue } from '@/services/background-on-created-queue'
import { Tree } from '@/services/background-tree'
import { Settings } from '@/services/settings'
import { installFakeBrowser } from '../helpers/fake-browser'
import {
  liveTab,
  liveWindow,
  mockStoredTree,
  storedTab,
  storedWindow,
} from '../helpers/startup-fixtures'
import { resetTree } from '../helpers/tree-fixtures'
import { expectTreeInvariants } from '../helpers/tree-invariants'

/*
 * Firefox always opens a window at launch. Restoring the previous session opens
 * a new window for every saved one, which used to leave that first blank window
 * behind, both in Firefox and in the tree.
 */
const LAUNCH_WINDOW = 20
const LAUNCH_TAB = 21

let openWindows: browser.windows.Window[]

function launchFirefox(
  tab: Partial<browser.tabs.Tab> = {},
  window: Partial<browser.windows.Window> = {},
) {
  openWindows = [
    liveWindow(
      LAUNCH_WINDOW,
      [liveTab(LAUNCH_TAB, LAUNCH_WINDOW, 0, { url: 'about:home', ...tab })],
      { type: 'normal', ...window },
    ),
  ]
}

function changeLaunchTab(change: Partial<browser.tabs.Tab>) {
  Object.assign(openWindows[0].tabs![0], change)
}

async function startUp() {
  await Tree.initializeWindows()
  await Tree.restoreStartupTabs()
}

function treeWindowUids(): string[] {
  return Tree.Items.filter(Tree.isWindow).map((window) => window.uid)
}

describe('closing the blank Firefox launch window after a restore', () => {
  let createWindow: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.restoreAllMocks()
    installFakeBrowser()
    resetTree()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS), {
      restorePreviousSessionOnStartup: true,
    })
    vi.mocked(browser.windows.getAll).mockImplementation(async () =>
      structuredClone(openWindows),
    )
    let nextId = 100
    vi.spyOn(OnCreatedQueue, 'createTabAndWait').mockImplementation(
      async (properties) => liveTab(nextId++, properties.windowId!, 1),
    )
    createWindow = vi
      .spyOn(OnCreatedQueue, 'createWindowAndWait')
      .mockImplementation(async () => {
        const windowId = nextId++
        const window = liveWindow(windowId, [liveTab(nextId++, windowId, 0)], {
          type: 'normal',
        })
        openWindows.push(window)
        return window
      })
    mockStoredTree([
      storedWindow('window-a', [storedTab('tab-a1'), storedTab('tab-a2')]),
      storedWindow('window-b', [storedTab('tab-b1')]),
    ])
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it.each([
    'about:home',
    'about:newtab',
    'about:blank',
    'chrome://browser/content/blanktab.html',
  ])('closes a launch window on %s', async (url) => {
    launchFirefox({ url })

    await startUp()

    expect(browser.windows.remove).toHaveBeenCalledExactlyOnceWith(
      LAUNCH_WINDOW,
    )
    expect(treeWindowUids()).toEqual(['window-a', 'window-b'])
    expectTreeInvariants()
  })

  it('does not save the blank window when closed windows are saved', async () => {
    Settings.values.saveWindowOnClose = true
    Settings.values.saveTabOnClose = true
    launchFirefox()

    await startUp()

    expect(treeWindowUids()).toEqual(['window-a', 'window-b'])
  })

  it.each([
    ['shows a page', { url: 'https://example.test/link' }, {}],
    ['has a pinned tab', { pinned: true }, {}],
    ['is private', {}, { incognito: true }],
    ['is a popup', {}, { type: 'popup' as const }],
  ])('keeps a launch window that %s', async (_, tab, window) => {
    launchFirefox(tab, window)

    await startUp()

    expect(browser.windows.remove).not.toHaveBeenCalled()
    expect(treeWindowUids()).toHaveLength(3)
  })

  it('keeps a launch window that gets used before the restore', async () => {
    launchFirefox()

    await Tree.initializeWindows()
    changeLaunchTab({ url: 'https://example.test/typed' })
    await Tree.restoreStartupTabs()

    expect(browser.windows.remove).not.toHaveBeenCalled()
    expect(treeWindowUids()).toHaveLength(3)
  })

  it.each([
    ['closes the window once its blank page', 'about:home', 1],
    ['keeps the window once a typed address', 'https://example.test/', 0],
  ])('%s has loaded', async (_, url, removals) => {
    vi.useFakeTimers()
    launchFirefox({ status: 'loading' })

    const startup = startUp()
    await vi.advanceTimersByTimeAsync(500)
    expect(createWindow).toHaveBeenCalledTimes(2)
    expect(browser.windows.remove).not.toHaveBeenCalled()
    changeLaunchTab({ url, status: 'complete' })
    await vi.advanceTimersByTimeAsync(500)
    await startup

    expect(browser.windows.remove).toHaveBeenCalledTimes(removals)
  })

  it('keeps a launch window that never finishes loading', async () => {
    vi.useFakeTimers()
    launchFirefox({ status: 'loading' })

    const startup = startUp()
    await vi.advanceTimersByTimeAsync(10_000)
    await startup

    expect(browser.windows.remove).not.toHaveBeenCalled()
  })

  it('keeps the launch window when no saved window could be opened', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    createWindow.mockRejectedValue(new Error('open failed'))
    launchFirefox()

    await startUp()

    expect(browser.windows.remove).not.toHaveBeenCalled()
    expect(treeWindowUids()).toHaveLength(3)
  })

  it('keeps the launch window when it is the only one left', async () => {
    launchFirefox()
    createWindow.mockResolvedValue(
      liveWindow(100, [liveTab(101, 100, 0)], { type: 'normal' }),
    )

    await startUp()

    expect(browser.windows.remove).not.toHaveBeenCalled()
  })

  it('keeps a blank window when others were already open', async () => {
    launchFirefox()
    openWindows.push(liveWindow(30, [liveTab(31, 30, 0)], { type: 'normal' }))

    await startUp()

    expect(browser.windows.remove).not.toHaveBeenCalled()
  })

  it('keeps the launch window when restoring is off', async () => {
    Settings.values.restorePreviousSessionOnStartup = false
    launchFirefox()

    await startUp()

    expect(browser.windows.remove).not.toHaveBeenCalled()
  })
})
