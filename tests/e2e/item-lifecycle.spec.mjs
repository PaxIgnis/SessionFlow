import { browser, expect } from '@wdio/globals'
import http from 'node:http'
import {
  reloadExtensionBackgroundPage,
  writeStoredSessionTree,
} from './support/extension-lifecycle.mjs'
import { FIREFOX_EXTENSION_UUID } from './support/firefox-extension.mjs'
import {
  cleanupSeededTabs,
  extensionFixtureTitle,
  navigateSeededHandle,
  openFixtureTab,
  openFixtureWindow,
  seedSessionTabs,
  seedSingleSessionTab,
  SESSION_FIXTURE_TITLES,
  trackFixtureHandleByTitle,
} from './support/session-fixtures.mjs'
import {
  notesInWindow,
  openWindowsInTree,
  savedWindowsInTree,
  SessionTreePage,
  tabsInWindow,
  TreeItemState,
  windowsInTree,
} from './support/session-tree-page.mjs'
import {
  closeSessionTreePopup,
  openSessionTreePopup,
} from './support/session-tree-popup.mjs'
import {
  createNativeTabGroup,
  nativeTabGroupSnapshot,
} from './support/tab-groups.mjs'

const NOTE_TEXT = 'Lifecycle note'
const GROUP_TITLE = 'Lifecycle group'

let seed
let popup
let sessionTree

describe('Firefox item lifecycle workflows', () => {
  afterEach(async () => {
    if (popup?.popupHandle) {
      const handles = await browser.getWindowHandles()
      if (handles.includes(popup.popupHandle)) {
        await browser.switchToWindow(popup.popupHandle)
        if (sessionTree) {
          await sessionTree.removeAllNotes()
          await sessionTree.updateSettings({
            focusTabOnOpen: true,
            openWindowWithTabsDiscarded: false,
            openWindowsInSameLocation: false,
            openWindowsInSameLocationUpdateInterval: 1,
            openWindowsInSameLocationUpdateIntervalUnit: 'minutes',
            saveTabOnClose: false,
            saveWindowOnClose: false,
          })
          await removeSavedTreeItems()
        }
      }
    }

    if (seed) {
      await trackUnregisteredNormalHandles()
      await cleanupSeededTabs(seed)
      seed = undefined
    }

    if (popup?.popupHandle) {
      const handles = await browser.getWindowHandles()
      if (handles.includes(popup.popupHandle)) {
        await browser.switchToWindow(popup.popupHandle)
        await closeSessionTreePopup(popup.originalHandle)
      }
    }

    popup = undefined
    sessionTree = undefined
  })

  it('opens a saved tab when no normal destination window exists', async () => {
    await openLifecycleSession()
    const original = await onlyTrackedTab(SESSION_FIXTURE_TITLES.initial)
    const originalWindowUid = original.window.uid
    const originalTabUid = original.tab.uid

    await sessionTree.sendTreeCommand({
      action: 'saveTab',
      tabId: original.tab.id,
      tabUid: original.tab.uid,
    })
    await sessionTree.waitForBackgroundTree((tree) => {
      const savedWindow = savedWindowsInTree(tree).find(
        (item) => item.uid === originalWindowUid,
      )
      return (
        savedWindow &&
        tabsInWindow(savedWindow).some(
          (tab) =>
            tab.uid === originalTabUid && tab.state === TreeItemState.Saved,
        )
      )
    }, 'Expected the final normal tab and window to remain saved.')

    await sessionTree.sendTreeCommand({
      action: 'openTab',
      tabUid: originalTabUid,
      windowUid: originalWindowUid,
    })
    await sessionTree.waitForBackgroundTree((tree) => {
      const reopenedWindow = openWindowsInTree(tree).find(
        (item) => item.uid === originalWindowUid,
      )
      if (!reopenedWindow) return false
      const reopenedTab = tabsInWindow(reopenedWindow).find(
        (tab) => tab.uid === originalTabUid,
      )
      return reopenedTab?.state === TreeItemState.Open && reopenedTab.id >= 0
    }, 'Expected one newly created normal window rebound to the saved UIDs.')

    await trackFixtureHandleByTitle(
      seed,
      extensionFixtureTitle(SESSION_FIXTURE_TITLES.initial),
    )
    await browser.switchToWindow(popup.popupHandle)
  })

  it('opens a note-only saved window and tracks Firefox automatic blank tab once', async () => {
    await openLifecycleSession()
    const original = await onlyTrackedTab(SESSION_FIXTURE_TITLES.initial)
    await sessionTree.sendTreeCommand({
      action: 'createNote',
      parentUid: original.window.uid,
      index: 1,
      text: NOTE_TEXT,
    })
    const withNote = await waitForWindowContainingNote(NOTE_TEXT)
    const noteUid = notesInWindow(withNote)[0].uid

    await sessionTree.sendTreeCommand({
      action: 'saveTab',
      tabId: original.tab.id,
      tabUid: original.tab.uid,
    })
    await sessionTree.sendTreeCommand({
      action: 'closeTab',
      tabId: -1,
      tabUid: original.tab.uid,
    })
    await sessionTree.waitForBackgroundTree((tree) => {
      const savedWindow = savedWindowsInTree(tree).find(
        (item) => item.uid === original.window.uid,
      )
      return (
        savedWindow &&
        tabsInWindow(savedWindow).length === 0 &&
        notesInWindow(savedWindow).some((note) => note.uid === noteUid)
      )
    }, 'Expected a saved note-only window before reopening.')

    await sessionTree.sendTreeCommand({
      action: 'openWindow',
      windowUid: original.window.uid,
    })
    await sessionTree.waitForBackgroundTree((tree) => {
      const reopened = openWindowsInTree(tree).find(
        (item) => item.uid === original.window.uid,
      )
      if (!reopened) return false
      const tabs = tabsInWindow(reopened)
      return (
        tabs.length === 1 &&
        tabs[0].state === TreeItemState.Open &&
        tabs[0].parentUid === undefined &&
        notesInWindow(reopened).some((note) => note.uid === noteUid)
      )
    }, 'Expected one automatic blank root tab and the original note UID.')
  })

  it('opens several selected saved tabs once in stable tree order', async () => {
    const titles = [
      SESSION_FIXTURE_TITLES.initial,
      SESSION_FIXTURE_TITLES.alpha,
      SESSION_FIXTURE_TITLES.beta,
    ]
    await openLifecycleSession(titles)
    const windowItem = await onlyOpenTreeWindow()
    const originalTabs = tabsInWindow(windowItem)
    const originalUids = originalTabs.map((tab) => tab.uid)

    for (const tab of originalTabs) {
      await sessionTree.sendTreeCommand({
        action: 'saveTab',
        tabId: tab.id,
        tabUid: tab.uid,
      })
    }
    await sessionTree.waitForBackgroundTree((tree) => {
      const saved = savedWindowsInTree(tree).find(
        (item) => item.uid === windowItem.uid,
      )
      return (
        saved &&
        tabsInWindow(saved).every((tab) => tab.state === TreeItemState.Saved)
      )
    }, 'Expected all selected lifecycle tabs to be saved.')

    await sessionTree.selectTreeItemRange(titles[0], titles[2])
    await sessionTree.captureContextMenuItems()
    await sessionTree.openTabContextMenu(titles[0])
    await sessionTree.clickCapturedContextMenuItem('Open')
    await sessionTree.waitForBackgroundTree((tree) => {
      const reopened = openWindowsInTree(tree).find(
        (item) => item.uid === windowItem.uid,
      )
      if (!reopened) return false
      const reopenedTabs = tabsInWindow(reopened)
      return (
        reopenedTabs.length === originalUids.length &&
        reopenedTabs.every(
          (tab, index) =>
            tab.uid === originalUids[index] && tab.state === TreeItemState.Open,
        )
      )
    }, 'Expected selected saved tabs to reopen once in stable tree order.')
  })

  it('opens a selection of saved tabs unloaded after the first when opening lazily', async () => {
    // data: and extension pages always open loaded, so use real http pages.
    const server = http.createServer((request, response) => {
      const title = new URL(request.url, 'http://127.0.0.1').searchParams.get(
        'title',
      )
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<!doctype html><title>${title}</title><h1>${title}</h1>`)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const origin = `http://127.0.0.1:${server.address().port}`
      const titles = ['Lazy open first', 'Lazy open second', 'Lazy open third']
      await openLifecycleSession()
      await sessionTree.updateSettings({ openWindowWithTabsDiscarded: true })
      // The settingsUpdated broadcast doesn't reach the page that sent it.
      await browser.refresh()
      sessionTree = new SessionTreePage()
      await sessionTree.expectLoaded()
      const original = await onlyTrackedTab(SESSION_FIXTURE_TITLES.initial)
      await sessionTree.sendTreeCommand({
        action: 'saveWindow',
        windowId: original.window.id,
        windowUid: original.window.uid,
      })
      const savedWindow = savedWindowsInTree(
        await sessionTree.backgroundTreeSnapshot(),
      ).find((item) => item.uid === original.window.uid)
      await sessionTree.sendTreeCommand({
        action: 'importExternalUrls',
        items: titles.map((title) => ({
          url: `${origin}/?title=${encodeURIComponent(title)}`,
          title,
        })),
        targetIndex: savedWindow.children.length,
        targetWindowUid: savedWindow.uid,
      })

      await sessionTree.selectTreeItemRange(titles[0], titles[2])
      await sessionTree.captureContextMenuItems()
      await sessionTree.openTabContextMenu(titles[0])
      await sessionTree.clickCapturedContextMenuItem('Open')

      // Like opening the saved window: the first tab loads, the rest wait.
      let opened
      await sessionTree.waitForBackgroundTree((tree) => {
        const windowItem = openWindowsInTree(tree).find(
          (item) => item.uid === savedWindow.uid,
        )
        opened = titles.map((title) =>
          tabsInWindow(windowItem ?? { children: [] }).find(
            (tab) => tab.title === title,
          ),
        )
        // The state changes just before Firefox creates the tab; wait for its id.
        return opened.every(
          (tab) => tab && tab.state !== TreeItemState.Saved && tab.id > 0,
        )
      }, 'Expected the selected saved tabs to open.')
      expect(opened.map((tab) => tab.state)).toEqual([
        TreeItemState.Open,
        TreeItemState.Discarded,
        TreeItemState.Discarded,
      ])
      const discardedInFirefox = await browser.executeAsync(
        (ids, done) => {
          Promise.all(ids.map((id) => window.browser.tabs.get(id))).then(
            (tabs) => done(tabs.map((tab) => tab.discarded)),
          )
        },
        opened.map((tab) => tab.id),
      )
      expect(discardedInFirefox).toEqual([false, true, true])
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('restores a saved group whose members are separated by a note', async () => {
    await openLifecycleSession()
    await browser.switchToWindow(seed.originalHandle)
    await openFixtureWindow(seed, SESSION_FIXTURE_TITLES.alpha)
    await openFixtureTab(seed, SESSION_FIXTURE_TITLES.beta)
    await browser.switchToWindow(popup.popupHandle)
    await sessionTree.waitForBackgroundTree((tree) => {
      const groupedWindow = openWindowsInTree(tree).find((windowItem) => {
        const titles = tabsInWindow(windowItem).map((tab) => tab.title)
        return (
          titles.includes(SESSION_FIXTURE_TITLES.alpha) &&
          titles.includes(SESSION_FIXTURE_TITLES.beta)
        )
      })
      return Boolean(groupedWindow)
    }, 'Expected a secondary window for the grouped lifecycle fixtures.')
    await createNativeTabGroup(
      [SESSION_FIXTURE_TITLES.alpha, SESSION_FIXTURE_TITLES.beta],
      { title: GROUP_TITLE, color: 'orange', collapsed: false },
    )
    const groupedWindow = await waitForTreeGroup(GROUP_TITLE)
    const groupedTabs = tabsInWindow(groupedWindow).filter(
      (tab) => tab.tabGroup?.title === GROUP_TITLE,
    )
    const firstGroupIndex = groupedWindow.children.findIndex(
      (item) => item.uid === groupedTabs[0].uid,
    )
    await sessionTree.sendTreeCommand({
      action: 'createNote',
      parentUid: groupedWindow.uid,
      index: firstGroupIndex + 1,
      text: NOTE_TEXT,
    })
    const withNote = await waitForWindowContainingNote(NOTE_TEXT)
    const noteUid = notesInWindow(withNote)[0].uid
    const stableGroupUid = groupedTabs[0].tabGroup.uid

    await sessionTree.sendTreeCommand({
      action: 'saveWindow',
      windowId: groupedWindow.id,
      windowUid: groupedWindow.uid,
    })
    await sessionTree.sendTreeCommand({
      action: 'openWindow',
      windowUid: groupedWindow.uid,
    })

    const restoredTitles = [
      extensionFixtureTitle(SESSION_FIXTURE_TITLES.alpha),
      extensionFixtureTitle(SESSION_FIXTURE_TITLES.beta),
    ]
    await waitForNativeGroup(
      restoredTitles,
      (snapshot) =>
        snapshot.tabs.length === 2 &&
        new Set(snapshot.tabs.map((tab) => tab.groupId)).size === 1 &&
        snapshot.groups[0]?.title === GROUP_TITLE,
    )
    await sessionTree.waitForBackgroundTree((tree) => {
      const restored = openWindowsInTree(tree).find(
        (item) => item.uid === groupedWindow.uid,
      )
      if (!restored) return false
      const members = tabsInWindow(restored).filter(
        (tab) => tab.tabGroup?.uid === stableGroupUid,
      )
      const noteIndex = restored.children.findIndex(
        (item) => item.uid === noteUid,
      )
      const memberIndexes = members.map((member) =>
        restored.children.findIndex((item) => item.uid === member.uid),
      )
      return (
        members.length === 2 &&
        noteIndex > memberIndexes[0] &&
        noteIndex < memberIndexes[1]
      )
    }, 'Expected group restoration without compacting the intervening note.')
  })

  it('opens a saved restricted URL through the redirect page', async () => {
    await openLifecycleSession()
    const original = await onlyTrackedTab(SESSION_FIXTURE_TITLES.initial)
    await sessionTree.sendTreeCommand({
      action: 'saveWindow',
      windowId: original.window.id,
      windowUid: original.window.uid,
    })
    const savedWindow = savedWindowsInTree(
      await sessionTree.backgroundTreeSnapshot(),
    )[0]
    await sessionTree.sendTreeCommand({
      action: 'importExternalUrls',
      items: [{ url: 'about:config', title: 'Firefox config' }],
      targetIndex: savedWindow.children.length,
      targetWindowUid: savedWindow.uid,
    })
    const imported = tabsInWindow(
      savedWindowsInTree(await sessionTree.backgroundTreeSnapshot())[0],
    ).find((tab) => tab.url === 'about:config')
    if (!imported) throw new Error('Expected saved about:config import.')

    await sessionTree.sendTreeCommand({
      action: 'openTab',
      tabUid: imported.uid,
      windowUid: savedWindow.uid,
    })
    await browser.waitUntil(
      async () => {
        const result = await browser.executeAsync((done) => {
          window.browser.tabs.query({}).then((tabs) =>
            done(
              tabs.some((tab) => {
                if (!tab.url?.includes('/redirect.html?')) return false
                return (
                  new URL(tab.url).searchParams.get('targetUrl') ===
                  'about:config'
                )
              }),
            ),
          )
        })
        return result === true
      },
      {
        timeout: 10_000,
        timeoutMsg: 'Expected about:config to open through redirect.html.',
      },
    )
  })

  it('opens saved Chromium new-tab pages as Firefox new tabs', async () => {
    await openLifecycleSession()
    const original = await onlyTrackedTab(SESSION_FIXTURE_TITLES.initial)
    await sessionTree.sendTreeCommand({
      action: 'saveWindow',
      windowId: original.window.id,
      windowUid: original.window.uid,
    })
    const savedWindow = savedWindowsInTree(
      await sessionTree.backgroundTreeSnapshot(),
    )[0]
    // Drag-and-drop import accepts chrome: but not edge:, brave: and the like;
    // those are covered by the chromium-new-tab-urls regression test.
    const urls = ['chrome://newtab/', 'chrome://new-tab-page/']
    await sessionTree.sendTreeCommand({
      action: 'importExternalUrls',
      items: urls.map((url) => ({ url, title: 'New Tab' })),
      targetIndex: savedWindow.children.length,
      targetWindowUid: savedWindow.uid,
    })
    const imported = tabsInWindow(
      savedWindowsInTree(await sessionTree.backgroundTreeSnapshot())[0],
    ).filter((tab) => urls.includes(tab.url))
    expect(imported.map((tab) => tab.url)).toEqual(urls)

    for (const tab of imported) {
      await sessionTree.sendTreeCommand({
        action: 'openTab',
        tabUid: tab.uid,
        windowUid: savedWindow.uid,
      })
    }
    let openedIds
    await sessionTree.waitForBackgroundTree((tree) => {
      const tabs = tree
        .flatMap((item) => item.children ?? [])
        .filter((item) => imported.some((tab) => tab.uid === item.uid))
      openedIds = tabs.map((tab) => tab.id)
      return (
        tabs.length === imported.length &&
        tabs.every((tab) => tab.state !== TreeItemState.Saved && tab.id > 0)
      )
    }, 'Expected both new-tab pages to open.')
    // Each Firefox tab appears once: a blank first tab used to leave Firefox's
    // own new tab in the tree as a second item with the same id.
    const liveIds = (await sessionTree.backgroundTreeSnapshot())
      .flatMap((item) => item.children ?? [])
      .filter((item) => item.state !== TreeItemState.Saved && item.id > 0)
      .map((item) => item.id)
    expect(new Set(liveIds).size).toBe(liveIds.length)
    // Not the "cannot open this page" redirect, and not a failed open.
    const firefoxUrls = await browser.executeAsync((ids, done) => {
      Promise.all(ids.map((id) => window.browser.tabs.get(id))).then((tabs) =>
        done(tabs.map((tab) => tab.url)),
      )
    }, openedIds)
    for (const url of firefoxUrls) {
      expect(['about:blank', 'about:newtab', 'about:home']).toContain(url)
    }
    // Leave the window as the test found it, with just the seeded tab, for
    // afterEach to clean up: closing its last tab would quit Firefox.
    await sessionTree.sendTreeCommand({
      action: 'openTab',
      tabUid: original.tab.uid,
      windowUid: savedWindow.uid,
    })
    await sessionTree.waitForBackgroundTree(
      (tree) =>
        tree
          .flatMap((item) => item.children ?? [])
          .some(
            (item) =>
              item.uid === original.tab.uid &&
              item.state !== TreeItemState.Saved &&
              item.id > 0,
          ),
      'Expected the seeded tab to reopen.',
    )
    await browser.executeAsync((ids, done) => {
      window.browser.tabs.remove(ids).then(() => done())
    }, openedIds)
    await sessionTree.waitForBackgroundTree(
      (tree) =>
        !tree
          .flatMap((item) => item.children ?? [])
          .some((item) => openedIds.includes(item.id)),
      'Expected the new tabs to close.',
    )
  })

  it('reopens a saved window after capturing zero or negative coordinates', async () => {
    await openLifecycleSession()
    const original = await onlyTrackedTab(SESSION_FIXTURE_TITLES.initial)
    await sessionTree.updateSettings({
      openWindowsInSameLocation: true,
      openWindowsInSameLocationUpdateInterval: 1,
      openWindowsInSameLocationUpdateIntervalUnit: 'seconds',
    })
    await browser.executeAsync((windowId, done) => {
      window.browser.windows
        .update(windowId, {
          left: -1200,
          top: 0,
          width: 900,
          height: 700,
        })
        .then(() => done({ ok: true }))
        .catch((error) => done({ ok: false, error: String(error) }))
    }, original.window.id)
    await sessionTree.sendTreeCommand({
      action: 'openWindowsInSameLocationUpdated',
    })
    await sessionTree.waitForBackgroundTree((tree) => {
      const tracked = windowsInTree(tree).find(
        (item) => item.uid === original.window.uid,
      )
      return (
        Number.isFinite(tracked?.windowPosition?.left) &&
        Number.isFinite(tracked?.windowPosition?.top) &&
        tracked.windowPosition.width > 0 &&
        tracked.windowPosition.height > 0
      )
    }, 'Expected Firefox window bounds to be captured for restoration.')

    await sessionTree.sendTreeCommand({
      action: 'saveWindow',
      windowId: original.window.id,
      windowUid: original.window.uid,
    })
    await sessionTree.sendTreeCommand({
      action: 'openWindow',
      windowUid: original.window.uid,
    })
    await sessionTree.waitForBackgroundTree((tree) => {
      const reopened = openWindowsInTree(tree).find(
        (item) => item.uid === original.window.uid,
      )
      return Boolean(reopened && tabsInWindow(reopened).length === 1)
    }, 'Expected the positioned saved window to reopen once with stable identity.')
  })

  it('preserves normal bounds while Firefox changes window state (WN-02)', async () => {
    await openLifecycleSession()
    const original = await onlyTrackedTab(SESSION_FIXTURE_TITLES.initial)
    await sessionTree.updateSettings({
      openWindowsInSameLocation: true,
      openWindowsInSameLocationUpdateInterval: 1,
      openWindowsInSameLocationUpdateIntervalUnit: 'seconds',
    })
    await sessionTree.sendTreeCommand({
      action: 'openWindowsInSameLocationUpdated',
    })
    await updateFirefoxWindow(original.window.id, {
      state: 'normal',
    })
    await updateFirefoxWindow(original.window.id, {
      left: 80,
      top: 80,
      width: 900,
      height: 700,
    })
    // Compare against Firefox's live bounds on every pass: the window manager
    // can still adjust the window after windows.update resolves, and the
    // tracker records wherever the window settles.
    let liveBounds
    let trackedBounds
    try {
      await browser.waitUntil(async () => {
        const live = await firefoxWindowSnapshot(original.window.id)
        liveBounds = {
          left: live.left,
          top: live.top,
          width: live.width,
          height: live.height,
        }
        const tree = await sessionTree.backgroundTreeSnapshot()
        trackedBounds = windowsInTree(tree).find(
          (windowItem) => windowItem.uid === original.window.uid,
        )?.windowPosition
        return (
          live.state === 'normal' &&
          JSON.stringify(trackedBounds) === JSON.stringify(liveBounds)
        )
      })
    } catch (error) {
      throw new Error(
        `Expected initial normal-state bounds to be captured. Firefox: ${JSON.stringify(liveBounds)}. Tracked: ${JSON.stringify(trackedBounds)}`,
        { cause: error },
      )
    }

    for (const state of ['maximized', 'minimized', 'fullscreen']) {
      const before = await trackedWindowPosition(original.window.uid)
      await updateFirefoxWindow(original.window.id, { state })
      await waitForFirefoxWindowState(original.window.id, state)
      await browser.pause(1_200)

      expect(await trackedWindowPosition(original.window.uid)).toEqual(before)

      await updateFirefoxWindow(original.window.id, { state: 'normal' })
      await waitForFirefoxWindowState(original.window.id, 'normal')
    }
  })

  it('lets Firefox clamp disconnected-monitor bounds without changing the stored request (WN-03/WN-04)', async () => {
    await openLifecycleSession()
    await sessionTree.updateSettings({
      openWindowsInSameLocation: true,
      openWindowsInSameLocationUpdateInterval: 60,
      openWindowsInSameLocationUpdateIntervalUnit: 'minutes',
    })
    const currentTree = await sessionTree.backgroundTreeSnapshot()
    const storedBounds = {
      left: -50_000,
      top: -50_000,
      width: 900,
      height: 700,
    }
    const windowUid = 'wn-disconnected-window'
    const tabUid = 'wn-disconnected-tab'
    await writeStoredSessionTree([
      ...currentTree,
      {
        type: 0,
        uid: windowUid,
        id: -1,
        incognito: false,
        selected: false,
        state: TreeItemState.Saved,
        collapsed: false,
        indentLevel: 0,
        windowPosition: storedBounds,
        children: [
          {
            type: 1,
            uid: tabUid,
            id: -1,
            active: false,
            selected: false,
            state: TreeItemState.Saved,
            title: 'Disconnected monitor fixture',
            url: 'about:blank',
            windowUid,
            indentLevel: 1,
            pinned: false,
          },
        ],
      },
    ])
    await reloadExtensionBackgroundPage()
    await sessionTree.waitForBackgroundTree(
      (tree) =>
        windowsInTree(tree).some(
          (windowItem) =>
            windowItem.uid === windowUid &&
            windowItem.state === TreeItemState.Saved,
        ),
      'Expected the disconnected-monitor fixture after background reload.',
    )

    await sessionTree.sendTreeCommand({ action: 'openWindow', windowUid })
    let reopened
    await sessionTree.waitForBackgroundTree((tree) => {
      reopened = windowsInTree(tree).find(
        (windowItem) =>
          windowItem.uid === windowUid &&
          windowItem.state === TreeItemState.Open,
      )
      return Boolean(reopened?.id >= 0)
    }, 'Expected Firefox to reopen the off-screen saved window.')
    const liveBounds = await firefoxWindowSnapshot(reopened.id)

    expect(
      liveBounds.left !== storedBounds.left ||
        liveBounds.top !== storedBounds.top,
    ).toBe(true)
    expect(await trackedWindowPosition(windowUid)).toEqual(storedBounds)

    await sessionTree.sendTreeCommand({
      action: 'closeWindow',
      windowId: reopened.id,
      windowUid,
    })
  })

  it('pins and unpins a native grouped tab according to Firefox events', async () => {
    const titles = [
      SESSION_FIXTURE_TITLES.initial,
      SESSION_FIXTURE_TITLES.alpha,
    ]
    await openLifecycleSession(titles)
    await createNativeTabGroup(titles, {
      title: GROUP_TITLE,
      color: 'purple',
    })
    await waitForTreeGroup(GROUP_TITLE)

    await sessionTree.captureContextMenuItems()
    await sessionTree.openTabContextMenu(SESSION_FIXTURE_TITLES.alpha)
    await sessionTree.clickCapturedContextMenuItem('Pin')
    await waitForPinnedState(SESSION_FIXTURE_TITLES.alpha, true)

    await sessionTree.captureContextMenuItems()
    await sessionTree.openTabContextMenu(SESSION_FIXTURE_TITLES.alpha)
    await sessionTree.clickCapturedContextMenuItem('Unpin')
    await waitForPinnedState(SESSION_FIXTURE_TITLES.alpha, false)
  })
})

async function openLifecycleSession(titles = [SESSION_FIXTURE_TITLES.initial]) {
  seed =
    titles.length === 1
      ? await seedSingleSessionTab(titles[0])
      : await seedSessionTabs(titles)
  popup = await openSessionTreePopup()
  sessionTree = new SessionTreePage()
  await sessionTree.expectLoaded()
  await sessionTree.updateSettings({
    focusTabOnOpen: true,
    openWindowWithTabsDiscarded: false,
    saveTabOnClose: false,
    saveWindowOnClose: false,
  })
  for (const title of titles) {
    await navigateSeededHandle(seed, title)
  }
  await browser.switchToWindow(popup.popupHandle)
  await sessionTree.waitForBackgroundTree(
    (tree) => {
      const trackedTitles = openWindowsInTree(tree).flatMap((windowItem) =>
        tabsInWindow(windowItem).map((tab) => tab.title),
      )
      return titles.every((title) => trackedTitles.includes(title))
    },
    `Expected lifecycle fixtures in tree: ${titles.join(', ')}.`,
  )
  await closeFirstRunOnboardingTab()
}

async function closeFirstRunOnboardingTab() {
  const popupHandle = popup.popupHandle
  const onboardingUrl = `moz-extension://${FIREFOX_EXTENSION_UUID}/onboarding.html`

  // What the last pass saw, so a timeout says whether the tab was never found
  // or the tree kept it after it closed.
  let closedTabs = 0
  let lastSeenTabs = []
  let lastTreeTabs = []

  // The onboarding tab can sit at about:blank for a long time before it
  // loads, so WebDriver's URL never matches it. Firefox's tab title already
  // names the onboarding page while it loads, so close it through the
  // extension API by URL or title instead.
  try {
    await browser.waitUntil(
      async () => {
        await browser.switchToWindow(popupHandle)
        const result = await browser.executeAsync((targetUrl, done) => {
          window.browser.tabs
            .query({})
            .then(async (tabs) => {
              const onboardingTabs = tabs.filter(
                (tab) =>
                  tab.url?.startsWith(targetUrl) ||
                  tab.title?.includes('/onboarding.html'),
              )
              await window.browser.tabs.remove(
                onboardingTabs.map((tab) => tab.id),
              )
              done({
                closed: onboardingTabs.length,
                seen: tabs.map((tab) => ({
                  url: tab.url?.slice(0, 120),
                  title: tab.title?.slice(0, 80),
                })),
              })
            })
            .catch((error) =>
              done({ closed: 0, seen: [], error: String(error) }),
            )
        }, onboardingUrl)
        closedTabs += result.closed
        lastSeenTabs = result.error ? [result.error] : result.seen
        const tree = await sessionTree.backgroundTreeSnapshot()
        lastTreeTabs = windowsInTree(tree)
          .flatMap((windowItem) => tabsInWindow(windowItem))
          .map((tab) => ({ title: tab.title, state: tab.state }))
        return lastTreeTabs.every(
          (tab) => !tab.title.includes('/onboarding.html'),
        )
      },
      { timeout: 10_000 },
    )
  } catch (error) {
    throw new Error(
      `Expected the first-run onboarding tab to be closed. Closed ${closedTabs} onboarding tab(s). Last Firefox tabs: ${JSON.stringify(lastSeenTabs)}. Last tree tabs: ${JSON.stringify(lastTreeTabs)}`,
      { cause: error },
    )
  }
}

async function onlyTrackedTab(title) {
  const tree = await sessionTree.backgroundTreeSnapshot()
  for (const windowItem of windowsInTree(tree)) {
    const tab = tabsInWindow(windowItem).find((item) => item.title === title)
    if (tab) return { tab, window: windowItem }
  }
  throw new Error(`Expected tracked tab "${title}".`)
}

async function onlyOpenTreeWindow() {
  const tree = await sessionTree.backgroundTreeSnapshot()
  const windows = openWindowsInTree(tree)
  if (windows.length !== 1) {
    throw new Error(
      `Expected one open tree window, received ${windows.length}.`,
    )
  }
  return windows[0]
}

async function trackedWindowPosition(windowUid) {
  const tree = await sessionTree.backgroundTreeSnapshot()
  const windowItem = windowsInTree(tree).find((item) => item.uid === windowUid)
  if (!windowItem?.windowPosition) {
    throw new Error(`Expected stored bounds for window ${windowUid}.`)
  }
  return windowItem.windowPosition
}

async function updateFirefoxWindow(windowId, updateInfo) {
  const response = await browser.executeAsync(
    (targetWindowId, changes, done) => {
      window.browser.windows
        .update(targetWindowId, changes)
        .then(() => done({ ok: true }))
        .catch((error) => done({ ok: false, error: String(error) }))
    },
    windowId,
    updateInfo,
  )
  if (!response?.ok) {
    throw new Error(response?.error || 'Failed to update the Firefox window.')
  }
}

async function firefoxWindowSnapshot(windowId) {
  const response = await browser.executeAsync((targetWindowId, done) => {
    window.browser.windows
      .get(targetWindowId)
      .then((windowInfo) => done({ ok: true, windowInfo }))
      .catch((error) => done({ ok: false, error: String(error) }))
  }, windowId)
  if (!response?.ok) {
    throw new Error(response?.error || 'Failed to read the Firefox window.')
  }
  return response.windowInfo
}

async function waitForFirefoxWindowState(windowId, expectedState) {
  await browser.waitUntil(
    async () => (await firefoxWindowSnapshot(windowId)).state === expectedState,
    {
      timeoutMsg: `Expected Firefox window ${windowId} state ${expectedState}.`,
    },
  )
}

async function waitForWindowContainingNote(text) {
  let matchingWindow
  await sessionTree.waitForBackgroundTree((tree) => {
    matchingWindow = windowsInTree(tree).find((windowItem) =>
      notesInWindow(windowItem).some((note) => note.text === text),
    )
    return Boolean(matchingWindow)
  }, `Expected a window containing note "${text}".`)
  return matchingWindow
}

async function waitForTreeGroup(title) {
  let matchingWindow
  await sessionTree.waitForBackgroundTree((tree) => {
    matchingWindow = windowsInTree(tree).find((windowItem) =>
      tabsInWindow(windowItem).some((tab) => tab.tabGroup?.title === title),
    )
    return Boolean(matchingWindow)
  }, `Expected tree group "${title}".`)
  return matchingWindow
}

async function waitForNativeGroup(titles, predicate) {
  let lastSnapshot
  let lastError
  try {
    await browser.waitUntil(
      async () => {
        try {
          await browser.switchToWindow(popup.popupHandle)
          lastSnapshot = await nativeTabGroupSnapshot(titles)
          lastError = undefined
          return predicate(lastSnapshot)
        } catch (error) {
          lastError = String(error)
          return false
        }
      },
      {
        timeout: 10_000,
        timeoutMsg: 'Expected native lifecycle group.',
      },
    )
  } catch (error) {
    throw new Error(
      `Expected native lifecycle group. Last snapshot: ${JSON.stringify(lastSnapshot)}. Last error: ${lastError}`,
      { cause: error },
    )
  }
}

async function waitForPinnedState(title, expectedPinned) {
  await browser.waitUntil(
    async () => {
      const snapshot = await nativeTabGroupSnapshot([title])
      const browserTab = snapshot.tabs[0]
      const tree = await sessionTree.backgroundTreeSnapshot()
      const treeTab = windowsInTree(tree)
        .flatMap((windowItem) => tabsInWindow(windowItem))
        .find((tab) => tab.title === title)
      const browserGroupId = browserTab?.groupId ?? -1
      const treeGroupId = treeTab?.tabGroup?.id ?? -1
      return (
        browserTab?.pinned === expectedPinned &&
        treeTab?.pinned === expectedPinned &&
        treeGroupId === browserGroupId
      )
    },
    {
      timeout: 10_000,
      timeoutMsg: `Expected "${title}" pinned=${expectedPinned} in Firefox and tree.`,
    },
  )
  // The context menu reads the sidebar's copy of the tree, which trails the
  // background by one batch.
  await sessionTree.waitForSidebarTreeUpdates()
}

async function removeSavedTreeItems() {
  const tree = await sessionTree.backgroundTreeSnapshot()
  for (const windowItem of savedWindowsInTree(tree)) {
    await sessionTree.sendTreeCommand({
      action: 'closeWindow',
      windowId: windowItem.id,
      windowUid: windowItem.uid,
    })
  }
  const remaining = await sessionTree.backgroundTreeSnapshot()
  for (const windowItem of openWindowsInTree(remaining)) {
    for (const tab of tabsInWindow(windowItem)) {
      if (tab.state !== TreeItemState.Saved) continue
      await sessionTree.sendTreeCommand({
        action: 'closeTab',
        tabId: tab.id,
        tabUid: tab.uid,
      })
    }
  }
}

async function trackUnregisteredNormalHandles() {
  if (!seed || !popup) return
  const handles = await browser.getWindowHandles()
  for (const handle of handles) {
    if (handle === popup.popupHandle || seed.handles.includes(handle)) continue
    seed.handles.push(handle)
    seed.titles.push(`lifecycle-${seed.titles.length}`)
  }
}
