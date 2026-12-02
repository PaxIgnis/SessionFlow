import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { ModalState, closeModal } from '@/services/modal-state'
import { Settings } from '@/services/settings'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeBrowser } from '../helpers/fake-browser'
import {
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../helpers/foreground-tree-fixtures'

const sendTreeCommand = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('@/services/runtime-port-service', () => ({ sendTreeCommand }))
vi.mock('@/services/utils', () => ({
  isPrivateWindowAccessAllowed: vi.fn().mockResolvedValue(true),
}))

/*
 * Opening a selection of saved tabs loaded every tab, ignoring "open saved
 * windows lazily". Opening a saved window loads its first tab and opens the
 * rest unloaded; opening a selection now does the same.
 */
describe('opening several saved tabs', () => {
  beforeEach(() => {
    installFakeBrowser()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
    closeModal()
    sendTreeCommand.mockClear()
  })

  function threeSavedTabs() {
    const tabs = ['tab-1', 'tab-2', 'tab-3'].map((uid) =>
      makeForegroundTab(uid as UID),
    )
    resetForegroundTree([makeForegroundWindow('window-1' as UID, tabs)])
    return tabs
  }

  function sentDiscarded(): Array<[string, boolean]> {
    return sendTreeCommand.mock.calls.map(([message]) => [
      message.tabUid,
      message.discarded === true,
    ])
  }

  it('loads the first tab and opens the rest unloaded when the setting is on', async () => {
    const { openTabs } = await import('@/services/foreground-messages')
    Settings.values.openWindowWithTabsDiscarded = true

    await openTabs(threeSavedTabs())

    expect(sentDiscarded()).toEqual([
      ['tab-1', false],
      ['tab-2', true],
      ['tab-3', true],
    ])
  })

  it('loads every tab when the setting is off', async () => {
    const { openTabs } = await import('@/services/foreground-messages')
    Settings.values.openWindowWithTabsDiscarded = false

    await openTabs(threeSavedTabs())

    expect(sentDiscarded()).toEqual([
      ['tab-1', false],
      ['tab-2', false],
      ['tab-3', false],
    ])
  })

  it('keeps the unloaded choice through container recovery', async () => {
    const { openTabs, resolveContainerRecoveryModal } =
      await import('@/services/foreground-messages')
    Settings.values.openWindowWithTabsDiscarded = true
    const container = {
      cookieStoreId: 'firefox-container-gone',
      name: 'Gone',
      color: 'blue',
      colorCode: '#37adff',
      icon: 'briefcase',
    }
    const tabs = ['tab-1', 'tab-2'].map((uid) =>
      makeForegroundTab(uid as UID, { container }),
    )
    resetForegroundTree([makeForegroundWindow('window-1' as UID, tabs)])

    await openTabs(tabs)
    await vi.waitFor(() => {
      expect(ModalState.active?.kind).toBe('containerRecovery')
    })
    await resolveContainerRecoveryModal('without-container')

    expect(sentDiscarded()).toEqual([
      ['tab-1', false],
      ['tab-2', true],
    ])
  })
})
