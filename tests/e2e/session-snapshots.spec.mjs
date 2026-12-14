import { $, $$, browser, expect } from '@wdio/globals'
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeOptionsPage, openOptionsPage } from './support/options-page.mjs'
import { respondToFirefoxExtensionPermissionPrompt } from './support/firefox-chrome-context.mjs'
import {
  readPersistedSessionTree,
  readSnapshotAlarm,
  sendSnapshotRequest,
} from './support/session-snapshots.mjs'
import {
  SessionTreePage,
  TreeItemState,
  tabsInWindow,
  windowsInTree,
} from './support/session-tree-page.mjs'

describe('session snapshot workflows', () => {
  it('keeps Tabs Outliner group notes and shared loose-tab windows after import and reload', async () => {
    const options = await openOptionsPage()
    try {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      const treeBefore = await readPersistedSessionTree()
      const fixture = JSON.parse(
        await readFile(
          path.resolve('tests/fixtures/tabs-outliner-backup.json'),
          'utf8',
        ),
      )
      const response = await sendSnapshotRequest({
        action: 'importSessionSnapshot',
        json: JSON.stringify([
          fixture.data[0],
          [2001, { type: 'textnote', data: { note: 'Courses' } }, [0]],
          [
            2001,
            {
              type: 'savedwin',
              data: {},
              marks: {
                customTitle: 'Term',
                customFavicon: 'img/group-icon.png',
              },
            },
            [0, 0],
          ],
          [
            2001,
            { type: 'group', data: {}, marks: { customTitle: 'Subject' } },
            [0, 0, 0],
          ],
          [
            2001,
            { type: 'savedwin', data: {}, marks: { customTitle: 'Reading' } },
            [0, 0, 0, 0],
          ],
          [
            2001,
            { data: { url: 'https://example.com/reading' } },
            [0, 0, 0, 0, 0],
          ],
          [2001, { data: { url: 'https://example.com/one' } }, [0, 0, 1]],
          [2001, { data: { url: 'https://example.com/two' } }, [0, 0, 2]],
          fixture.data.at(-1),
        ]),
      })
      expect(response).toMatchObject({
        ok: true,
        data: {
          protected: true,
          counts: { windows: 2, tabs: 3, notes: 3, separators: 0 },
        },
      })
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')
      await expect($('[data-testid="snapshot-import-source"]')).toHaveText(
        expect.stringContaining('Imported from Tabs Outliner'),
      )
      const record = await sendSnapshotRequest({
        action: 'getSessionSnapshot',
        snapshotId: response.data.id,
      })
      const [courses, term, subject, reading, loose] = record.data.payload.items
      expect(term).toMatchObject({
        type: 2,
        text: 'Term',
        parentUid: courses.uid,
      })
      expect(subject).toMatchObject({ type: 2, parentUid: term.uid })
      expect(reading).toMatchObject({ type: 0, parentUid: subject.uid })
      expect(loose).toMatchObject({ type: 0, parentUid: term.uid })
      expect(loose.children.map((tab) => tab.url)).toEqual([
        'https://example.com/one',
        'https://example.com/two',
      ])
      expect(await readPersistedSessionTree()).toEqual(treeBefore)
    } finally {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' }).catch(
        () => undefined,
      )
      await closeOptionsPage(options.optionsHandle, options.originalHandle)
    }
  })

  it('imports Tab Session Manager sessions with hierarchy and a persistent protected import label', async () => {
    const options = await openOptionsPage()
    try {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')
      const treeBefore = await readPersistedSessionTree()
      const handlesBefore = await browser.getWindowHandles()
      const input = await $('[data-testid="import-snapshot-file"]')
      await browser.execute((element) => {
        element.hidden = false
      }, input)
      await input.setValue(
        path.resolve('tests/fixtures/tab-session-manager-export.json'),
      )
      await expect($('.snapshot-success-toast')).toHaveText(
        'Snapshot imported and protected.',
      )
      const list = await sendSnapshotRequest({ action: 'listSessionSnapshots' })
      expect(list.data.snapshots).toHaveLength(1)
      const imported = list.data.snapshots[0]
      expect(imported).toMatchObject({
        protected: true,
        trigger: 'import',
        containsPrivateWindows: true,
        counts: { windows: 2, tabs: 4, notes: 3, separators: 0 },
        importSummary: { source: 'tab-session-manager' },
      })
      const record = await sendSnapshotRequest({
        action: 'getSessionSnapshot',
        snapshotId: imported.id,
      })
      expect(record.data.payload.items[0]).toMatchObject({ text: 'Research' })
      const windows = record.data.payload.items.filter(
        (item) => item.type === 0,
      )
      const [parent, child] = windows[0].children
      expect(parent).toMatchObject({
        title: 'Example',
        pinned: true,
        tabGroup: { title: 'Reading', color: 'blue', collapsed: true },
      })
      expect(child).toMatchObject({
        title: 'Article',
        parentUid: parent.uid,
        indentLevel: 3,
      })
      expect(await readPersistedSessionTree()).toEqual(treeBefore)
      expect(await browser.getWindowHandles()).toEqual(handlesBefore)
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')
      await expect($('[data-testid="snapshot-import-source"]')).toHaveText(
        'Imported from Tab Session Manager',
      )
      await expect(
        $('.snapshot-entry [aria-label="Imported snapshot"]'),
      ).toBeDisplayed()
      await expect(
        $('.snapshot-entry [aria-label="Protected snapshot"]'),
      ).toBeDisplayed()
      const details = await $('[data-testid="snapshot-import-warnings"]')
      await details.$('summary').click()
      await expect(details).toHaveText(
        expect.stringContaining('Container assignments were not imported'),
      )
    } finally {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' }).catch(
        () => undefined,
      )
      await closeOptionsPage(options.optionsHandle, options.originalHandle)
    }
  })

  it('imports Session Buddy collections as a protected snapshot with a persistent source label', async () => {
    const options = await openOptionsPage()
    try {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')
      const treeBefore = await readPersistedSessionTree()
      const handlesBefore = await browser.getWindowHandles()
      const input = await $('[data-testid="import-snapshot-file"]')
      await browser.execute((element) => {
        element.hidden = false
      }, input)
      await input.setValue(
        path.resolve('tests/fixtures/session-buddy-export.json'),
      )
      await expect($('.snapshot-success-toast')).toHaveText(
        'Snapshot imported and protected.',
      )
      const list = await sendSnapshotRequest({ action: 'listSessionSnapshots' })
      expect(list.data.snapshots).toHaveLength(1)
      const imported = list.data.snapshots[0]
      expect(imported).toMatchObject({
        protected: true,
        trigger: 'import',
        containsPrivateWindows: true,
        counts: { windows: 3, tabs: 4, notes: 2, separators: 0 },
        importSummary: { source: 'session-buddy' },
      })
      const record = await sendSnapshotRequest({
        action: 'getSessionSnapshot',
        snapshotId: imported.id,
      })
      expect(record.data.payload.items[0]).toMatchObject({ text: 'Research' })
      const windows = record.data.payload.items.filter(
        (item) => item.type === 0,
      )
      expect(windows.map((window) => window.title)).toEqual([
        'Reading',
        'Private reading',
        'Browser',
      ])
      expect(windows[0].children[0]).toMatchObject({
        title: 'Example article',
        customLabel: 'Read this first',
        pinned: true,
      })
      expect(await readPersistedSessionTree()).toEqual(treeBefore)
      expect(await browser.getWindowHandles()).toEqual(handlesBefore)
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')
      await expect($('[data-testid="snapshot-import-source"]')).toHaveText(
        'Imported from Session Buddy',
      )
      await expect(
        $('.snapshot-entry [aria-label="Imported snapshot"]'),
      ).toBeDisplayed()
      await expect(
        $('.snapshot-entry [aria-label="Protected snapshot"]'),
      ).toBeDisplayed()
      const details = await $('[data-testid="snapshot-import-warnings"]')
      await details.$('summary').click()
      await expect(details).toHaveText(
        expect.stringContaining('Collections were preserved as note branches'),
      )
    } finally {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' }).catch(
        () => undefined,
      )
      await closeOptionsPage(options.optionsHandle, options.originalHandle)
    }
  })

  it('imports a Tabs Outliner backup and retains its conversion details after reload', async () => {
    const options = await openOptionsPage()
    try {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')
      const treeBefore = await readPersistedSessionTree()
      const handlesBefore = await browser.getWindowHandles()
      const fixturePath = path.resolve(
        'tests/fixtures/tabs-outliner-backup.json',
      )
      const input = await $('[data-testid="import-snapshot-file"]')
      await browser.execute((element) => {
        element.hidden = false
      }, input)
      await input.setValue(fixturePath)
      await expect($('.snapshot-success-toast')).toHaveText(
        'Snapshot imported and protected.',
      )
      const list = await sendSnapshotRequest({ action: 'listSessionSnapshots' })
      expect(list.data.snapshots).toHaveLength(1)
      const imported = list.data.snapshots[0]
      expect(imported).toMatchObject({
        protected: true,
        trigger: 'import',
        counts: { windows: 3, tabs: 4, notes: 4, separators: 1 },
        importSummary: {
          source: 'tabs-outliner',
          sourceCreatedAt: 1700000000000,
        },
      })
      const record = await sendSnapshotRequest({
        action: 'getSessionSnapshot',
        snapshotId: imported.id,
      })
      const windows = record.data.payload.items.filter(
        (item) => item.type === 0,
      )
      expect(windows.map((window) => window.title)).toEqual([
        'Main',
        'Nested',
        'Deep',
      ])
      expect(windows[0].children[0].url).toBe('https://example.com/a')
      expect(
        windows.every((window) => window.parentUid === windows[0].parentUid),
      ).toBe(true)
      expect(await readPersistedSessionTree()).toEqual(treeBefore)
      expect(await browser.getWindowHandles()).toEqual(handlesBefore)
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')
      await expect($('[data-testid="snapshot-import-source"]')).toHaveText(
        expect.stringContaining('Imported from Tabs Outliner'),
      )
      await expect(
        $('.snapshot-entry [aria-label="Imported snapshot"]'),
      ).toBeDisplayed()
      await expect(
        $('.snapshot-entry [aria-label="Protected snapshot"]'),
      ).toBeDisplayed()
      const details = await $('[data-testid="snapshot-import-warnings"]')
      await details.$('summary').click()
      await expect(details).toHaveText(
        expect.stringContaining(
          'Nested windows were moved below their containing window as siblings. (2)',
        ),
      )

      // The older, unwrapped DevTools dump uses the same adapter through the runtime API.
      const backup = JSON.parse(await readFile(fixturePath, 'utf8'))
      const rawImport = await sendSnapshotRequest({
        action: 'importSessionSnapshot',
        json: JSON.stringify(backup.data),
      })
      expect(rawImport.ok).toBe(true)
      expect(rawImport.data.importSummary).toEqual(imported.importSummary)
    } finally {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' }).catch(
        () => undefined,
      )
      await closeOptionsPage(options.optionsHandle, options.originalHandle)
    }
  })

  it('imports a JSON file as a protected snapshot and rejects invalid files', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'session-flow-import-'))
    const options = await openOptionsPage()
    try {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      const created = await sendSnapshotRequest({
        action: 'createSessionSnapshot',
      })
      const exported = await sendSnapshotRequest({
        action: 'getSessionSnapshotExport',
        snapshotId: created.data.id,
      })
      expect(exported.ok).toBe(true)
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')
      await expect($('[data-testid="import-snapshot"]')).toBeEnabled()
      const treeBefore = await readPersistedSessionTree()
      const handlesBefore = await browser.getWindowHandles()
      const filePath = path.join(directory, 'snapshot.json')
      const input = await $('[data-testid="import-snapshot-file"]')
      // WebDriver supplies the file directly instead of interacting with the OS dialog.
      await browser.execute((element) => {
        element.hidden = false
      }, input)
      await writeFile(filePath, '{', 'utf8')
      await input.setValue(filePath)
      await expect($('[role="dialog"]')).toHaveText(
        expect.stringContaining('not a valid snapshot file'),
      )
      expect(
        (await sendSnapshotRequest({ action: 'listSessionSnapshots' })).data
          .snapshots,
      ).toHaveLength(0)
      await $('button=Dismiss').click()

      await writeFile(filePath, JSON.stringify(exported.data), 'utf8')
      await input.setValue(filePath)
      await expect($('.snapshot-success-toast')).toHaveText(
        'Snapshot imported and protected.',
      )
      const list = await sendSnapshotRequest({ action: 'listSessionSnapshots' })
      expect(list.data.snapshots).toHaveLength(1)
      const imported = list.data.snapshots[0]
      expect(imported).toMatchObject({
        trigger: 'import',
        protected: true,
        available: true,
        counts: exported.data.metadata.counts,
      })
      expect(imported.id).not.toBe(exported.data.metadata.id)
      await expect(
        $('.snapshot-entry.active [aria-label="Protected snapshot"]'),
      ).toBeDisplayed()
      await expect(
        $('.snapshot-entry.active [aria-label="Imported snapshot"]'),
      ).toBeDisplayed()
      await expect($('.snapshot-preview')).toBeDisplayed()
      const record = await sendSnapshotRequest({
        action: 'getSessionSnapshot',
        snapshotId: imported.id,
      })
      expect(record.data.payload).toEqual(exported.data.payload)
      expect(await readPersistedSessionTree()).toEqual(treeBefore)
      expect(await browser.getWindowHandles()).toHaveLength(
        handlesBefore.length,
      )
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')
      await expect(
        $('.snapshot-entry [aria-label="Protected snapshot"]'),
      ).toBeDisplayed()
      await expect(
        $('.snapshot-entry [aria-label="Imported snapshot"]'),
      ).toBeDisplayed()
      const recordActions = await $('.snapshot-record-actions')
      await (await recordActions.$('button=Unprotect')).click()
      await expect(
        $('.snapshot-entry [aria-label="Protected snapshot"]'),
      ).not.toBeExisting()
      await expect(
        $('.snapshot-entry [aria-label="Imported snapshot"]'),
      ).toBeDisplayed()
    } finally {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' }).catch(
        () => undefined,
      )
      await closeOptionsPage(options.optionsHandle, options.originalHandle)
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('creates, browses, exports, and restores a protected manual snapshot', async () => {
    const options = await openOptionsPage()
    try {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')

      const section = await $('#settings_snapshots')
      await expect(section).toBeDisplayed()
      const createButton = await $('[data-testid="create-snapshot"]')
      await expect(createButton).toBeEnabled()
      await createButton.click()

      const snapshotEntry = await $('.snapshot-entry')
      await browser.waitUntil(() => snapshotEntry.isDisplayed(), {
        timeout: 15_000,
        timeoutMsg: 'Expected the manual snapshot to appear in Storage.',
      })
      await expect($('.snapshot-preview')).toBeDisplayed()

      const list = await sendSnapshotRequest({ action: 'listSessionSnapshots' })
      expect(list.ok).toBe(true)
      expect(list.data.snapshots).toHaveLength(1)
      expect(list.data.snapshots[0]).toMatchObject({
        trigger: 'manual',
        protected: true,
        available: true,
      })
      const snapshotId = list.data.snapshots[0].id
      expect(await snapshotEntry.$$('button')).toHaveLength(0)
      await expect(
        snapshotEntry.$('[aria-label="Imported snapshot"]'),
      ).not.toBeExisting()

      let recordActions = await $('.snapshot-record-actions')
      await (await recordActions.$('button=Unprotect')).click()
      await browser.waitUntil(
        async () => {
          const current = await sendSnapshotRequest({
            action: 'listSessionSnapshots',
          })
          return current.data.snapshots[0]?.protected === false
        },
        { timeout: 10_000, timeoutMsg: 'Expected snapshot to be unprotected.' },
      )
      recordActions = await $('.snapshot-record-actions')
      await (await recordActions.$('button=Protect')).click()
      await browser.waitUntil(
        async () => {
          const current = await sendSnapshotRequest({
            action: 'listSessionSnapshots',
          })
          return current.data.snapshots[0]?.protected === true
        },
        { timeout: 10_000, timeoutMsg: 'Expected snapshot to be protected.' },
      )

      const exported = await sendSnapshotRequest({
        action: 'getSessionSnapshotExport',
        snapshotId,
      })
      expect(exported).toMatchObject({
        ok: true,
        data: {
          format: 'session-flow-snapshot',
          schemaVersion: 1,
          metadata: { id: snapshotId },
        },
      })

      const selectedActions = await $('.snapshot-selected-actions')
      await browser.execute(() =>
        browser.permissions.remove({ permissions: ['clipboardWrite'] }),
      )
      expect(
        await browser.execute(() =>
          browser.permissions.contains({ permissions: ['clipboardWrite'] }),
        ),
      ).toBe(false)
      await (await selectedActions.$('button=Copy JSON')).click()
      await respondToFirefoxExtensionPermissionPrompt(false)
      const permissionError = await $('[role="dialog"]')
      await expect(permissionError).toBeDisplayed()
      await expect(permissionError).toHaveText(
        expect.stringContaining(
          await browser.execute(() =>
            browser.i18n.getMessage('clipboardWritePermissionDenied'),
          ),
        ),
      )
      await (await permissionError.$('button=Dismiss')).click()
      await expect(selectedActions.$('button=Save as JSON')).toBeEnabled()

      await (await selectedActions.$('button=Copy JSON')).click()
      await respondToFirefoxExtensionPermissionPrompt(true)
      const successToast = await $('.snapshot-success-toast')
      await expect(successToast).toBeDisplayed()
      await expect(successToast).toHaveText('Snapshot JSON copied.')
      expect(
        await browser.execute(() =>
          browser.permissions.contains({ permissions: ['clipboardWrite'] }),
        ),
      ).toBe(true)
      await browser.waitUntil(async () => !(await successToast.isDisplayed()), {
        timeout: 5_000,
        timeoutMsg: 'Expected the snapshot success toast to disappear.',
      })

      const handlesBefore = await browser.getWindowHandles()
      const activeTreeBefore = await readPersistedSessionTree()
      const restored = await sendSnapshotRequest({
        action: 'restoreSessionSnapshot',
        snapshotId,
        mode: 'all',
        selectedUids: [],
        allowWithoutSafetySnapshot: false,
      })

      expect(restored.ok).toBe(true)
      const activeTreeAfter = await readPersistedSessionTree()
      expect(activeTreeAfter.length).toBeGreaterThan(activeTreeBefore.length)
      expect(await browser.getWindowHandles()).toEqual(handlesBefore)

      await (await $('button=Delete all snapshots')).click()
      const deleteDialog = await $('[role="dialog"]')
      await expect(deleteDialog).toBeDisplayed()
      await (await deleteDialog.$('button=Delete All')).click()
      await browser.waitUntil(
        async () => {
          const current = await sendSnapshotRequest({
            action: 'listSessionSnapshots',
          })
          return current.data.snapshots.length === 0
        },
        {
          timeout: 10_000,
          timeoutMsg: 'Expected all snapshots to be deleted.',
        },
      )
    } finally {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      await closeOptionsPage(options.optionsHandle, options.originalHandle)
    }
  })

  it('maximizes the snapshot browser over the page and restores it without losing the selection', async () => {
    const options = await openOptionsPage()
    try {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')

      await (await $('[data-testid="create-snapshot"]')).click()
      const snapshotEntry = await $('.snapshot-entry')
      await browser.waitUntil(() => snapshotEntry.isDisplayed(), {
        timeout: 15_000,
        timeoutMsg: 'Expected the manual snapshot to appear.',
      })
      await snapshotEntry.click()
      await expect($('.snapshot-detail-head')).toBeDisplayed()

      const frame = await $('[data-testid="snapshot-browser"]')
      const toggle = await $('[data-testid="toggle-snapshot-browser-size"]')
      const inlineSize = await frame.getSize()
      await expect(toggle).toHaveAttribute('aria-pressed', 'false')

      await toggle.click()
      await expect(frame).toHaveElementClass('is-maximized')
      await expect(toggle).toHaveAttribute('aria-pressed', 'true')
      const viewport = await browser.execute(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
      }))
      const maximizedSize = await frame.getSize()
      expect(maximizedSize.height).toBeGreaterThan(inlineSize.height)
      expect(maximizedSize.width).toBeGreaterThan(inlineSize.width)
      expect(maximizedSize.width).toBeLessThanOrEqual(viewport.width)
      expect(maximizedSize.height).toBeLessThanOrEqual(viewport.height)
      await expect($('.snapshot-entry.active')).toBeExisting()

      // A confirmation opened from the maximized browser stacks above it,
      // and Escape while it is open leaves the browser maximized.
      await (await $('button=Delete this snapshot')).click()
      const dialog = await $('[role="dialog"]')
      await expect(dialog).toBeDisplayed()
      await browser.keys('Escape')
      await expect(frame).toHaveElementClass('is-maximized')
      await (await dialog.$('button=Cancel')).click()
      await expect(dialog).not.toBeExisting()

      await browser.keys('Escape')
      await expect(frame).not.toHaveElementClass('is-maximized')
      await expect(
        $('[data-testid="snapshot-browser-backdrop"]'),
      ).not.toBeExisting()
      await expect($('.snapshot-entry.active')).toBeExisting()
      expect((await frame.getSize()).height).toBe(inlineSize.height)

      // Clicking the dimmed page around the browser also restores it.
      await toggle.click()
      const backdrop = await $('[data-testid="snapshot-browser-backdrop"]')
      await expect(backdrop).toBeDisplayed()
      const backdropSize = await backdrop.getSize()
      await backdrop.click({
        x: -Math.floor(backdropSize.width / 2) + 8,
        y: -Math.floor(backdropSize.height / 2) + 8,
      })
      await expect(frame).not.toHaveElementClass('is-maximized')

      await toggle.click()
      await toggle.click()
      await expect(frame).not.toHaveElementClass('is-maximized')
    } finally {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      await closeOptionsPage(options.optionsHandle, options.originalHandle)
    }
  })

  it('opens a restored window past tabs Firefox refuses and leaves them saved', async () => {
    const BLOB_FIRST = 'blob:https://first.example.test/'
    const BLOB_LATER = 'blob:https://later.example.test/'
    const OPENABLE_FIRST = 'http://127.0.0.1:9/after-first-blob'
    const OPENABLE_LAST = 'http://127.0.0.1:9/after-later-blob'
    const options = await openOptionsPage()
    const tree = new SessionTreePage()
    let openedWindowUid
    try {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      const fixture = JSON.parse(
        await readFile(
          path.resolve('tests/fixtures/tabs-outliner-backup.json'),
          'utf8',
        ),
      )
      const imported = await sendSnapshotRequest({
        action: 'importSessionSnapshot',
        json: JSON.stringify([
          fixture.data[0],
          [
            2001,
            { type: 'savedwin', data: {}, marks: { customTitle: 'Blob' } },
            [0],
          ],
          [2001, { data: { url: BLOB_FIRST } }, [0, 0]],
          [2001, { data: { url: OPENABLE_FIRST } }, [0, 1]],
          [2001, { data: { url: BLOB_LATER } }, [0, 2]],
          [2001, { data: { url: OPENABLE_LAST } }, [0, 3]],
          fixture.data.at(-1),
        ]),
      })
      expect(imported.ok).toBe(true)
      const restored = await sendSnapshotRequest({
        action: 'restoreSessionSnapshot',
        snapshotId: imported.data.id,
        mode: 'all',
        selectedUids: [],
        allowWithoutSafetySnapshot: true,
      })
      expect(restored.ok).toBe(true)

      const findWindow = (items) =>
        windowsInTree(items).find((windowItem) =>
          tabsInWindow(windowItem).some((tab) => tab.url === BLOB_FIRST),
        )
      const savedWindow = findWindow(await tree.backgroundTreeSnapshot())
      expect(savedWindow?.state).toBe(TreeItemState.Saved)
      openedWindowUid = savedWindow.uid

      await tree.sendTreeCommand({
        action: 'openWindow',
        windowUid: savedWindow.uid,
      })

      await tree.waitForBackgroundTree((items) => {
        const current = findWindow(items)
        if (current?.state !== TreeItemState.Open) return false
        const states = Object.fromEntries(
          tabsInWindow(current).map((tab) => [tab.url, tab.state]),
        )
        return (
          states[BLOB_FIRST] === TreeItemState.Saved &&
          states[BLOB_LATER] === TreeItemState.Saved &&
          states[OPENABLE_FIRST] !== TreeItemState.Saved &&
          states[OPENABLE_LAST] !== TreeItemState.Saved
        )
      }, 'Expected the window to open with its refused blob tabs left saved.')
    } finally {
      if (openedWindowUid) {
        const current = windowsInTree(await tree.backgroundTreeSnapshot()).find(
          (windowItem) => windowItem.uid === openedWindowUid,
        )
        if (current) {
          await tree
            .sendTreeCommand({
              action: 'closeWindow',
              windowId: current.id,
              windowUid: current.uid,
            })
            .catch(() => undefined)
        }
      }
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      await closeOptionsPage(options.optionsHandle, options.originalHandle)
    }
  })

  it('restores one selected child inside a minimal saved window', async () => {
    const options = await openOptionsPage()
    try {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      const created = await sendSnapshotRequest({
        action: 'createSessionSnapshot',
      })
      expect(created.ok).toBe(true)
      const snapshot = await sendSnapshotRequest({
        action: 'getSessionSnapshot',
        snapshotId: created.data.id,
      })
      expect(snapshot.ok).toBe(true)
      const sourceWindow = snapshot.data.payload.items.find(
        (item) => item.type === 0 && item.children.length > 0,
      )
      expect(sourceWindow).toBeDefined()
      const sourceChild = sourceWindow.children[0]

      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')
      const flattenedItems = snapshot.data.payload.items.flatMap((item) =>
        item.type === 0 ? [item, ...item.children] : [item],
      )
      const windowCheckboxIndex = flattenedItems.findIndex(
        (item) => item.uid === sourceWindow.uid,
      )
      const checkboxIndex = flattenedItems.findIndex(
        (item) => item.uid === sourceChild.uid,
      )
      const treeItems = await $$('.snapshot-tree .tree-item')
      const windowRow = treeItems[windowCheckboxIndex]
      const collapseButton = await windowRow.$('.tree-item-action-button')
      const collapseArrow = await collapseButton.$('.collapse-arrow')
      if ((await collapseArrow.getAttribute('class')).includes('collapsed')) {
        await collapseButton.click()
      }
      await collapseButton.click()

      const windowCheckbox = await windowRow.$('.snapshot-tree-checkbox')
      await windowCheckbox.click()
      expect(await windowCheckbox.getProperty('indeterminate')).toBe(false)
      expect(await windowCheckbox.isSelected()).toBe(true)

      await collapseButton.click()
      let checkboxes = await $$('.snapshot-tree-checkbox')
      expect(await checkboxes[checkboxIndex].isSelected()).toBe(true)

      await windowCheckbox.click()
      expect(await windowCheckbox.getProperty('indeterminate')).toBe(false)
      expect(await windowCheckbox.isSelected()).toBe(false)

      checkboxes = await $$('.snapshot-tree-checkbox')
      expect(await checkboxes[checkboxIndex].isSelected()).toBe(false)
      expect(checkboxIndex).toBeGreaterThanOrEqual(0)
      expect(checkboxIndex).toBeLessThan(checkboxes.length)
      const selectableRows = await $$('.snapshot-tree .tree-item')
      await (
        await selectableRows[checkboxIndex].$('.tree-item-content')
      ).click()
      checkboxes = await $$('.snapshot-tree-checkbox')
      await expect(checkboxes[checkboxIndex]).toBeSelected()

      const treeBefore = await readPersistedSessionTree()
      const handlesBefore = await browser.getWindowHandles()

      await (await $('button=Restore 1 item')).click()
      const restoreDialog = await $('[role="dialog"]')
      await expect(restoreDialog).toBeDisplayed()
      await expect(restoreDialog).toHaveText(
        expect.stringContaining('Append 1 window'),
      )
      await (await restoreDialog.$('button=Restore 1 item')).click()
      const restoreToast = await $('.snapshot-success-toast')
      await expect(restoreToast).toBeDisplayed()
      await expect(restoreToast).toHaveText(
        expect.stringContaining('Restored 1 window'),
      )

      const treeAfter = await readPersistedSessionTree()
      const previousUids = new Set(treeBefore.map((item) => item.uid))
      const restoredWindows = treeAfter.filter(
        (item) =>
          !previousUids.has(item.uid) &&
          item.type === 0 &&
          item.id === -1 &&
          item.state === 0,
      )
      expect(restoredWindows).toHaveLength(1)
      const restoredWindow = restoredWindows[0]
      expect(restoredWindow.uid).not.toBe(sourceWindow.uid)
      expect(restoredWindow.children).toHaveLength(1)
      expect(restoredWindow.children[0]).toMatchObject({
        type: sourceChild.type,
        indentLevel: 1,
      })
      expect(restoredWindow.children[0].uid).not.toBe(sourceChild.uid)
      expect(await browser.getWindowHandles()).toEqual(handlesBefore)
    } finally {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      await closeOptionsPage(options.optionsHandle, options.originalHandle)
    }
  })

  it('asks before a tighter retention policy deletes snapshots and shows storage usage', async () => {
    const options = await openOptionsPage()
    try {
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      // Unprotected snapshots taken moments apart, with no rolling window, so
      // only the newest-count rule decides what survives.
      await storeSettings({
        protectManualSessionSnapshots: false,
        sessionSnapshotKeepRecentHours: 0,
      })
      for (let index = 0; index < 3; index += 1) {
        const created = await sendSnapshotRequest({
          action: 'createSessionSnapshot',
        })
        expect(created).toMatchObject({ ok: true, data: { protected: false } })
      }
      await browser.refresh()
      await options.page.expectLoaded()
      await options.page.selectSection('settings_snapshots')
      await expect($$('.snapshot-entry')).toBeElementsArrayOfSize(3)

      const newest = await $(
        '//div[contains(@class, "number-container")][.//label[normalize-space()="Newest snapshots"]]//input[@type="number"]',
      )
      const setNewest = async (value) => {
        await newest.click()
        await browser.keys(['Control', 'a'])
        await browser.keys(value)
      }
      // The check runs once typing settles, and each confirmation is a new
      // element, so look the dialog up afresh every time.
      const retentionDialog = async () => {
        await browser.waitUntil(
          async () => (await $('[role="dialog"]')).isDisplayed(),
          {
            timeout: 10_000,
            timeoutMsg: 'Expected the retention confirmation dialog.',
          },
        )
        return $('[role="dialog"]')
      }

      await setNewest('1')
      const cancelled = await retentionDialog()
      await expect(cancelled).toHaveText(
        expect.stringContaining('2 snapshots will be deleted now'),
      )
      await cancelled.$('button=Cancel').click()
      await expect(newest).toHaveValue('10')
      await expect($$('.snapshot-entry')).toBeElementsArrayOfSize(3)

      // Saving another setting before the check runs must not save, and
      // prune against, the unconfirmed limit.
      await setNewest('1')
      await options.page.setToggle('Include private windows', 'On')
      await options.page.expectStoredSetting(
        'includePrivateWindowsInSessionSnapshots',
        true,
      )
      const raced = await retentionDialog()
      const listedWhileAsking = await sendSnapshotRequest({
        action: 'listSessionSnapshots',
      })
      expect(listedWhileAsking.data.snapshots).toHaveLength(3)
      await options.page.expectStoredSetting('sessionSnapshotKeepNewest', 10)
      await raced.$('button=Cancel').click()
      await expect(newest).toHaveValue('10')

      await setNewest('1')
      const confirmed = await retentionDialog()
      await confirmed.$('button=Delete').click()
      await options.page.expectStoredSetting('sessionSnapshotKeepNewest', 1)
      await browser.waitUntil(
        async () => (await $$('.snapshot-entry')).length === 1,
        {
          timeout: 10_000,
          timeoutMsg: 'Expected only the newest snapshot to remain.',
        },
      )
      const listed = await sendSnapshotRequest({
        action: 'listSessionSnapshots',
      })
      expect(listed.data.snapshots).toHaveLength(1)

      await options.page.selectSection('settings_storage')
      const snapshotUsage = await $(
        '[data-testid="storage-usage"] [data-category="snapshots"] .storage-usage-bytes',
      )
      await browser.waitUntil(
        async () => /\d/.test(await snapshotUsage.getText()),
        {
          timeout: 10_000,
          timeoutMsg: 'Expected the Storage section to measure snapshots.',
        },
      )
    } finally {
      await storeSettings({
        protectManualSessionSnapshots: true,
        includePrivateWindowsInSessionSnapshots: false,
        sessionSnapshotKeepRecentHours: 6,
        sessionSnapshotKeepNewest: 10,
      })
      await sendSnapshotRequest({ action: 'clearSessionSnapshots' })
      await closeOptionsPage(options.optionsHandle, options.originalHandle)
    }
  })

  it('persists interval settings and reschedules the snapshot alarm', async () => {
    const options = await openOptionsPage()
    try {
      await options.page.selectSection('settings_snapshots')
      const interval = await $(
        '//div[contains(@class, "number-container")][.//label[normalize-space()="Snapshot every"]]',
      )
      const hours = await interval.$('button=Hours')
      await hours.click()
      await options.page.expectStoredSetting(
        'sessionSnapshotIntervalUnit',
        'hours',
      )
      const input = await interval.$('input[type="number"]')
      await input.click()
      await browser.keys(['Control', 'a'])
      await browser.keys('2')
      await options.page.expectStoredSetting('sessionSnapshotInterval', 2)

      await browser.waitUntil(
        async () => (await readSnapshotAlarm())?.periodInMinutes === 120,
        {
          timeout: 10_000,
          timeoutMsg:
            'Expected the snapshot alarm to repeat every 120 minutes.',
        },
      )
    } finally {
      await browser.executeAsync((done) => {
        window.browser.storage.local
          .get('settings')
          .then(({ settings }) =>
            window.browser.storage.local.set({
              settings: {
                ...(settings || {}),
                sessionSnapshotInterval: 30,
                sessionSnapshotIntervalUnit: 'minutes',
              },
            }),
          )
          .then(() =>
            window.browser.runtime.sendMessage({ type: 'settingsUpdated' }),
          )
          .then(() => done({ ok: true }))
          .catch((error) => done({ ok: false, error: String(error) }))
      })
      await closeOptionsPage(options.optionsHandle, options.originalHandle)
    }
  })
})

function storeSettings(patch) {
  return browser.executeAsync((values, done) => {
    window.browser.storage.local
      .get('settings')
      .then(({ settings }) =>
        window.browser.storage.local.set({
          settings: { ...(settings || {}), ...values },
        }),
      )
      .then(() =>
        window.browser.runtime.sendMessage({ type: 'settingsUpdated' }),
      )
      .then(() => done({ ok: true }))
      .catch((error) => done({ ok: false, error: String(error) }))
  }, patch)
}
