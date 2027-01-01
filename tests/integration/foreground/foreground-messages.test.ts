import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { Settings } from '@/services/settings'
import { closeModal, ModalState } from '@/services/modal-state'
import { State } from '@/types/session-tree'
import {
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../../helpers/foreground-tree-fixtures'
import { installFakeBrowser } from '../../helpers/fake-browser'

const sendTreeCommand = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const isPrivateWindowAccessAllowed = vi.hoisted(() =>
  vi.fn().mockResolvedValue(true),
)
const showPrivateWindowAccessRequired = vi.hoisted(() => vi.fn())
const showNotification = vi.hoisted(() => vi.fn())

vi.mock('@/services/runtime-port-service', () => ({
  sendTreeCommand,
}))
vi.mock('@/services/utils', () => ({
  isPrivateWindowAccessAllowed,
}))
vi.mock('@/services/notification-state', () => ({
  showNotification,
  showPrivateWindowAccessRequired,
}))

describe('foreground message helpers', () => {
  it('creates a container and assigns it to the captured tabs once each', async () => {
    const { createContainer } = await import('@/services/foreground-messages')
    const details = { name: 'New', color: 'orange', icon: 'fruit' }
    sendTreeCommand.mockResolvedValueOnce({
      createdContainerStoreId: 'firefox-container-new',
    })
    await createContainer(details, [
      'saved' as UID,
      'live' as UID,
      'saved' as UID,
    ])
    expect(sendTreeCommand.mock.calls.map(([message]) => message)).toEqual([
      { action: 'createContainer', ...details },
      {
        action: 'setTabsContainer',
        tabUids: ['saved', 'live'],
        cookieStoreId: 'firefox-container-new',
      },
    ])
    expect(showNotification).not.toHaveBeenCalled()
  })

  it('does not assign tabs if container creation fails', async () => {
    const { createContainer } = await import('@/services/foreground-messages')
    sendTreeCommand.mockRejectedValueOnce(new Error('creation failed'))
    await expect(
      createContainer({ name: 'New', color: 'blue', icon: 'circle' }, [
        'selected' as UID,
      ]),
    ).rejects.toThrow('creation failed')
    expect(sendTreeCommand).toHaveBeenCalledOnce()
  })

  it('reports assignment failures after creation without retrying creation', async () => {
    const { createContainer } = await import('@/services/foreground-messages')
    sendTreeCommand
      .mockResolvedValueOnce({
        createdContainerStoreId: 'firefox-container-new',
      })
      .mockResolvedValueOnce({
        warnings: [
          {
            code: 'container-change-partial',
            message:
              'Session Flow could not change the container for 1 of 2 tabs.',
            affectedCount: 1,
          },
        ],
      })
    await expect(
      createContainer({ name: 'New', color: 'blue', icon: 'circle' }, [
        'first' as UID,
        'second' as UID,
      ]),
    ).resolves.toBeUndefined()
    expect(
      sendTreeCommand.mock.calls.filter(
        ([message]) => message.action === 'createContainer',
      ),
    ).toHaveLength(1)
    expect(showNotification).toHaveBeenCalledWith(
      'Session Flow could not change the container for 1 of 2 tabs.',
    )
  })

  it('creates containers through the runtime port and lets the modal handle failures', async () => {
    const { createContainer } = await import('@/services/foreground-messages')
    const details = { name: 'New', color: 'orange', icon: 'fruit' }
    await createContainer(details)
    expect(sendTreeCommand).toHaveBeenCalledWith({
      action: 'createContainer',
      ...details,
    })
    sendTreeCommand.mockRejectedValueOnce(new Error('creation failed'))
    await expect(createContainer(details)).rejects.toThrow('creation failed')
    expect(showNotification).not.toHaveBeenCalled()
  })
  it('sends one container command for the distinct tabs', async () => {
    const { setTabsContainer } = await import('@/services/foreground-messages')
    await setTabsContainer(
      ['first' as UID, 'first' as UID, 'second' as UID],
      'firefox-container-1',
    )
    expect(sendTreeCommand.mock.calls.map(([message]) => message)).toEqual([
      {
        action: 'setTabsContainer',
        tabUids: ['first', 'second'],
        cookieStoreId: 'firefox-container-1',
      },
    ])

    sendTreeCommand.mockClear()
    await setTabsContainer(['first' as UID])
    expect(sendTreeCommand).toHaveBeenCalledWith({
      action: 'setTabsContainer',
      tabUids: ['first'],
      cookieStoreId: undefined,
    })
  })

  it('reports a failed container command for every tab', async () => {
    const { setTabsContainer } = await import('@/services/foreground-messages')
    sendTreeCommand.mockRejectedValueOnce(new Error('container deleted'))

    await setTabsContainer(['first' as UID, 'second' as UID], 'firefox-1')

    expect(showNotification).toHaveBeenCalledWith(
      'Session Flow could not change the container for 2 of 2 tabs.',
    )
  })

  it('sends one deduplicated tab group command and reports its failure', async () => {
    const { setTabsGroup } = await import('@/services/foreground-messages')
    await setTabsGroup(['first' as UID, 'first' as UID], 'group' as UID)
    await setTabsGroup(['second' as UID])
    await setTabsGroup([])
    expect(sendTreeCommand.mock.calls.map(([message]) => message)).toEqual([
      { action: 'setTabsGroup', tabUids: ['first'], groupUid: 'group' },
      { action: 'setTabsGroup', tabUids: ['second'] },
    ])
    expect(showNotification).not.toHaveBeenCalled()

    sendTreeCommand.mockRejectedValueOnce(new Error('window closed'))
    await setTabsGroup(['first' as UID, 'second' as UID], 'group' as UID)
    expect(showNotification).toHaveBeenCalledWith(
      'Session Flow could not change the tab group for 2 of 2 tabs.',
    )
  })

  it('lets the new tab group dialog see creation failures', async () => {
    const { createTabGroup } = await import('@/services/foreground-messages')
    sendTreeCommand.mockRejectedValueOnce(new Error('creation failed'))
    await expect(
      createTabGroup(['tab' as UID], { title: 'Reading', color: 'green' }),
    ).rejects.toThrow('creation failed')
    expect(sendTreeCommand).toHaveBeenCalledWith({
      action: 'setTabsGroup',
      tabUids: ['tab'],
      newGroup: { title: 'Reading', color: 'green' },
    })
    expect(showNotification).not.toHaveBeenCalled()
  })

  beforeEach(() => {
    installFakeBrowser()
    sendTreeCommand.mockClear()
    isPrivateWindowAccessAllowed.mockReset().mockResolvedValue(true)
    showPrivateWindowAccessRequired.mockReset()
    showNotification.mockReset()
    closeModal()
    resetForegroundTree()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
  })

  it('does not expose the legacy moveTabs command helper', async () => {
    const messages = await import('@/services/foreground-messages')

    expect('moveTabs' in messages).toBe(false)
  })

  it('sends moveTreeItems and moveWindows command payloads', async () => {
    const { moveTreeItems, moveWindows } =
      await import('@/services/foreground-messages')

    moveTreeItems(
      ['note-1' as UID],
      1,
      'tab-parent' as UID,
      'window-1' as UID,
      false,
    )
    moveWindows(['window-2' as UID], 0, false)

    expect(sendTreeCommand).toHaveBeenNthCalledWith(1, {
      action: 'moveTreeItems',
      itemUIDs: ['note-1'],
      targetIndex: 1,
      parentUid: 'tab-parent',
      targetWindowUid: 'window-1',
      copy: false,
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(2, {
      action: 'moveWindows',
      windowUIDs: ['window-2'],
      targetIndex: 0,
      copy: false,
    })
  })

  it('shows one action-specific notification when closing a tab fails', async () => {
    const error = new Error('remove failed')
    sendTreeCommand.mockRejectedValueOnce(error)
    const { closeTab } = await import('@/services/foreground-messages')

    await closeTab(10, 'tab-1' as UID)

    expect(showNotification).toHaveBeenCalledOnce()
    expect(showNotification).toHaveBeenCalledWith(
      `Session Flow could not close the tab: ${error}`,
    )
  })

  it('aggregates bulk save failures into one notification', async () => {
    const firstTab = makeForegroundTab('tab-1' as UID, {
      windowUid: 'window-1' as UID,
      state: State.OPEN,
    })
    const secondTab = makeForegroundTab('tab-2' as UID, {
      windowUid: 'window-1' as UID,
      state: State.OPEN,
    })
    sendTreeCommand
      .mockRejectedValueOnce(new Error('first failed'))
      .mockResolvedValueOnce(undefined)
    const { saveTabs } = await import('@/services/foreground-messages')

    await saveTabs([firstTab, secondTab])

    expect(sendTreeCommand).toHaveBeenCalledTimes(2)
    expect(showNotification).toHaveBeenCalledOnce()
    expect(showNotification).toHaveBeenCalledWith(
      'Session Flow could not save 1 of 2 tabs.',
    )
  })

  it('shows a structured warning without treating the command as failed', async () => {
    sendTreeCommand.mockResolvedValueOnce({
      warnings: [
        {
          code: 'tab-group-restore-partial',
          message: 'One saved tab group could not be restored.',
          affectedCount: 1,
        },
      ],
    })
    const { windowDoubleClick } = await import('@/services/foreground-messages')

    await windowDoubleClick('window-1' as UID, -1, State.SAVED)

    expect(showNotification).toHaveBeenCalledOnce()
    expect(showNotification).toHaveBeenCalledWith(
      'One saved tab group could not be restored.',
    )
  })

  it('shows one action-specific notification when a tree move fails', async () => {
    const error = new Error('move failed')
    sendTreeCommand.mockRejectedValueOnce(error)
    const { moveTreeItems } = await import('@/services/foreground-messages')

    await moveTreeItems(
      ['tab-1' as UID],
      0,
      undefined,
      'window-1' as UID,
      false,
    )

    expect(showNotification).toHaveBeenCalledOnce()
    expect(showNotification).toHaveBeenCalledWith(
      `Session Flow could not move the selected items: ${error}`,
    )
  })

  it('shows a notification when an external import fails', async () => {
    const error = new Error(
      '1 of 2 externally dropped tabs could not be opened',
    )
    sendTreeCommand.mockRejectedValueOnce(error)
    const { importExternalUrls } =
      await import('@/services/foreground-messages')

    importExternalUrls(
      [{ url: 'https://one.example' }, { url: 'https://two.example' }],
      0,
      undefined,
      'window-1' as UID,
    )

    await vi.waitFor(() => {
      expect(showNotification).toHaveBeenCalledWith(
        `Session Flow could not import the dropped URLs: ${error}`,
      )
    })
  })

  it('sends generic tree item action payloads', async () => {
    const {
      deleteTreeItems,
      duplicateTreeItems,
      treeItemIndentDecrease,
      treeItemIndentIncrease,
    } = await import('@/services/foreground-messages')

    deleteTreeItems(['tab-1' as UID, 'note-1' as UID])
    duplicateTreeItems(['note-1' as UID, 'window-1' as UID])
    treeItemIndentIncrease(['note-1' as UID])
    treeItemIndentDecrease(['window-1' as UID])

    expect(sendTreeCommand).toHaveBeenNthCalledWith(1, {
      action: 'deleteTreeItems',
      itemUIDs: ['tab-1', 'note-1'],
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(2, {
      action: 'duplicateTreeItems',
      itemUIDs: ['note-1', 'window-1'],
      includeDescendants: false,
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(3, {
      action: 'treeItemIndentIncrease',
      itemUIDs: ['note-1'],
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(4, {
      action: 'treeItemIndentDecrease',
      itemUIDs: ['window-1'],
    })
  })

  it('notifies without rejecting when generic tree item deletion fails', async () => {
    const error = new Error('Firefox refused to remove the tab')
    const { deleteTreeItems } = await import('@/services/foreground-messages')

    await expect(deleteTreeItems(['tab-1' as UID])).resolves.toBeUndefined()
    expect(showNotification).not.toHaveBeenCalled()

    sendTreeCommand.mockRejectedValueOnce(error)
    await expect(deleteTreeItems(['tab-1' as UID])).resolves.toBeUndefined()

    expect(showNotification).toHaveBeenCalledWith(
      `Session Flow could not delete the selected items: ${error}`,
    )
  })

  it('shows a notification when duplicate state restoration fails', async () => {
    const error = new Error('could not restore duplicated tab')
    sendTreeCommand.mockRejectedValueOnce(error)
    const { duplicateTreeItems } =
      await import('@/services/foreground-messages')

    duplicateTreeItems(['tab-1' as UID])

    await vi.waitFor(() => {
      expect(showNotification).toHaveBeenCalledWith(
        `Session Flow could not duplicate the selected items: ${error}`,
      )
    })
  })

  it('does not expose item-specific foreground duplicate helpers', async () => {
    const messages = await import('@/services/foreground-messages')

    expect('duplicateTab' in messages).toBe(false)
    expect('duplicateTabs' in messages).toBe(false)
  })

  it('does not expose item-specific foreground indent helpers', async () => {
    const messages = await import('@/services/foreground-messages')

    expect('tabIndentIncrease' in messages).toBe(false)
    expect('tabIndentDecrease' in messages).toBe(false)
    expect('separatorIndentIncrease' in messages).toBe(false)
    expect('separatorIndentDecrease' in messages).toBe(false)
  })

  it('sends note command payloads', async () => {
    const { createNote, removeNote, updateNoteText } =
      await import('@/services/foreground-messages')

    createNote('window-1' as UID, 1, 'hello')
    updateNoteText('note-1' as UID, 'updated')
    removeNote('note-1' as UID)

    expect(sendTreeCommand).toHaveBeenNthCalledWith(1, {
      action: 'createNote',
      parentUid: 'window-1',
      index: 1,
      text: 'hello',
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(2, {
      action: 'updateNoteText',
      noteUid: 'note-1',
      text: 'updated',
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(3, {
      action: 'removeNote',
      noteUid: 'note-1',
    })
  })

  it('sends separator command payloads', async () => {
    const { createSeparator, createSeparatorBelow, removeSeparator } =
      await import('@/services/foreground-messages')

    createSeparator('window-1' as UID, 2)
    removeSeparator('separator-1' as UID)
    createSeparatorBelow('separator-1' as UID)

    expect(sendTreeCommand).toHaveBeenNthCalledWith(1, {
      action: 'createSeparator',
      parentUid: 'window-1',
      index: 2,
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(2, {
      action: 'removeSeparator',
      separatorUid: 'separator-1',
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(3, {
      action: 'createSeparatorBelow',
      separatorUid: 'separator-1',
    })
  })

  it('uses settings-driven tab double-click actions', async () => {
    const { tabDoubleClick } = await import('@/services/foreground-messages')

    Settings.values.doubleClickOnOpenTab = 'focus'
    Settings.values.doubleClickOnSavedTab = 'open'

    tabDoubleClick(
      10,
      20,
      'tab-open' as UID,
      'window-1' as UID,
      State.OPEN,
      'https://example.test/open',
    )
    tabDoubleClick(
      -1,
      -1,
      'tab-saved' as UID,
      'window-1' as UID,
      State.SAVED,
      'https://example.test/saved',
    )

    expect(sendTreeCommand).toHaveBeenNthCalledWith(1, {
      action: 'focusTab',
      tabId: 10,
      tabUid: 'tab-open',
      windowId: 20,
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(2, {
      action: 'openTab',
      tabUid: 'tab-saved',
      windowUid: 'window-1',
      url: 'https://example.test/saved',
      active: true,
    })
  })

  it.each([
    ['save', 'saveTab'],
    ['close', 'closeTab'],
    ['reload', 'reloadTab'],
    ['duplicate', 'duplicateTreeItems'],
    ['focus', 'focusTab'],
  ] as const)(
    'uses open-tab double-click action %s',
    async (setting, action) => {
      const { tabDoubleClick } = await import('@/services/foreground-messages')
      Settings.values.doubleClickOnOpenTab = setting

      tabDoubleClick(
        10,
        20,
        'tab-1' as UID,
        'window-1' as UID,
        State.OPEN,
        'https://example.test',
      )

      expect(sendTreeCommand).toHaveBeenCalledWith(
        expect.objectContaining({ action }),
      )
    },
  )

  it('duplicates only the double-clicked tab regardless of context-menu scope', async () => {
    const { tabDoubleClick } = await import('@/services/foreground-messages')
    Settings.values.doubleClickOnSavedTab = 'duplicate'
    Settings.values.duplicateTreeItemDescendants = 'complete-subtree'

    await tabDoubleClick(
      -1,
      -1,
      'tab-1' as UID,
      'window-1' as UID,
      State.SAVED,
      'https://example.test',
    )

    expect(sendTreeCommand).toHaveBeenCalledWith({
      action: 'duplicateTreeItems',
      itemUIDs: ['tab-1'],
      includeDescendants: false,
    })
  })

  it.each([
    [State.OPEN, 'focusTab'],
    [State.DISCARDED, 'focusTab'],
    [State.SAVED, 'openTab'],
  ] as const)(
    'opens or focuses a tab in state %s whatever double-clicking does',
    async (state, action) => {
      const { openOrFocusItem } = await import('@/services/foreground-messages')
      Settings.values.doubleClickOnOpenTab = 'close'
      Settings.values.doubleClickOnSavedTab = 'remove'
      const tab = makeForegroundTab('tab' as UID, { state })
      resetForegroundTree([makeForegroundWindow('window' as UID, [tab])])

      await openOrFocusItem(tab)

      expect(sendTreeCommand).toHaveBeenCalledOnce()
      expect(sendTreeCommand).toHaveBeenCalledWith(
        expect.objectContaining({ action, tabUid: 'tab' }),
      )
    },
  )

  it.each([
    ['open', 'openTab'],
    ['remove', 'closeTab'],
    ['duplicate', 'duplicateTreeItems'],
  ] as const)(
    'uses saved-tab double-click action %s',
    async (setting, action) => {
      const { tabDoubleClick } = await import('@/services/foreground-messages')
      Settings.values.doubleClickOnSavedTab = setting

      tabDoubleClick(
        -1,
        -1,
        'tab-1' as UID,
        'window-1' as UID,
        State.SAVED,
        'https://example.test',
      )

      expect(sendTreeCommand).toHaveBeenCalledWith(
        expect.objectContaining({ action }),
      )
    },
  )

  it('shows instructions instead of opening a denied private saved tab', async () => {
    const { tabDoubleClick } = await import('@/services/foreground-messages')
    Settings.values.doubleClickOnSavedTab = 'open'
    isPrivateWindowAccessAllowed.mockResolvedValue(false)

    await tabDoubleClick(
      -1,
      -1,
      'tab-private' as UID,
      'window-private' as UID,
      State.SAVED,
      'https://example.test/private',
      true,
    )

    expect(showPrivateWindowAccessRequired).toHaveBeenCalledWith('tab')
    expect(sendTreeCommand).not.toHaveBeenCalled()
  })

  it('shows instructions instead of opening a denied private saved window', async () => {
    const { windowDoubleClick } = await import('@/services/foreground-messages')
    isPrivateWindowAccessAllowed.mockResolvedValue(false)

    await windowDoubleClick('window-private' as UID, -1, State.SAVED, true)

    expect(showPrivateWindowAccessRequired).toHaveBeenCalledWith('window')
    expect(sendTreeCommand).not.toHaveBeenCalled()
  })

  it('opens saved private tabs and windows when Firefox access is allowed', async () => {
    const { tabDoubleClick, windowDoubleClick } =
      await import('@/services/foreground-messages')
    Settings.values.doubleClickOnSavedTab = 'open'

    await tabDoubleClick(
      -1,
      -1,
      'tab-private' as UID,
      'window-private' as UID,
      State.SAVED,
      'https://example.test/private',
      true,
    )
    await windowDoubleClick('window-private' as UID, -1, State.SAVED, true)

    expect(sendTreeCommand).toHaveBeenNthCalledWith(1, {
      action: 'openTab',
      tabUid: 'tab-private',
      windowUid: 'window-private',
      url: 'https://example.test/private',
      active: true,
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(2, {
      action: 'openWindow',
      windowUid: 'window-private',
    })
    expect(showPrivateWindowAccessRequired).not.toHaveBeenCalled()
  })

  it('derives a saved tab private identity from its actual parent window', async () => {
    const { treeItemDoubleClick } =
      await import('@/services/foreground-messages')
    const tab = makeForegroundTab('tab-private' as UID)
    const window = makeForegroundWindow('window-private' as UID, [tab], {
      incognito: true,
    })
    resetForegroundTree([window])
    Settings.values.doubleClickOnSavedTab = 'open'
    isPrivateWindowAccessAllowed.mockResolvedValue(false)

    await treeItemDoubleClick(tab)

    expect(showPrivateWindowAccessRequired).toHaveBeenCalledWith('tab')
    expect(sendTreeCommand).not.toHaveBeenCalled()
  })

  it('coalesces concurrent recovery clicks and scopes consent to shown containers', async () => {
    const { openContainerRecoveryModal } =
      await import('@/services/modal-state')
    const { resolveContainerRecoveryModal } =
      await import('@/services/foreground-messages')
    let releaseCommand: () => void = () => undefined
    sendTreeCommand.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseCommand = resolve
        }),
    )
    openContainerRecoveryModal(
      {
        type: 'tab',
        tabUid: 'tab-work' as UID,
        windowUid: 'window-1' as UID,
        url: 'https://example.test/work',
      },
      [
        {
          cookieStoreId: 'firefox-container-work',
          name: 'Work',
          color: 'blue',
          colorCode: '#37adff',
          icon: 'briefcase',
        },
      ],
    )

    const first = resolveContainerRecoveryModal('recreate')
    const second = resolveContainerRecoveryModal('recreate')

    expect(sendTreeCommand).toHaveBeenCalledTimes(1)
    expect(sendTreeCommand).toHaveBeenCalledWith({
      action: 'openTab',
      tabUid: 'tab-work',
      windowUid: 'window-1',
      url: 'https://example.test/work',
      containerRecovery: 'recreate',
      containerRecoveryStoreIds: ['firefox-container-work'],
    })
    releaseCommand()
    await Promise.all([first, second])
  })

  it('opens only saved windows, waiting for each before starting the next', async () => {
    const { openWindows } = await import('@/services/foreground-messages')
    const first = makeForegroundWindow('window-a' as UID, [], {
      state: State.SAVED,
    })
    const live = makeForegroundWindow('window-live' as UID, [], {
      state: State.OPEN,
    })
    const second = makeForegroundWindow('window-b' as UID, [], {
      state: State.SAVED,
    })
    resetForegroundTree([first, live, second])
    sendTreeCommand.mockClear()
    let finishFirst!: () => void
    sendTreeCommand.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          finishFirst = () => resolve(undefined)
        }),
    )

    const opening = openWindows([first, live, second])
    await vi.waitFor(() => expect(sendTreeCommand).toHaveBeenCalledOnce())
    expect(sendTreeCommand).toHaveBeenCalledWith({
      action: 'openWindow',
      windowUid: 'window-a',
    })

    finishFirst()
    await opening
    expect(sendTreeCommand).toHaveBeenCalledTimes(2)
    expect(sendTreeCommand).toHaveBeenLastCalledWith({
      action: 'openWindow',
      windowUid: 'window-b',
    })
  })

  it('keeps opening the remaining windows after one fails', async () => {
    const { openWindows } = await import('@/services/foreground-messages')
    const first = makeForegroundWindow('window-a' as UID, [], {
      state: State.SAVED,
    })
    const second = makeForegroundWindow('window-b' as UID, [], {
      state: State.SAVED,
    })
    resetForegroundTree([first, second])
    sendTreeCommand.mockClear()
    showNotification.mockClear()
    sendTreeCommand.mockRejectedValueOnce(new Error('open failed'))

    await openWindows([first, second])

    expect(sendTreeCommand).toHaveBeenCalledTimes(2)
    expect(showNotification).toHaveBeenCalledWith(
      expect.stringMatching(/could not open 1 of 2 windows/),
    )
  })

  it('skips private windows when private access is not allowed', async () => {
    const { openWindows } = await import('@/services/foreground-messages')
    const regular = makeForegroundWindow('window-regular' as UID, [], {
      state: State.SAVED,
    })
    const privateWindow = makeForegroundWindow('window-private' as UID, [], {
      state: State.SAVED,
      incognito: true,
    })
    resetForegroundTree([regular, privateWindow])
    sendTreeCommand.mockClear()
    showPrivateWindowAccessRequired.mockClear()
    isPrivateWindowAccessAllowed.mockResolvedValueOnce(false)

    await openWindows([regular, privateWindow])

    expect(showPrivateWindowAccessRequired).toHaveBeenCalledWith('window')
    expect(sendTreeCommand).toHaveBeenCalledOnce()
    expect(sendTreeCommand).toHaveBeenCalledWith({
      action: 'openWindow',
      windowUid: 'window-regular',
    })
  })

  it('keeps every selected window in one container recovery request', async () => {
    const { openWindows, resolveContainerRecoveryModal } =
      await import('@/services/foreground-messages')
    const work = {
      cookieStoreId: 'firefox-container-work',
      name: 'Work',
      color: 'blue',
      colorCode: '#37adff',
      icon: 'briefcase',
    }
    const personal = {
      ...work,
      cookieStoreId: 'firefox-container-personal',
      name: 'Personal',
    }
    const first = makeForegroundWindow(
      'window-work' as UID,
      [makeForegroundTab('tab-work' as UID, { container: work })],
      { state: State.SAVED },
    )
    const second = makeForegroundWindow(
      'window-personal' as UID,
      [makeForegroundTab('tab-personal' as UID, { container: personal })],
      { state: State.SAVED },
    )
    resetForegroundTree([first, second])
    sendTreeCommand.mockClear()

    await openWindows([first, second])
    await vi.waitFor(() => {
      expect(ModalState.active?.kind).toBe('containerRecovery')
    })

    expect(ModalState.active).toMatchObject({
      target: {
        type: 'windows',
        windowUids: ['window-work', 'window-personal'],
      },
      missingContainers: [work, personal],
    })
    expect(sendTreeCommand).not.toHaveBeenCalled()

    await resolveContainerRecoveryModal('without-container')

    expect(sendTreeCommand).toHaveBeenNthCalledWith(1, {
      action: 'openWindow',
      windowUid: 'window-work',
      containerRecovery: 'without-container',
      containerRecoveryStoreIds: ['firefox-container-work'],
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(2, {
      action: 'openWindow',
      windowUid: 'window-personal',
      containerRecovery: 'without-container',
      containerRecoveryStoreIds: ['firefox-container-personal'],
    })
    expect(ModalState.active).toBeNull()
  })

  it('keeps every selected tab in one bulk container recovery request', async () => {
    const { openTabs, resolveContainerRecoveryModal } =
      await import('@/services/foreground-messages')
    const work = {
      cookieStoreId: 'firefox-container-work',
      name: 'Work',
      color: 'blue',
      colorCode: '#37adff',
      icon: 'briefcase',
    }
    const personal = {
      ...work,
      cookieStoreId: 'firefox-container-personal',
      name: 'Personal',
    }
    const first = makeForegroundTab('tab-work' as UID, { container: work })
    const second = makeForegroundTab('tab-personal' as UID, {
      container: personal,
    })
    const window = makeForegroundWindow('window-1' as UID, [first, second])
    resetForegroundTree([window])

    await openTabs([first, second])
    await vi.waitFor(() => {
      expect(ModalState.active?.kind).toBe('containerRecovery')
    })

    expect(ModalState.active).toMatchObject({
      kind: 'containerRecovery',
      target: {
        type: 'tabs',
        tabs: [
          {
            tabUid: 'tab-work',
            windowUid: 'window-1',
            url: first.url,
            containerStoreId: 'firefox-container-work',
            active: true,
          },
          {
            tabUid: 'tab-personal',
            windowUid: 'window-1',
            url: second.url,
            containerStoreId: 'firefox-container-personal',
            active: false,
          },
        ],
      },
      missingContainers: [work, personal],
    })
    expect(sendTreeCommand).not.toHaveBeenCalled()

    await resolveContainerRecoveryModal('without-container')

    expect(sendTreeCommand).toHaveBeenNthCalledWith(1, {
      action: 'openTab',
      tabUid: 'tab-work',
      windowUid: 'window-1',
      url: first.url,
      containerRecovery: 'without-container',
      containerRecoveryStoreIds: ['firefox-container-work'],
      active: true,
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(2, {
      action: 'openTab',
      tabUid: 'tab-personal',
      windowUid: 'window-1',
      url: second.url,
      containerRecovery: 'without-container',
      containerRecoveryStoreIds: ['firefox-container-personal'],
      active: false,
      // "Open saved windows lazily" is on by default.
      discarded: true,
    })
  })

  it('refreshes stale recovery choices when the missing set changes', async () => {
    const { openContainerRecoveryModal } =
      await import('@/services/modal-state')
    const { resolveContainerRecoveryModal } =
      await import('@/services/foreground-messages')
    const work = {
      cookieStoreId: 'firefox-container-work',
      name: 'Work',
      color: 'blue',
      colorCode: '#37adff',
      icon: 'briefcase',
    }
    const personal = {
      ...work,
      cookieStoreId: 'firefox-container-personal',
      name: 'Personal',
    }
    const first = makeForegroundTab('tab-work' as UID, { container: work })
    const second = makeForegroundTab('tab-personal' as UID, {
      container: personal,
    })
    const window = makeForegroundWindow('window-1' as UID, [first, second])
    resetForegroundTree([window])
    openContainerRecoveryModal({ type: 'window', windowUid: window.uid }, [
      work,
    ])
    sendTreeCommand.mockRejectedValueOnce(
      new Error(
        'Missing Firefox containers changed after recovery choices were shown',
      ),
    )

    await resolveContainerRecoveryModal('recreate')

    expect(ModalState.active).toMatchObject({
      kind: 'containerRecovery',
      target: { type: 'window', windowUid: 'window-1' },
      missingContainers: [work, personal],
    })
    expect(showNotification).not.toHaveBeenCalled()
  })

  it('reports a failed normal retry after stale recovery choices clear', async () => {
    const { openContainerRecoveryModal } =
      await import('@/services/modal-state')
    const { resolveContainerRecoveryModal } =
      await import('@/services/foreground-messages')
    const work = {
      cookieStoreId: 'firefox-container-work',
      name: 'Work',
      color: 'blue',
      colorCode: '#37adff',
      icon: 'briefcase',
    }
    const tab = makeForegroundTab('tab-work' as UID, { container: work })
    const window = makeForegroundWindow('window-1' as UID, [tab])
    resetForegroundTree([window])
    vi.mocked(browser.contextualIdentities.query).mockResolvedValue([
      {
        ...work,
        iconUrl: 'resource://usercontext-content/briefcase.svg',
      },
    ])
    openContainerRecoveryModal(
      {
        type: 'tab',
        tabUid: tab.uid,
        windowUid: window.uid,
        url: tab.url,
      },
      [work],
    )
    sendTreeCommand
      .mockRejectedValueOnce(
        new Error(
          'Missing Firefox containers changed after recovery choices were shown',
        ),
      )
      .mockRejectedValueOnce(new Error('normal retry failed'))

    await expect(
      resolveContainerRecoveryModal('recreate'),
    ).resolves.toBeUndefined()

    expect(showNotification).toHaveBeenCalledWith(
      expect.stringContaining('normal retry failed'),
    )
    expect(ModalState.active?.kind).toBe('containerRecovery')
  })

  it('retries only the remaining tabs after a partial bulk recovery failure', async () => {
    const { openContainerRecoveryModal } =
      await import('@/services/modal-state')
    const { resolveContainerRecoveryModal } =
      await import('@/services/foreground-messages')
    const work = {
      cookieStoreId: 'firefox-container-work',
      name: 'Work',
      color: 'blue',
      colorCode: '#37adff',
      icon: 'briefcase',
    }
    const personal = {
      ...work,
      cookieStoreId: 'firefox-container-personal',
      name: 'Personal',
    }
    const first = makeForegroundTab('tab-work' as UID, { container: work })
    const second = makeForegroundTab('tab-personal' as UID, {
      container: personal,
    })
    const window = makeForegroundWindow('window-1' as UID, [first, second])
    resetForegroundTree([window])
    openContainerRecoveryModal(
      {
        type: 'tabs',
        tabs: [
          {
            type: 'tab',
            tabUid: first.uid,
            windowUid: window.uid,
            url: first.url,
            containerStoreId: work.cookieStoreId,
          },
          {
            type: 'tab',
            tabUid: second.uid,
            windowUid: window.uid,
            url: second.url,
            containerStoreId: personal.cookieStoreId,
          },
        ],
      },
      [work, personal],
    )
    sendTreeCommand
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('second tab failed'))

    await resolveContainerRecoveryModal('without-container')

    expect(ModalState.active).toMatchObject({
      kind: 'containerRecovery',
      target: {
        type: 'tabs',
        tabs: [{ tabUid: 'tab-personal' }],
      },
      missingContainers: [personal],
    })
    expect(showNotification).toHaveBeenCalledWith(
      expect.stringContaining('second tab failed'),
    )

    sendTreeCommand.mockResolvedValueOnce(undefined)
    await resolveContainerRecoveryModal('without-container')

    expect(sendTreeCommand.mock.calls).toHaveLength(3)
    expect(sendTreeCommand.mock.calls[0][0]).toMatchObject({
      tabUid: 'tab-work',
    })
    expect(sendTreeCommand.mock.calls[1][0]).toMatchObject({
      tabUid: 'tab-personal',
    })
    expect(sendTreeCommand.mock.calls[2][0]).toMatchObject({
      tabUid: 'tab-personal',
    })
  })

  it('closes recovery when a remaining failed tab has no missing container', async () => {
    const { openContainerRecoveryModal } =
      await import('@/services/modal-state')
    const { resolveContainerRecoveryModal } =
      await import('@/services/foreground-messages')
    const work = {
      cookieStoreId: 'firefox-container-work',
      name: 'Work',
      color: 'blue',
      colorCode: '#37adff',
      icon: 'briefcase',
    }
    const personal = {
      ...work,
      cookieStoreId: 'firefox-container-personal',
      name: 'Personal',
      iconUrl: 'resource://usercontext-content/briefcase.svg',
    }
    const first = makeForegroundTab('tab-work' as UID, { container: work })
    const second = makeForegroundTab('tab-personal' as UID, {
      container: personal,
    })
    const window = makeForegroundWindow('window-1' as UID, [first, second])
    resetForegroundTree([window])
    vi.mocked(browser.contextualIdentities.query).mockResolvedValue([personal])
    openContainerRecoveryModal(
      {
        type: 'tabs',
        tabs: [
          {
            type: 'tab',
            tabUid: first.uid,
            windowUid: window.uid,
            url: first.url,
            containerStoreId: work.cookieStoreId,
          },
          {
            type: 'tab',
            tabUid: second.uid,
            windowUid: window.uid,
            url: second.url,
            containerStoreId: personal.cookieStoreId,
          },
        ],
      },
      [work],
    )
    sendTreeCommand
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('live tab failed'))

    await resolveContainerRecoveryModal('recreate')

    expect(ModalState.active).toBeNull()
    expect(showNotification).toHaveBeenCalledWith(
      expect.stringContaining('live tab failed'),
    )
  })

  it('passes a saved window private identity through the tree-item helper', async () => {
    const { treeItemDoubleClick } =
      await import('@/services/foreground-messages')
    const window = makeForegroundWindow('window-private' as UID, [], {
      incognito: true,
    })
    isPrivateWindowAccessAllowed.mockResolvedValue(false)

    await treeItemDoubleClick(window)

    expect(showPrivateWindowAccessRequired).toHaveBeenCalledWith('window')
    expect(sendTreeCommand).not.toHaveBeenCalled()
  })

  it('keeps denied-access checks out of open private item actions', async () => {
    const { treeItemDoubleClick } =
      await import('@/services/foreground-messages')
    const tab = makeForegroundTab('tab-private' as UID, {
      id: 10,
      state: State.OPEN,
    })
    const window = makeForegroundWindow('window-private' as UID, [tab], {
      id: 20,
      incognito: true,
      state: State.OPEN,
    })
    resetForegroundTree([window])
    Settings.values.doubleClickOnOpenTab = 'focus'
    isPrivateWindowAccessAllowed.mockResolvedValue(false)

    await treeItemDoubleClick(tab)
    await treeItemDoubleClick(window)

    expect(isPrivateWindowAccessAllowed).not.toHaveBeenCalled()
    expect(sendTreeCommand).toHaveBeenNthCalledWith(1, {
      action: 'focusTab',
      tabId: 10,
      tabUid: 'tab-private',
      windowId: 20,
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(2, {
      action: 'focusWindow',
      windowId: 20,
    })
  })

  it('keeps denied-access checks out of normal saved item actions', async () => {
    const { treeItemDoubleClick } =
      await import('@/services/foreground-messages')
    const tab = makeForegroundTab('tab-normal' as UID)
    const window = makeForegroundWindow('window-normal' as UID, [tab], {
      incognito: false,
    })
    resetForegroundTree([window])
    Settings.values.doubleClickOnSavedTab = 'open'
    isPrivateWindowAccessAllowed.mockResolvedValue(false)

    await treeItemDoubleClick(tab)
    await treeItemDoubleClick(window)

    expect(isPrivateWindowAccessAllowed).not.toHaveBeenCalled()
    expect(sendTreeCommand).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ action: 'openTab', tabUid: 'tab-normal' }),
    )
    expect(sendTreeCommand).toHaveBeenNthCalledWith(2, {
      action: 'openWindow',
      windowUid: 'window-normal',
    })
  })

  it('sends multi-tab helper commands in item order', async () => {
    const { saveTabs, unpinTabs } =
      await import('@/services/foreground-messages')
    const tabs = [
      makeForegroundTab('tab-1' as UID, {
        id: 1,
        state: State.OPEN,
        pinned: true,
      }),
      makeForegroundTab('tab-2' as UID, {
        id: 2,
        state: State.OPEN,
        pinned: true,
      }),
    ]

    await saveTabs(tabs)
    await unpinTabs(tabs)

    expect(sendTreeCommand).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ action: 'saveTab', tabUid: 'tab-1' }),
    )
    expect(sendTreeCommand).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ action: 'saveTab', tabUid: 'tab-2' }),
    )
    expect(sendTreeCommand).toHaveBeenNthCalledWith(3, {
      action: 'unpinTabs',
      tabUids: ['tab-2', 'tab-1'],
    })
  })

  it('opens only saved tabs in tree order and focuses the first eligible tab', async () => {
    const { openTabs } = await import('@/services/foreground-messages')
    const savedFirst = makeForegroundTab('saved-first' as UID)
    const openTab = makeForegroundTab('open-tab' as UID, {
      state: State.OPEN,
    })
    const savedSecond = makeForegroundTab('saved-second' as UID)
    const firstWindow = makeForegroundWindow('window-1' as UID, [
      savedFirst,
      openTab,
    ])
    const secondWindow = makeForegroundWindow('window-2' as UID, [savedSecond])
    resetForegroundTree([firstWindow, secondWindow])
    Settings.values.focusTabOnOpen = true

    await openTabs([openTab, savedSecond, savedFirst])

    expect(sendTreeCommand).toHaveBeenCalledTimes(2)
    expect(sendTreeCommand).toHaveBeenNthCalledWith(1, {
      action: 'openTab',
      tabUid: 'saved-first',
      windowUid: 'window-1',
      url: savedFirst.url,
      active: true,
    })
    expect(sendTreeCommand).toHaveBeenNthCalledWith(2, {
      action: 'openTab',
      tabUid: 'saved-second',
      windowUid: 'window-2',
      url: savedSecond.url,
      active: false,
      // "Open saved windows lazily" is on by default.
      discarded: true,
    })
  })

  it('opens every eligible saved tab inactive when focus-on-open is disabled', async () => {
    const { openTabs } = await import('@/services/foreground-messages')
    const first = makeForegroundTab('tab-1' as UID)
    const second = makeForegroundTab('tab-2' as UID)
    resetForegroundTree([
      makeForegroundWindow('window-1' as UID, [first, second]),
    ])
    Settings.values.focusTabOnOpen = false

    await openTabs([second, first])

    expect(sendTreeCommand).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ tabUid: 'tab-1', active: false }),
    )
    expect(sendTreeCommand).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ tabUid: 'tab-2', active: false }),
    )
  })

  it('opens permitted normal tabs while denied private tabs remain saved with one instruction (PD-PW-03)', async () => {
    const { openTabs } = await import('@/services/foreground-messages')
    const normal = makeForegroundTab('tab-normal' as UID)
    const privateTab = makeForegroundTab('tab-private' as UID)
    resetForegroundTree([
      makeForegroundWindow('window-normal' as UID, [normal], {
        incognito: false,
      }),
      makeForegroundWindow('window-private' as UID, [privateTab], {
        incognito: true,
      }),
    ])
    isPrivateWindowAccessAllowed.mockResolvedValue(false)

    await openTabs([privateTab, normal])

    expect(sendTreeCommand).toHaveBeenCalledOnce()
    expect(sendTreeCommand).toHaveBeenCalledWith({
      action: 'openTab',
      tabUid: normal.uid,
      windowUid: normal.windowUid,
      url: normal.url,
      active: true,
    })
    expect(showPrivateWindowAccessRequired).toHaveBeenCalledOnce()
    expect(showPrivateWindowAccessRequired).toHaveBeenCalledWith('tab')
  })

  it('unloads only loaded tabs that are not active in their window', async () => {
    const { unloadTabs } = await import('@/services/foreground-messages')
    const saved = makeForegroundTab('saved' as UID, {
      id: -1,
      state: State.SAVED,
    })
    const open = makeForegroundTab('open' as UID, {
      id: 10,
      state: State.OPEN,
    })
    const active = makeForegroundTab('active' as UID, {
      id: 11,
      state: State.OPEN,
      active: true,
    })
    const discarded = makeForegroundTab('discarded' as UID, {
      id: 12,
      state: State.DISCARDED,
    })

    await unloadTabs([saved, active, discarded])
    expect(sendTreeCommand).not.toHaveBeenCalled()

    await unloadTabs([saved, open, active, discarded])
    expect(sendTreeCommand.mock.calls.map(([message]) => message)).toEqual([
      { action: 'unloadTab', tabId: 10, tabUid: 'open' },
    ])
  })

  it('filters bulk tab actions to items eligible for each action', async () => {
    const { pinTabs, reloadTabs, saveTabs, unpinTabs } =
      await import('@/services/foreground-messages')
    const saved = makeForegroundTab('saved' as UID, {
      id: -1,
      state: State.SAVED,
    })
    const open = makeForegroundTab('open' as UID, {
      id: 10,
      state: State.OPEN,
      pinned: false,
    })
    const discarded = makeForegroundTab('discarded' as UID, {
      id: 11,
      state: State.DISCARDED,
      pinned: true,
    })

    await saveTabs([saved, open, discarded])
    expect(sendTreeCommand.mock.calls.map(([message]) => message)).toEqual([
      expect.objectContaining({ action: 'saveTab', tabUid: 'open' }),
      expect.objectContaining({ action: 'saveTab', tabUid: 'discarded' }),
    ])

    sendTreeCommand.mockClear()
    await reloadTabs([saved, open, discarded])
    expect(sendTreeCommand.mock.calls.map(([message]) => message)).toEqual([
      { action: 'reloadTab', tabId: 10, tabUid: 'open' },
      { action: 'reloadTab', tabId: 11, tabUid: 'discarded' },
    ])

    sendTreeCommand.mockClear()
    await pinTabs([discarded, open])
    expect(sendTreeCommand).toHaveBeenCalledOnce()
    expect(sendTreeCommand).toHaveBeenCalledWith({
      action: 'pinTabs',
      tabUids: ['open'],
    })

    sendTreeCommand.mockClear()
    await unpinTabs([open, discarded])
    expect(sendTreeCommand).toHaveBeenCalledOnce()
    expect(sendTreeCommand).toHaveBeenCalledWith({
      action: 'unpinTabs',
      tabUids: ['discarded'],
    })
  })

  it('does not send a bulk command when no selected tab is eligible', async () => {
    const { openTabs, pinTabs, reloadTabs, saveTabs, unpinTabs } =
      await import('@/services/foreground-messages')
    const savedPinned = makeForegroundTab('saved-pinned' as UID, {
      id: -1,
      state: State.SAVED,
      pinned: true,
    })

    await pinTabs([savedPinned])
    await reloadTabs([savedPinned])
    await saveTabs([savedPinned])
    await unpinTabs([
      makeForegroundTab('saved-unpinned' as UID, {
        id: -1,
        state: State.SAVED,
        pinned: false,
      }),
    ])
    await openTabs([makeForegroundTab('open' as UID, { state: State.OPEN })])

    expect(sendTreeCommand).not.toHaveBeenCalled()
    expect(showNotification).not.toHaveBeenCalled()
  })

  it.each([
    {
      label: 'reload',
      run: async (
        tabs: Parameters<
          typeof import('@/services/foreground-messages').reloadTabs
        >[0],
      ) => {
        const { reloadTabs } = await import('@/services/foreground-messages')
        await reloadTabs(tabs)
      },
      expectedAction: 'reloadTab',
      expectedNotification: 'Session Flow could not reload 1 of 2 tabs.',
      pinned: false,
    },
  ])(
    'aggregates rejected bulk $label commands without an unhandled promise',
    async ({ run, expectedAction, expectedNotification, pinned }) => {
      const first = makeForegroundTab('tab-1' as UID, {
        id: 10,
        pinned,
        state: State.OPEN,
      })
      const second = makeForegroundTab('tab-2' as UID, {
        id: 11,
        pinned,
        state: State.OPEN,
      })
      sendTreeCommand
        .mockRejectedValueOnce(new Error('first failed'))
        .mockResolvedValueOnce(undefined)

      await run([first, second])

      expect(sendTreeCommand).toHaveBeenCalledTimes(2)
      expect(sendTreeCommand.mock.calls[0][0]).toMatchObject({
        action: expectedAction,
      })
      expect(showNotification).toHaveBeenCalledOnce()
      expect(showNotification).toHaveBeenCalledWith(expectedNotification)
    },
  )

  it.each([
    {
      label: 'pin',
      pinned: false,
      expectedNotification: 'Session Flow could not pin 2 of 2 tabs.',
    },
    {
      label: 'unpin',
      pinned: true,
      expectedNotification: 'Session Flow could not unpin 2 of 2 tabs.',
    },
  ])(
    'sends one $label command for all tabs and reports when it fails',
    async ({ label, pinned, expectedNotification }) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const { pinTabs, unpinTabs } =
        await import('@/services/foreground-messages')
      const tabs = [
        makeForegroundTab('tab-1' as UID, { pinned }),
        makeForegroundTab('tab-2' as UID, {
          id: 11,
          pinned,
          state: State.OPEN,
        }),
      ]
      sendTreeCommand.mockRejectedValueOnce(new Error('port closed'))

      await (label === 'pin' ? pinTabs : unpinTabs)(tabs)

      expect(sendTreeCommand).toHaveBeenCalledOnce()
      expect(showNotification).toHaveBeenCalledWith(expectedNotification)
    },
  )

  it('sends updateCustomLabel and logs rejected commands', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    sendTreeCommand.mockRejectedValueOnce(new Error('failed'))
    const { updateCustomLabel } = await import('@/services/foreground-messages')

    updateCustomLabel('tab-1' as UID, 'Label')
    await Promise.resolve()

    expect(sendTreeCommand).toHaveBeenCalledWith({
      action: 'updateCustomLabel',
      uid: 'tab-1',
      customLabel: 'Label',
    })
    expect(consoleError).toHaveBeenCalledWith(
      'Failed to update custom label:',
      expect.any(Error),
    )
  })
})
