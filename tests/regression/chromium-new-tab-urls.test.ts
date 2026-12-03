import { OnCreatedQueue } from '@/services/background-on-created-queue'
import { Tree } from '@/services/background-tree'
import { privilegedPageIcon } from '@/services/favicons'
import { prepareRestorableUrl } from '@/services/utils'
import { State } from '@/types/session-tree'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeBrowser } from '../helpers/fake-browser'
import { createTab, createWindow, resetTree } from '../helpers/tree-fixtures'

/*
 * Sessions imported from Chromium browsers contain their new-tab pages.
 * Firefox cannot open any of them, so chrome://newtab/ opened Session Flow's
 * "cannot open this page" redirect, and edge://, brave://, vivaldi:// and
 * opera:// pages failed to open at all. They now open as a Firefox new tab.
 */
describe('Chromium new-tab pages', () => {
  beforeEach(() => {
    installFakeBrowser()
  })

  it.each([
    'chrome://newtab/',
    'chrome://newtab',
    'chrome://new-tab-page/',
    'chrome://new-tab-page-third-party/',
    'chrome-search://local-ntp/local-ntp.html',
    'edge://newtab/',
    'brave://newtab/',
    'vivaldi://newtab/',
    'vivaldi://startpage/',
    'chrome://vivaldi-webui/startpage',
    'opera://startpage/',
    'opera://newtab/',
    'chrome://startpage/',
    'CHROME://NEWTAB/',
    'chrome://newtab/?source=import',
    'edge://newtab/#section',
  ])('opens %s as a Firefox new tab with the new-tab icon', (url) => {
    expect(prepareRestorableUrl(url, 'New Tab')).toEqual({ kind: 'blank' })
    expect(privilegedPageIcon(url)).toBe('/icons/firefox/firefox.svg')
  })

  it.each([
    'chrome://settings/',
    'chrome://extensions/',
    'chrome://newtab-something/',
    'chrome://history/newtab',
  ])('still redirects the other Chrome page %s', (url) => {
    expect(prepareRestorableUrl(url, 'Chrome page')).toMatchObject({
      kind: 'url',
      redirected: true,
    })
  })

  it('leaves web pages that mention newtab alone', () => {
    const url = 'https://example.test/newtab'
    expect(prepareRestorableUrl(url, 'Page')).toEqual({
      kind: 'url',
      url,
      redirected: false,
    })
  })
})

/*
 * Opening a blank tab whose window was saved created the window without a
 * URL. The creation queue only expects the tabs whose URLs it passes, so
 * Firefox's own new tab was added to the tree as a second item, and both
 * items carried the same tab id.
 */
describe('opening a saved new-tab page into its saved window', () => {
  beforeEach(() => {
    installFakeBrowser()
    resetTree()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(['chrome://newtab/', 'about:newtab'])(
    'creates the window with a URL the queue expects: %s',
    async (url) => {
      const tab = createTab('new-tab' as UID, {
        id: -1,
        state: State.SAVED,
        url,
      })
      const window = createWindow('window-1' as UID, [tab], {
        id: -1,
        state: State.SAVED,
      })
      const create = vi
        .spyOn(OnCreatedQueue, 'createWindowAndWait')
        .mockResolvedValue({
          id: 40,
          tabs: [{ id: 41, windowId: 40 } as browser.tabs.Tab],
        } as browser.windows.Window)

      await Tree.openTab({ tabUid: tab.uid, windowUid: window.uid })

      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'about:blank' }),
      )
      expect(Tree.tabsByUid.get(tab.uid)?.id).toBe(41)
    },
  )
})
