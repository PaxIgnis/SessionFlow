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
    const fixture = (await sessionTree.backgroundTreeSnapshot()).find(
      (item) => item.uid === WINDOW_UID,
    )
    await sessionTree.sendTreeCommand({
      action: 'closeWindow',
      windowId: fixture.id,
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

  it('closes with a second click on the search button, but not with Ctrl+F', async () => {
    const button = () => $('.search-button')
    await button().click()
    await searchInput().addValue('filler')
    await browser.waitUntil(async () => (await searchState()).visible)
    await expect(button()).toHaveAttribute('aria-label', 'Close search')

    await browser.keys([Key.Ctrl, 'f'])
    await expect(searchInput()).toBeFocused()
    await expect(searchInput()).toHaveValue('filler')

    await button().click()
    await expect(searchInput()).not.toBeExisting()
    expect((await searchState()).visible).toBe(false)
    await expect(button()).toHaveAttribute(
      'aria-label',
      'Search tabs, windows and notes',
    )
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

  it('filters results and moves through them with the keyboard', async () => {
    const focusedResult = () =>
      browser.execute(() =>
        document.activeElement.getAttribute('data-search-result-uid'),
      )
    await browser.keys([Key.Ctrl, 'f'])
    await searchInput().addValue('search.test')
    await browser.waitUntil(
      async () => (await searchState()).count === '152 results',
    )

    await $('[data-search-type="notes"]').click()
    await $('.tree-search-clear-filters').waitForDisplayed()
    // From Notes: Any, Open, Saved, then the button.
    for (let step = 0; step < 4; step++) await browser.keys(Key.Tab)
    await expect($('.tree-search-clear-filters')).toBeFocused()
    await browser.keys(Key.Enter)
    await expect(searchInput()).toBeFocused()
    await $('[data-search-state="saved"]').click()
    expect((await searchState()).count).toBe('152 results')

    await searchInput().click()
    await browser.keys(Key.ArrowDown)
    expect(await focusedResult()).toBe('search-filler-0')
    await browser.keys(Key.ArrowDown)
    expect(await focusedResult()).toBe('search-filler-1')
    await browser.keys([Key.ArrowUp])
    await browser.keys([Key.ArrowUp])
    await expect(searchInput()).toBeFocused()

    // Past the last drawn result, the next part of the list is drawn.
    await browser.keys(Key.ArrowDown)
    await browser.keys(Key.End)
    await browser.keys(Key.ArrowDown)
    await browser.waitUntil(async () =>
      /^search-filler-1\d\d$/.test(await focusedResult()),
    )

    await browser.keys(Key.Enter)
    await browser.waitUntil(async () => !(await searchState()).visible)
    await browser.keys(Key.Escape)
    await expect(searchInput()).not.toBeExisting()
  })

  it('does not show the first result when Enter is held in the search box', async () => {
    await browser.keys([Key.Ctrl, 'f'])
    await searchInput().addValue('filler')
    const held = browser.action('key').down(Key.Enter)
    for (let repeat = 0; repeat < 5; repeat++) held.pause(50).down(Key.Enter)
    await held.up(Key.Enter).perform()

    expect((await searchState()).visible).toBe(true)
    await browser.keys(Key.Enter)
    await browser.waitUntil(async () => !(await searchState()).visible)
    await browser.keys(Key.Escape)
  })

  it('opens a saved tab from its result with Ctrl+Enter', async () => {
    await browser.keys([Key.Ctrl, 'f'])
    await searchInput().addValue('Filler page 7')
    await browser.keys(Key.Enter)
    await browser.keys([Key.Ctrl, Key.Enter])
    await sessionTree.waitForBackgroundTree(
      (tree) =>
        tree
          .flatMap((item) => item.children ?? [])
          .some((item) => item.uid === 'search-filler-7' && item.state !== 0),
      'Expected the search result to be opened.',
    )
  })
})
