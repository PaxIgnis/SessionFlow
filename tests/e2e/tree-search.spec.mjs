import { $, browser, expect } from '@wdio/globals'
import { Key } from 'webdriverio'
import {
  readStoredSessionTree,
  reloadExtensionBackgroundPage,
  writeStoredSessionTree,
} from './support/extension-lifecycle.mjs'
import { SessionTreePage } from './support/session-tree-page.mjs'
import {
  closeSessionTreePopup,
  openSessionTreePopup,
} from './support/session-tree-popup.mjs'

const WINDOW_UID = 'search-window'
const TARGET_UID = 'search-target'

function savedTab(uid, title, overrides = {}) {
  return {
    type: 1,
    uid,
    id: -1,
    active: false,
    selected: false,
    state: 0,
    title,
    url: `https://search.test/${uid}`,
    windowUid: WINDOW_UID,
    indentLevel: 1,
    pinned: false,
    ...overrides,
  }
}

/** A collapsed window whose last tab sits inside a collapsed parent tab. */
function searchFixtureWindow() {
  return {
    type: 0,
    uid: WINDOW_UID,
    id: -1,
    title: 'Search fixture',
    incognito: false,
    selected: false,
    state: 0,
    collapsed: true,
    indentLevel: 0,
    children: [
      ...Array.from({ length: 150 }, (_, index) =>
        savedTab(`search-filler-${index}`, `Filler page ${index}`),
      ),
      savedTab('search-parent', 'Reference', {
        collapsed: true,
        isParent: true,
      }),
      savedTab(TARGET_UID, 'Zone records needle', {
        indentLevel: 2,
        parentUid: 'search-parent',
        isVisible: false,
      }),
    ],
  }
}

const searchState = () =>
  browser.execute(() => {
    const panel = document.querySelector('.tree-search-panel')
    return {
      visible: panel !== null,
      scrollTop: panel?.scrollTop ?? 0,
      count: panel?.querySelector('[role="status"]')?.textContent.trim(),
      drawn: document.querySelectorAll('[data-search-result-uid]').length,
    }
  })

// Looked up each time: closing the search removes the box from the page.
const searchInput = () => $('.tree-search-input')

describe('session tree search', () => {
  let popup
  let sessionTree

  before(async () => {
    popup = await openSessionTreePopup()
    const originalTree = await readStoredSessionTree()
    await writeStoredSessionTree([...originalTree, searchFixtureWindow()])
    await reloadExtensionBackgroundPage()
    await closeSessionTreePopup(popup.originalHandle)
    popup = await openSessionTreePopup()
    sessionTree = new SessionTreePage()
    await sessionTree.expectLoaded()
    await $(`.tree-item[drag-and-drop-id="${WINDOW_UID}"]`).waitForExist()
  })

  after(async () => {
    if (!popup) return
    await sessionTree.sendTreeCommand({
      action: 'closeWindow',
      windowId: -1,
      windowUid: WINDOW_UID,
    })
    await sessionTree.waitForBackgroundTree(
      (tree) => !tree.some((item) => item.uid === WINDOW_UID),
      'Expected the search fixture to be removed.',
    )
    await writeStoredSessionTree(await sessionTree.backgroundTreeSnapshot())
    await closeSessionTreePopup(popup.originalHandle)
  })

  it('finds a tab in collapsed parents and shows it in the tree', async () => {
    const target = $(`.tree-item[drag-and-drop-id="${TARGET_UID}"]`)
    await expect(target).not.toBeExisting()

    await expect(searchInput()).not.toBeExisting()
    await $('.search-button').click()
    await expect(searchInput()).toBeFocused()
    await searchInput().addValue('NEEDLE zone')
    const result = $(`[data-search-result-uid="${TARGET_UID}"]`)
    await result.waitForDisplayed()
    await expect(result).toHaveText(
      expect.stringContaining('Search fixture › Reference'),
    )
    expect((await searchState()).count).toBe('1 result')
    expect(
      await browser.execute(() => {
        document.querySelector('.session-root-toggle').focus()
        return document.activeElement.className
      }),
    ).toBe('tree-search-input')
    await result.click()

    await target.waitForDisplayed()
    await expect(target).toBeDisplayedInViewport()
    expect((await searchState()).visible).toBe(false)
    await expect(searchInput()).toHaveValue('NEEDLE zone')
    expect(
      await browser.execute(() =>
        document.activeElement.getAttribute('drag-and-drop-id'),
      ),
    ).toBe(TARGET_UID)
    await expect(target).toHaveElementClass('tree-item-selected')
  })

  it('returns to the same results and position, and Esc clears them', async () => {
    await $('.tree-search-close').click()
    await expect(searchInput()).not.toBeExisting()
    await browser.keys([Key.Ctrl, 'f'])
    await expect(searchInput()).toBeFocused()
    await searchInput().addValue('filler')
    await browser.waitUntil(
      async () => (await searchState()).count === '150 results',
    )
    expect((await searchState()).drawn).toBe(100)

    await browser.execute(() => {
      const panel = document.querySelector('.tree-search-panel')
      panel.scrollTop = panel.scrollHeight
    })
    await browser.waitUntil(async () => (await searchState()).drawn === 150)
    const { scrollTop } = await searchState()
    expect(scrollTop).toBeGreaterThan(0)

    await browser.execute(() => {
      const panel = document.querySelector('.tree-search-panel')
      const top = panel.getBoundingClientRect().top
      ;[...document.querySelectorAll('[data-search-result-uid]')]
        .find((row) => row.getBoundingClientRect().top > top + 20)
        .click()
    })
    await browser.waitUntil(async () => !(await searchState()).visible)

    await searchInput().click()
    await browser.waitUntil(async () => (await searchState()).visible)
    await browser.waitUntil(
      async () => Math.abs((await searchState()).scrollTop - scrollTop) <= 1,
      { timeoutMsg: 'Expected the earlier scroll position to be restored.' },
    )
    expect((await searchState()).drawn).toBe(150)

    await browser.keys(Key.Escape)
    await expect(searchInput()).not.toBeExisting()
  })

  it('keeps focus and Esc working when focus leaves the search box', async () => {
    await browser.keys([Key.Ctrl, 'f'])
    await searchInput().addValue('no such item')
    // Before the results appear, focus can still move into the tree.
    await browser.execute(() => {
      const field = document.querySelector('.tree-search-input')
      field.value = 'still no such item'
      field.dispatchEvent(new Event('input'))
      document.querySelector('.session-root-toggle').focus()
    })
    await browser.waitUntil(
      async () => (await searchState()).count === 'No results',
    )
    await expect(searchInput()).toBeFocused()

    await $('.tree-search-panel').click()
    await expect(searchInput()).not.toBeFocused()
    await browser.keys(Key.Escape)
    await expect(searchInput()).not.toBeExisting()
  })
})
