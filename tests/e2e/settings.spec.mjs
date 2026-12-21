import { $, $$, browser, expect } from '@wdio/globals'
import { closeOptionsPage, openOptionsPage } from './support/options-page.mjs'

describe('settings workflows', () => {
  const openOptionsHandles = new Set()
  let originalHandle
  let originalScopes = {}

  beforeEach(async () => {
    originalScopes = {}
    originalHandle = await browser.getWindowHandle()
  })

  afterEach(async () => {
    const handles = await browser.getWindowHandles()
    const settingsHandle = [...openOptionsHandles].find((handle) =>
      handles.includes(handle),
    )
    if (settingsHandle) {
      await browser.switchToWindow(settingsHandle)
      await browser.executeAsync((scopes, done) => {
        window.browser.storage.local
          .get('settings')
          .then(({ settings }) =>
            window.browser.storage.local.set({
              settings: {
                ...(settings || {}),
                showTabTitleOnHover: true,
                showTabUrlOnHover: true,
                saveTabOnClose: false,
                saveTabOnCloseIfPreviouslySaved: true,
                contextMenuDeleteDescendants: 'collapsed',
                ...scopes,
              },
            }),
          )
          .then(() => window.browser.storage.local.get('settings'))
          .then(({ settings }) => {
            delete settings.contextMenuTabItems
            return window.browser.storage.local.set({ settings })
          })
          .then(() =>
            window.browser.runtime.sendMessage({ type: 'settingsUpdated' }),
          )
          .then(() => done({ ok: true }))
          .catch((error) => done({ ok: false, error: String(error) }))
      }, originalScopes)
    }
    for (const handle of openOptionsHandles) {
      if (!handles.includes(handle)) continue
      await browser.switchToWindow(handle)
      await browser.closeWindow()
    }
    openOptionsHandles.clear()

    const remainingHandles = await browser.getWindowHandles()
    if (remainingHandles.includes(originalHandle)) {
      await browser.switchToWindow(originalHandle)
    }
  })

  it('merges edits from two options pages and synchronizes both pages', async () => {
    const first = await trackOptionsPage()
    const second = await trackOptionsPage()

    await browser.switchToWindow(first.optionsHandle)
    await first.page.setToggle('Tab title', 'Off')
    await first.page.expectStoredSetting('showTabTitleOnHover', false)

    await browser.switchToWindow(second.optionsHandle)
    await second.page.setToggle('Tab URL', 'Off')
    await second.page.expectStoredSetting('showTabUrlOnHover', false)

    await browser.switchToWindow(first.optionsHandle)
    await first.page.expectToggleActive('Tab URL', 'Off')
    await first.page.expectStoredSetting('showTabTitleOnHover', false)
    await first.page.expectStoredSetting('showTabUrlOnHover', false)

    await browser.switchToWindow(second.optionsHandle)
    await second.page.setToggle('Tab title', 'On')
    await second.page.setToggle('Tab URL', 'On')
    await second.page.expectStoredSetting('showTabTitleOnHover', true)
    await second.page.expectStoredSetting('showTabUrlOnHover', true)
  })

  it('keeps navigation highlighting aligned with clicks and scrolling', async () => {
    const options = await trackOptionsPage()

    await options.page.selectSection('settings_tabs')
    await options.page.scrollToSection('settings_favicons')

    await closeOptionsPage(options.optionsHandle, originalHandle)
    openOptionsHandles.delete(options.optionsHandle)
  })

  it('saves descendant scopes independently with arrow keys and preserves them after reload', async () => {
    const options = await trackOptionsPage()
    await options.page.selectSection('settings_context_menu')
    const keys = [
      'contextMenuDeleteDescendants',
      'duplicateTreeItemDescendants',
      'contextMenuOpenDescendants',
      'contextMenuReloadDescendants',
      'contextMenuUnloadDescendants',
      'contextMenuSaveDescendants',
      'contextMenuPinDescendants',
      'includeChildrenOfSelectedItemsWhenIndenting',
    ]
    const selector = (key) => 'input[name="descendant-scope-' + key + '"]'
    for (const key of keys)
      originalScopes[key] = await $(selector(key) + ':checked').getValue()
    const expected = { ...originalScopes }

    for (const key of keys) {
      const radios = await $$(selector(key))
      const values = await radios.map((radio) => radio.getValue())
      expect(values).toHaveLength(3)
      expect(values).toEqual(
        expect.arrayContaining(
          key === 'duplicateTreeItemDescendants'
            ? ['complete-subtree', 'collapsed', 'selected-only']
            : ['always', 'collapsed', 'never'],
        ),
      )
      const firstChoice = await radios[0].parentElement()
      await firstChoice.scrollIntoView({ block: 'center' })
      await firstChoice.click()
      await expect(radios[0]).toBeFocused()
      await options.page.expectStoredSetting(key, values[0])

      for (let index = 1; index < radios.length; index++) {
        await browser.keys('ArrowRight')
        await expect(radios[index]).toBeSelected()
        await options.page.expectStoredSetting(key, values[index])
      }
      expected[key] = values.at(-1)
      for (const otherKey of keys)
        await expect($(selector(otherKey) + ':checked')).toHaveValue(
          expected[otherKey],
        )
    }

    await browser.refresh()
    await options.page.expectLoaded()
    await options.page.selectSection('settings_context_menu')
    for (const key of keys) {
      await expect($(selector(key) + ':checked')).toHaveValue(expected[key])
      await options.page.expectStoredSetting(key, expected[key])
    }
  })

  it('hides, reorders, divides and resets context menu actions and keeps them after reload', async () => {
    const options = await trackOptionsPage()
    await options.page.selectSection('settings_context_menu')
    // Queried afresh each time: the page reloads partway through.
    const editor = () => $('.context-menu-items')
    const row = (id) => $(`.context-menu-items li[data-action-id="${id}"]`)
    const rowIds = () =>
      browser.execute(() =>
        Array.from(
          document.querySelectorAll('.context-menu-items li[data-action-id]'),
          (item) => item.getAttribute('data-action-id'),
        ),
      )
    const expectStoredTabLayout = async (check, message) => {
      await browser.waitUntil(
        async () =>
          check(
            (await options.page.storedSetting('contextMenuTabItems')) ?? [],
          ),
        { timeout: 10_000, timeoutMsg: message },
      )
    }

    await editor().$('button=Window').click()
    expect(await rowIds()).toContain('editWindowTitle')
    await editor().$('button=Tab').click()
    expect(await rowIds()).toContain('editLabel')

    const deleteToggle = await (await row('deleteTreeItem')).$('input')
    await deleteToggle.scrollIntoView({ block: 'center' })
    await deleteToggle.click()
    await expectStoredTabLayout(
      (layout) =>
        layout.some(
          (entry) => entry.id === 'deleteTreeItem' && entry.visible === false,
        ),
      'Expected Delete to be stored hidden in the tab menu.',
    )

    const saveUp = await (await row('saveTab')).$('button[data-direction="up"]')
    while ((await rowIds())[0] !== 'saveTab') await saveUp.click()
    // At the top the up arrow is disabled, so focus moves to the down arrow.
    await expect(
      await (await row('saveTab')).$('button[data-direction="down"]'),
    ).toBeFocused()
    await expectStoredTabLayout(
      (layout) => layout[0]?.id === 'saveTab',
      'Expected Save to be stored first in the tab menu.',
    )

    const addDivider = await editor().$('button=Add Divider')
    await addDivider.scrollIntoView({ block: 'center' })
    await addDivider.click()
    await expectStoredTabLayout(
      (layout) => layout.at(-1)?.id === 'divider-1',
      'Expected a divider to be stored at the end of the tab menu.',
    )

    await browser.refresh()
    await options.page.expectLoaded()
    await options.page.selectSection('settings_context_menu')
    expect((await rowIds())[0]).toBe('saveTab')
    expect((await rowIds()).at(-1)).toBe('divider-1')
    await expect(
      await (await row('deleteTreeItem')).$('input'),
    ).not.toBeSelected()

    const removeDivider = await (await row('divider-1')).$('.remove-divider')
    await removeDivider.scrollIntoView({ block: 'center' })
    await removeDivider.click()
    await expectStoredTabLayout(
      (layout) => !layout.some((entry) => entry.id === 'divider-1'),
      'Expected the divider to be removed from the tab menu.',
    )

    const reset = await editor().$('button=Reset Menu')
    await reset.scrollIntoView({ block: 'center' })
    await reset.click()
    await expectStoredTabLayout(
      (layout) =>
        layout[0]?.id === 'createNote' &&
        layout.every((entry) => entry.visible),
      'Expected the tab menu to be stored at its default.',
    )
    await expect(reset).toBeDisabled()
    await expect(await (await row('deleteTreeItem')).$('input')).toBeSelected()
  })

  it('disables dependent controls without changing their saved value', async () => {
    const options = await trackOptionsPage()
    const tabSection = await $('#settings_tabs')
    const previouslySavedOff = await tabSection.$(
      './/div[contains(concat(" ", normalize-space(@class), " "), " toggle-container ")][.//label[normalize-space()="Save it if it was previously saved"]]//button[normalize-space()="Off"]',
    )

    await previouslySavedOff.scrollIntoView({ block: 'center' })
    await previouslySavedOff.click()
    await options.page.expectStoredSetting(
      'saveTabOnCloseIfPreviouslySaved',
      false,
    )

    await options.page.setToggleByKey('saveTabsWhenTheyClose', 'on')
    await expect(previouslySavedOff).toBeDisabled()
    await options.page.expectStoredSetting(
      'saveTabOnCloseIfPreviouslySaved',
      false,
    )

    await options.page.setToggleByKey('saveTabsWhenTheyClose', 'off')
    await expect(previouslySavedOff).toBeEnabled()
    expect(await previouslySavedOff.getAttribute('class')).toContain('active')
  })

  async function trackOptionsPage() {
    const options = await openOptionsPage()
    openOptionsHandles.add(options.optionsHandle)
    return options
  }
})
