import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CONTEXT_MENU_ACTION_LABELS,
  CONTEXT_MENU_DEFAULTS,
} from '@/defaults/context-menu'
import { ContextMenu } from '@/services/context-menu'
import { i18n } from '@/services/i18n'
import { SessionTree } from '@/services/foreground-tree'
import {
  clear,
  createContextMenu,
  createContextMenuItems,
  handleContextMenuHidden,
  handleContextMenuClick,
  open,
  setupContextMenuLifecycle,
} from '@/services/context-menu-actions'
import { Selection } from '@/services/selection'
import { Settings } from '@/services/settings'
import {
  ContextMenuConfig,
  ContextMenuItem,
  ContextMenuItemType,
  ContextMenuType,
} from '@/types/context-menu'
import { SelectionType, State } from '@/types/session-tree'
import { installFakeBrowser } from '../../helpers/fake-browser'
import {
  makeForegroundNote,
  makeForegroundSeparator,
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../../helpers/foreground-tree-fixtures'

const openTabs = vi.hoisted(() => vi.fn())
const reloadTabs = vi.hoisted(() => vi.fn())
const saveTabs = vi.hoisted(() => vi.fn())
const pinTabs = vi.hoisted(() => vi.fn())
const unpinTabs = vi.hoisted(() => vi.fn())
const createNote = vi.hoisted(() => vi.fn())
const createSeparator = vi.hoisted(() => vi.fn())
const createSeparatorBelow = vi.hoisted(() => vi.fn())
const removeSeparator = vi.hoisted(() => vi.fn())
const duplicateTreeItems = vi.hoisted(() => vi.fn())
const treeItemIndentDecrease = vi.hoisted(() => vi.fn())
const treeItemIndentIncrease = vi.hoisted(() => vi.fn())
const openModal = vi.hoisted(() => vi.fn())
const openDeleteTreeItemsModal = vi.hoisted(() => vi.fn())

vi.mock('@/services/foreground-messages', () => ({
  openTabs,
  reloadTabs,
  saveTabs,
  pinTabs,
  unpinTabs,
  createNote,
  createSeparator,
  createSeparatorBelow,
  removeSeparator,
  duplicateTreeItems,
  treeItemIndentDecrease,
  treeItemIndentIncrease,
}))

vi.mock('@/services/modal-state', () => ({
  openModal,
  openDeleteTreeItemsModal,
}))

describe('context menu actions', () => {
  it('renders submenu dividers as native separators without click handlers or titles', () => {
    createContextMenu([
      {
        id: 'parent',
        label: 'Set Container',
        submenu: [
          { id: 'none', label: 'No Container' },
          { id: 'divider', label: '', type: 'separator' },
          { id: 'add', label: 'Add New Container' },
        ],
      },
    ])
    const properties = vi
      .mocked(browser.menus.create)
      .mock.calls.map(([item]) => item)
    expect(properties[2]).toMatchObject({
      type: 'separator',
      parentId: properties[0].id,
    })
    expect(properties[2].onclick).toBeUndefined()
    expect(properties[2].title).toBeUndefined()
  })
  it('adds colored submenu choices under their parent and preserves selection for delayed clicks', async () => {
    const action = vi.fn(() =>
      expect(Selection.getSelectedTabs().map((tab) => tab.uid)).toEqual([
        'selected',
      ]),
    )
    const selected = makeForegroundTab('selected' as UID)
    Selection.selectedItems.value = [
      { item: selected, type: SelectionType.TAB },
    ]
    createContextMenu([
      {
        id: 'setContainer',
        label: 'Set Container',
        submenu: [{ id: 'none', label: 'No Container', action: vi.fn() }],
        loadSubmenu: async () => [
          {
            id: 'work',
            label: 'Work',
            icons: { '16': 'data:image/svg+xml,work' },
            action,
          },
        ],
      },
    ])
    await Promise.resolve()
    await Promise.resolve()
    const properties = vi
      .mocked(browser.menus.create)
      .mock.calls.map(([item]) => item)
    expect(properties[0].onclick).toBeUndefined()
    expect(properties[1].parentId).toBe(properties[0].id)
    expect(properties[2]).toMatchObject({
      parentId: properties[0].id,
      icons: { '16': 'data:image/svg+xml,work' },
    })
    expect(browser.menus.refresh).toHaveBeenCalledOnce()
    handleContextMenuHidden()
    properties[2].onclick?.(
      {} as browser.menus.OnClickData,
      {} as browser.tabs.Tab,
    )
    expect(action).toHaveBeenCalledOnce()
    expect(Selection.selectedItems.value).toEqual([])
  })

  it('discards late submenu results after the native menu closes', async () => {
    let resolve!: (items: ContextMenuItem[]) => void
    createContextMenu([
      {
        id: 'parent',
        label: 'Parent',
        submenu: [{ id: 'none', label: 'No Container' }],
        loadSubmenu: () =>
          new Promise((done) => {
            resolve = done
          }),
      },
    ])
    handleContextMenuHidden()
    resolve([{ id: 'late', label: 'Late container' }])
    await Promise.resolve()
    expect(browser.menus.create).toHaveBeenCalledTimes(2)
    expect(browser.menus.refresh).not.toHaveBeenCalled()
  })

  it('discards late submenu results after another menu replaces it', async () => {
    let resolve!: (items: ContextMenuItem[]) => void
    createContextMenu([
      {
        id: 'parent',
        label: 'Parent',
        submenu: [],
        loadSubmenu: () =>
          new Promise((done) => {
            resolve = done
          }),
      },
    ])
    createContextMenu([{ id: 'next', label: 'Next menu' }])
    resolve([{ id: 'late', label: 'Late container' }])
    await Promise.resolve()
    expect(browser.menus.create).toHaveBeenCalledTimes(2)
    expect(browser.menus.refresh).not.toHaveBeenCalled()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    installFakeBrowser()
    Selection.selectedItems.value = []
    resetForegroundTree()
  })

  it('maps action config entries and skips missing or unsupported entries', () => {
    const config: ContextMenuConfig = [
      { type: ContextMenuItemType.Action, id: 'openTab' },
      { type: ContextMenuItemType.Action, id: 'missingAction' },
      { type: ContextMenuItemType.Separator, id: 'separator' },
      {
        type: ContextMenuItemType.Submenu,
        id: 'submenu',
        items: [{ type: ContextMenuItemType.Action, id: 'reloadTab' }],
      },
    ]

    const items = createContextMenuItems(config)

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: 'openTab',
    })
    expect(items[0].action).toEqual(expect.any(Function))
  })

  it('creates a normal window from the configured panel menu action', () => {
    const items = createContextMenuItems(ContextMenu.contextMenuConfig('panel'))
    const newWindow = items.find((item) => item.id === 'newWindow')

    expect(newWindow).toMatchObject({
      label: 'New Window',
      enabled: true,
    })
    newWindow?.action?.()
    expect(browser.windows.create).toHaveBeenCalledWith()
  })

  it('creates enabled and disabled browser menu entries and clears selection after click', () => {
    const selectedTab = makeForegroundTab('selected-tab' as UID)
    selectedTab.selected = true
    Selection.selectedItems.value = [
      { item: selectedTab, type: SelectionType.TAB },
    ]
    const enabledAction = vi.fn()
    const disabledAction = vi.fn()
    const items: ContextMenuItem[] = [
      { id: 'enabled', label: 'Enabled action', action: enabledAction },
      {
        id: 'disabled',
        label: 'Disabled action',
        enabled: false,
        action: disabledAction,
      },
    ]

    createContextMenu(items)

    expect(browser.menus.create).toHaveBeenCalledTimes(2)
    expect(browser.menus.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: 'normal',
        title: 'Enabled action',
        contexts: ['all'],
      }),
    )
    expect(browser.menus.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: 'normal',
        title: 'Disabled action',
        contexts: ['all'],
        enabled: false,
      }),
    )

    const firstCreateCall = vi.mocked(browser.menus.create).mock.calls[0][0]
    firstCreateCall.onclick?.(
      {} as browser.menus.OnClickData,
      {} as browser.tabs.Tab,
    )

    expect(enabledAction).toHaveBeenCalledTimes(1)
    expect(Selection.selectedItems.value).toEqual([])
    expect(selectedTab.selected).toBe(false)
  })

  it('reports one failed menu creation and continues creating later items', () => {
    const error = new Error('create failed')
    vi.mocked(browser.menus.create).mockImplementationOnce(() => {
      throw error
    })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    createContextMenu([
      { id: 'first', label: 'First', action: vi.fn() },
      { id: 'second', label: 'Second', action: vi.fn() },
    ])

    expect(browser.menus.create).toHaveBeenCalledTimes(2)
    expect(consoleError).toHaveBeenCalledWith(
      'Failed to create context menu item "First":',
      error,
    )
  })

  it('reports rejected menu cleanup without an unhandled rejection', async () => {
    const error = new Error('remove failed')
    vi.mocked(browser.menus.removeAll).mockRejectedValueOnce(error)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    await clear()

    expect(consoleError).toHaveBeenCalledWith(
      'Failed to remove context menu items:',
      error,
    )
  })

  it('restores focus to the invoking row and clears local selection when hidden', () => {
    const tab = makeForegroundTab('tab-focus' as UID)
    const focus = vi.fn()
    const row = { focus } as unknown as HTMLElement
    Selection.selectedItems.value = [{ item: tab, type: SelectionType.TAB }]

    handleContextMenuClick(
      ContextMenuType.Tab,
      {
        ctrlKey: false,
        metaKey: false,
        currentTarget: row,
      } as unknown as MouseEvent,
      undefined,
      tab,
    )
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    focus.mockClear()
    handleContextMenuHidden()

    expect(Selection.selectedItems.value).toEqual([])
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('registers and removes the foreground menu-hidden lifecycle listener', () => {
    const onHidden = browser.menus.onHidden as unknown as {
      listeners: Array<() => void>
    }
    const removeLifecycle = setupContextMenuLifecycle()

    expect(onHidden.listeners).toContain(handleContextMenuHidden)

    removeLifecycle()

    expect(onHidden.listeners).not.toContain(handleContextMenuHidden)
  })

  it('runs a delayed menu action against the selection captured when the menu opened', () => {
    const original = makeForegroundTab('tab-original' as UID, {
      state: State.OPEN,
    })
    const later = makeForegroundTab('tab-later' as UID, {
      state: State.OPEN,
    })
    resetForegroundTree([
      makeForegroundWindow('window-1' as UID, [original, later]),
    ])
    const indexedOriginal = SessionTree.tabsByUid.get(original.uid)!
    const indexedLater = SessionTree.tabsByUid.get(later.uid)!
    indexedOriginal.selected = true
    Selection.selectedItems.value = [
      { item: indexedOriginal, type: SelectionType.TAB },
    ]

    createContextMenu(
      createContextMenuItems(ContextMenu.contextMenuConfig('tab')),
    )
    const deleteMenu = vi
      .mocked(browser.menus.create)
      .mock.calls.map(([properties]) => properties)
      .find((properties) => properties.title === 'Delete')!

    indexedOriginal.selected = false
    indexedLater.selected = true
    Selection.selectedItems.value = [
      { item: indexedLater, type: SelectionType.TAB },
    ]
    deleteMenu.onclick?.(
      {} as browser.menus.OnClickData,
      {} as browser.tabs.Tab,
    )

    expect(openDeleteTreeItemsModal).toHaveBeenCalledWith([
      expect.objectContaining({ uid: original.uid }),
    ])
    expect(openDeleteTreeItemsModal).not.toHaveBeenCalledWith([
      expect.objectContaining({ uid: later.uid }),
    ])
  })

  it('opens a tab context menu by overriding defaults, clearing old items, and creating configured items', () => {
    const tab = makeForegroundTab('tab-open' as UID, {
      state: State.OPEN,
      pinned: false,
    })
    Selection.selectedItems.value = [{ item: tab, type: SelectionType.TAB }]

    open(ContextMenuType.Tab)

    expect(browser.menus.overrideContext).toHaveBeenCalledWith({
      showDefaults: false,
    })
    expect(browser.menus.removeAll).toHaveBeenCalledTimes(1)
    expect(browser.menus.create).toHaveBeenCalled()
    const createdTitles = vi
      .mocked(browser.menus.create)
      .mock.calls.map(([properties]) => properties.title)
    expect(createdTitles).toContain('Open')
    expect(createdTitles).toContain('Delete')
    expect(browser.menus.create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Open',
        enabled: false,
      }),
    )
  })

  it.each([
    {
      label: 'window',
      menu: 'window',
      selectionType: SelectionType.WINDOW,
      makeSelection: () => makeForegroundWindow('window-parent' as UID),
    },
    {
      label: 'tab',
      menu: 'tab',
      selectionType: SelectionType.TAB,
      makeSelection: () => makeForegroundTab('tab-parent' as UID),
    },
    {
      label: 'note',
      menu: 'note',
      selectionType: SelectionType.NOTE,
      makeSelection: () => makeForegroundNote('note-parent' as UID),
    },
  ] as const)(
    'creates a note under the selected $label through the merged context menu registry',
    ({ menu, selectionType, makeSelection }) => {
      const selected = makeSelection()
      Selection.selectedItems.value = [{ item: selected, type: selectionType }]

      const items = createContextMenuItems(ContextMenu.contextMenuConfig(menu))
      const createNoteItem = items.find((item) => item.id === 'createNote')

      expect(createNoteItem).toMatchObject({
        label: 'Add Note',
        enabled: true,
      })

      createNoteItem?.action?.()

      expect(createNote).toHaveBeenCalledWith(selected.uid)
    },
  )

  it('creates separator menu actions for note insert, separator insert, indent, and removal', () => {
    const previous = makeForegroundTab('tab-previous' as UID)
    const separator = makeForegroundSeparator('separator-1' as UID)
    const window = makeForegroundWindow('window-1' as UID, [
      previous,
      separator,
    ])
    resetForegroundTree([window])
    separator.selected = true
    Selection.selectedItems.value = [
      { item: separator, type: SelectionType.SEPARATOR },
    ]

    const items = createContextMenuItems(
      ContextMenu.contextMenuConfig('separator'),
    )
    const createNoteItem = items.find((item) => item.id === 'createNote')
    const createBelowItem = items.find(
      (item) => item.id === 'createSeparatorBelow',
    )
    const increaseItem = items.find(
      (item) => item.id === 'treeItemIndentIncrease',
    )
    const decreaseItem = items.find(
      (item) => item.id === 'treeItemIndentDecrease',
    )
    const deleteItem = items.find((item) => item.id === 'deleteTreeItem')

    expect(createNoteItem).toMatchObject({
      label: 'Add Note',
      enabled: true,
    })
    expect(createBelowItem).toMatchObject({
      label: 'Add Separator',
      enabled: true,
    })
    expect(increaseItem).toMatchObject({
      label: 'Increase Indent',
      enabled: true,
    })
    expect(decreaseItem).toMatchObject({
      label: 'Decrease Indent',
      enabled: true,
    })
    expect(deleteItem).toMatchObject({
      label: 'Delete',
      enabled: true,
    })

    createNoteItem?.action?.()
    createBelowItem?.action?.()
    increaseItem?.action?.()
    decreaseItem?.action?.()
    deleteItem?.action?.()

    expect(createNote).toHaveBeenCalledWith(window.uid, 2)
    expect(createSeparatorBelow).toHaveBeenCalledWith(separator.uid)
    expect(treeItemIndentIncrease).toHaveBeenCalledWith([separator.uid])
    expect(treeItemIndentDecrease).toHaveBeenCalledWith([separator.uid])
    expect(openDeleteTreeItemsModal).toHaveBeenCalledWith([
      expect.objectContaining({ uid: separator.uid }),
    ])
  })

  it.each([
    {
      label: 'window',
      menu: 'window',
      selectionType: SelectionType.WINDOW,
      setup: () => {
        const parent = makeForegroundNote('note-parent' as UID, {
          indentLevel: 0,
          isParent: true,
          windowUid: undefined,
        })
        const previous = makeForegroundNote('note-previous' as UID, {
          parentUid: parent.uid,
          indentLevel: 1,
          windowUid: undefined,
        })
        const selected = makeForegroundWindow('window-structural' as UID, [], {
          parentUid: parent.uid,
          indentLevel: 1,
        })
        resetForegroundTree([parent, previous, selected])
        return selected
      },
      hasDuplicateTreeItem: true,
    },
    {
      label: 'tab',
      menu: 'tab',
      selectionType: SelectionType.TAB,
      setup: () => {
        const parent = makeForegroundTab('tab-parent' as UID, {
          isParent: true,
        })
        const previous = makeForegroundTab('tab-previous' as UID, {
          parentUid: parent.uid,
          indentLevel: 2,
        })
        const selected = makeForegroundTab('tab-structural' as UID, {
          parentUid: parent.uid,
          indentLevel: 2,
        })
        resetForegroundTree([
          makeForegroundWindow('window-1' as UID, [parent, previous, selected]),
        ])
        return selected
      },
      hasDuplicateTreeItem: true,
    },
    {
      label: 'note',
      menu: 'note',
      selectionType: SelectionType.NOTE,
      setup: () => {
        const parent = makeForegroundTab('tab-parent' as UID, {
          isParent: true,
        })
        const previous = makeForegroundNote('note-previous' as UID, {
          parentUid: parent.uid,
          indentLevel: 2,
        })
        const selected = makeForegroundNote('note-structural' as UID, {
          parentUid: parent.uid,
          indentLevel: 2,
        })
        resetForegroundTree([
          makeForegroundWindow('window-1' as UID, [parent, previous, selected]),
        ])
        return selected
      },
      hasDuplicateTreeItem: true,
    },
    {
      label: 'separator',
      menu: 'separator',
      selectionType: SelectionType.SEPARATOR,
      setup: () => {
        const parent = makeForegroundTab('tab-parent' as UID, {
          isParent: true,
        })
        const previous = makeForegroundTab('tab-previous' as UID, {
          parentUid: parent.uid,
          indentLevel: 2,
        })
        const selected = makeForegroundSeparator(
          'separator-structural' as UID,
          {
            parentUid: parent.uid,
            indentLevel: 2,
          },
        )
        resetForegroundTree([
          makeForegroundWindow('window-1' as UID, [parent, previous, selected]),
        ])
        return selected
      },
      hasDuplicateTreeItem: false,
    },
  ] as const)(
    'creates enabled generic indent menu actions for a selected $label through the merged context menu registry',
    ({ menu, selectionType, setup, hasDuplicateTreeItem }) => {
      const selected = setup()
      Selection.selectedItems.value = [{ item: selected, type: selectionType }]

      const items = createContextMenuItems(ContextMenu.contextMenuConfig(menu))
      const duplicateItem = items.find(
        (item) => item.id === 'duplicateTreeItem',
      )
      const increaseItem = items.find(
        (item) => item.id === 'treeItemIndentIncrease',
      )
      const decreaseItem = items.find(
        (item) => item.id === 'treeItemIndentDecrease',
      )

      if (hasDuplicateTreeItem) {
        expect(duplicateItem).toMatchObject({
          label: 'Duplicate',
          enabled: true,
        })
      } else {
        expect(duplicateItem).toBeUndefined()
      }
      expect(increaseItem).toMatchObject({
        label: 'Increase Indent',
        enabled: true,
      })
      expect(decreaseItem).toMatchObject({
        label: 'Decrease Indent',
        enabled: true,
      })

      if (hasDuplicateTreeItem) duplicateItem?.action?.()
      increaseItem?.action?.()
      decreaseItem?.action?.()

      if (hasDuplicateTreeItem) {
        expect(duplicateTreeItems).toHaveBeenCalledWith([selected.uid], false)
      } else {
        expect(duplicateTreeItems).not.toHaveBeenCalled()
      }
      expect(treeItemIndentIncrease).toHaveBeenCalledWith([selected.uid])
      expect(treeItemIndentDecrease).toHaveBeenCalledWith([selected.uid])
    },
  )

  it.each([
    {
      label: 'first root tab',
      menu: 'tab',
      selectionType: SelectionType.TAB,
      setup: () => {
        const selected = makeForegroundTab('tab-first' as UID)
        resetForegroundTree([
          makeForegroundWindow('window-1' as UID, [selected]),
        ])
        return selected
      },
      canIncrease: false,
      canDecrease: false,
    },
    {
      label: 'tab after separator',
      menu: 'tab',
      selectionType: SelectionType.TAB,
      setup: () => {
        const separator = makeForegroundSeparator('separator-1' as UID)
        const selected = makeForegroundTab('tab-after-separator' as UID)
        resetForegroundTree([
          makeForegroundWindow('window-1' as UID, [separator, selected]),
        ])
        return selected
      },
      canIncrease: false,
      canDecrease: false,
    },
    {
      label: 'top-level window',
      menu: 'window',
      selectionType: SelectionType.WINDOW,
      setup: () => {
        const selected = makeForegroundWindow('window-root' as UID)
        resetForegroundTree([selected])
        return selected
      },
      canIncrease: false,
      canDecrease: false,
    },
    {
      label: 'window after window',
      menu: 'window',
      selectionType: SelectionType.WINDOW,
      setup: () => {
        const previous = makeForegroundWindow('window-previous' as UID)
        const selected = makeForegroundWindow('window-after-window' as UID)
        resetForegroundTree([previous, selected])
        return selected
      },
      canIncrease: false,
      canDecrease: false,
    },
    {
      label: 'window-root note',
      menu: 'note',
      selectionType: SelectionType.NOTE,
      setup: () => {
        const selected = makeForegroundNote('note-window-root' as UID)
        resetForegroundTree([
          makeForegroundWindow('window-1' as UID, [selected]),
        ])
        return selected
      },
      canIncrease: false,
      canDecrease: true,
    },
    {
      label: 'window-root separator',
      menu: 'separator',
      selectionType: SelectionType.SEPARATOR,
      setup: () => {
        const selected = makeForegroundSeparator('separator-window-root' as UID)
        resetForegroundTree([
          makeForegroundWindow('window-1' as UID, [selected]),
        ])
        return selected
      },
      canIncrease: false,
      canDecrease: true,
    },
  ] as const)(
    'disables indent menu actions that cannot move a selected $label',
    ({ menu, selectionType, setup, canIncrease, canDecrease }) => {
      const selected = setup()
      Selection.selectedItems.value = [{ item: selected, type: selectionType }]

      const items = createContextMenuItems(ContextMenu.contextMenuConfig(menu))
      const increaseItem = items.find(
        (item) => item.id === 'treeItemIndentIncrease',
      )
      const decreaseItem = items.find(
        (item) => item.id === 'treeItemIndentDecrease',
      )

      expect(increaseItem).toMatchObject({
        label: 'Increase Indent',
        enabled: canIncrease,
      })
      expect(decreaseItem).toMatchObject({
        label: 'Decrease Indent',
        enabled: canDecrease,
      })
    },
  )

  it('disables indent actions when none of the selected items can move', () => {
    const firstRootTab = makeForegroundTab('tab-first' as UID)
    const separator = makeForegroundSeparator('separator-1' as UID)
    const tabAfterSeparator = makeForegroundTab('tab-after-separator' as UID)
    const rootWindow = makeForegroundWindow('window-root' as UID)
    resetForegroundTree([
      makeForegroundWindow('window-1' as UID, [
        firstRootTab,
        separator,
        tabAfterSeparator,
      ]),
      rootWindow,
    ])
    Selection.selectedItems.value = [
      { item: firstRootTab, type: SelectionType.TAB },
      { item: tabAfterSeparator, type: SelectionType.TAB },
      { item: rootWindow, type: SelectionType.WINDOW },
    ]

    const items = createContextMenuItems(ContextMenu.contextMenuConfig('tab'))

    expect(
      items.find((item) => item.id === 'treeItemIndentIncrease'),
    ).toMatchObject({ enabled: false })
    expect(
      items.find((item) => item.id === 'treeItemIndentDecrease'),
    ).toMatchObject({ enabled: false })
  })

  it('enables indent actions when any selected item can move', () => {
    const stuck = makeForegroundTab('tab-stuck' as UID)
    const parent = makeForegroundTab('tab-parent' as UID, { isParent: true })
    const previous = makeForegroundTab('tab-previous' as UID, {
      parentUid: parent.uid,
      indentLevel: 2,
    })
    const movable = makeForegroundTab('tab-movable' as UID, {
      parentUid: parent.uid,
      indentLevel: 2,
    })
    resetForegroundTree([
      makeForegroundWindow('window-1' as UID, [
        stuck,
        parent,
        previous,
        movable,
      ]),
    ])
    Selection.selectedItems.value = [
      { item: stuck, type: SelectionType.TAB },
      { item: movable, type: SelectionType.TAB },
    ]

    const items = createContextMenuItems(ContextMenu.contextMenuConfig('tab'))

    expect(
      items.find((item) => item.id === 'treeItemIndentIncrease'),
    ).toMatchObject({ enabled: true })
    expect(
      items.find((item) => item.id === 'treeItemIndentDecrease'),
    ).toMatchObject({ enabled: true })
  })

  it('selects the right-clicked tab and opens its browser menu', () => {
    const tab = makeForegroundTab('tab-context' as UID, {
      state: State.OPEN,
    })

    handleContextMenuClick(
      ContextMenuType.Tab,
      { ctrlKey: false, metaKey: false } as MouseEvent,
      undefined,
      tab,
    )

    expect(Selection.selectedItems.value).toEqual([
      { item: tab, type: SelectionType.TAB },
    ])
    expect(tab.selected).toBe(true)
    expect(browser.menus.create).toHaveBeenCalled()
  })

  it('logs overrideContext failures without preventing menu clear or creation', () => {
    const error = new Error('override unavailable')
    vi.mocked(browser.menus.overrideContext).mockImplementation(() => {
      throw error
    })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const tab = makeForegroundTab('tab-open' as UID, {
      state: State.OPEN,
    })
    Selection.selectedItems.value = [{ item: tab, type: SelectionType.TAB }]

    try {
      open(ContextMenuType.Tab)

      expect(consoleError).toHaveBeenCalledWith(
        'Error overriding context menu:',
        error,
      )
      expect(browser.menus.removeAll).toHaveBeenCalledTimes(1)
      expect(browser.menus.create).toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
    }
  })

  it('clears old browser items but creates nothing when a context type has no mapped items', () => {
    const original = Settings.values.contextMenuPanelItems
    Settings.values.contextMenuPanelItems = [
      { id: 'missingPanelAction', visible: true },
    ]

    try {
      open(ContextMenuType.Panel)

      expect(browser.menus.removeAll).toHaveBeenCalledTimes(1)
      expect(browser.menus.create).not.toHaveBeenCalled()
    } finally {
      Settings.values.contextMenuPanelItems = original
    }
  })

  it('builds each menu from the actions the user shows, in their order', () => {
    const original = Settings.values.contextMenuTabItems
    Settings.values.contextMenuTabItems = [
      { id: 'saveTab', visible: true },
      { id: 'deleteTreeItem', visible: false },
      { id: 'openTab', visible: true },
    ]
    const tab = makeForegroundTab('tab-layout' as UID)
    resetForegroundTree([makeForegroundWindow('window-layout' as UID, [tab])])
    Selection.selectedItems.value = [{ item: tab, type: SelectionType.TAB }]

    try {
      open(ContextMenuType.Tab)

      expect(
        vi.mocked(browser.menus.create).mock.calls.map(([item]) => item.title),
      ).toEqual(['Save', 'Open'])
    } finally {
      Settings.values.contextMenuTabItems = original
    }
  })

  it('names every customizable action in settings as its menu item does', () => {
    for (const config of Object.values(CONTEXT_MENU_DEFAULTS)) {
      for (const { id } of config) {
        const key = CONTEXT_MENU_ACTION_LABELS[id]
        expect(key, id).toBeDefined()
        expect(ContextMenu.contextMenuItems[id]().label, id).toBe(i18n.t(key))
      }
    }
  })

  function openSavedTabMenu(layout: { id: string; visible: boolean }[]) {
    Settings.values.contextMenuTabItems = layout
    const tab = makeForegroundTab('tab-dividers' as UID)
    resetForegroundTree([makeForegroundWindow('window-dividers' as UID, [tab])])
    Selection.selectedItems.value = [{ item: tab, type: SelectionType.TAB }]
    open(ContextMenuType.Tab)
    return vi
      .mocked(browser.menus.create)
      .mock.calls.map(([item]) =>
        item.type === 'separator'
          ? '---'
          : `${item.title}${item.enabled === false ? ' (disabled)' : ''}`,
      )
  }

  it('shows the dividers the user added, without any at the ends or two together', () => {
    const original = Settings.values.contextMenuTabItems
    try {
      expect(
        openSavedTabMenu([
          { id: 'divider-1', visible: true },
          { id: 'openTab', visible: true },
          { id: 'divider-2', visible: true },
          { id: 'deleteTreeItem', visible: false },
          { id: 'divider-3', visible: true },
          { id: 'pinTab', visible: true },
          { id: 'divider-4', visible: true },
        ]),
      ).toEqual(['Open', '---', 'Pin'])
    } finally {
      Settings.values.contextMenuTabItems = original
    }
  })

  it('greys out unavailable actions, or leaves them out when the user asks', () => {
    const original = Settings.values.contextMenuTabItems
    const layout = [
      { id: 'openTab', visible: true },
      { id: 'divider-1', visible: true },
      { id: 'saveTab', visible: true },
      { id: 'reloadTab', visible: true },
      { id: 'divider-2', visible: true },
      { id: 'pinTab', visible: true },
      { id: 'unpinTab', visible: true },
    ]
    try {
      // A saved, unpinned tab can be opened and pinned, nothing more.
      expect(openSavedTabMenu(layout)).toEqual([
        'Open',
        '---',
        'Save (disabled)',
        'Reload (disabled)',
        '---',
        'Pin',
        'Unpin (disabled)',
      ])

      vi.mocked(browser.menus.create).mockClear()
      Settings.values.contextMenuHideUnavailableItems = true
      expect(openSavedTabMenu(layout)).toEqual(['Open', '---', 'Pin'])
    } finally {
      Settings.values.contextMenuTabItems = original
      Settings.values.contextMenuHideUnavailableItems = false
    }
  })

  it('leaves unavailable choices and the dividers they strand out of submenus when asked', async () => {
    Settings.values.contextMenuHideUnavailableItems = true
    const titles = (parentTitle: string) => {
      const created = vi
        .mocked(browser.menus.create)
        .mock.calls.map(([item]) => item)
      const parent = created.find((item) => item.title === parentTitle)
      return created
        .filter((item) => item.parentId === parent?.id)
        .map((item) => (item.type === 'separator' ? '---' : item.title))
    }
    try {
      createContextMenu([
        {
          id: 'some',
          label: 'Some',
          submenu: [
            { id: 'none', label: 'None', enabled: false },
            { id: 'afterNone', label: '', type: 'separator' },
            { id: 'first', label: 'First' },
          ],
          loadSubmenu: async () => [
            { id: 'beforeLoaded', label: '', type: 'separator' },
            { id: 'loaded', label: 'Loaded' },
          ],
        },
        {
          id: 'only-loaded',
          label: 'Only Loaded',
          submenu: [{ id: 'clear', label: 'Clear', enabled: false }],
          loadSubmenu: async () => [
            { id: 'afterClear', label: '', type: 'separator' },
            { id: 'choice', label: 'Choice' },
          ],
        },
      ])

      await vi.waitFor(() =>
        expect(browser.menus.refresh).toHaveBeenCalledTimes(2),
      )
      expect(titles('Some')).toEqual(['First', '---', 'Loaded'])
      expect(titles('Only Loaded')).toEqual(['Choice'])
    } finally {
      Settings.values.contextMenuHideUnavailableItems = false
    }
  })

  it('shows no menu when the user hides every action', () => {
    const original = Settings.values.contextMenuPanelItems
    Settings.values.contextMenuPanelItems = original.map((entry) => ({
      ...entry,
      visible: false,
    }))

    try {
      open(ContextMenuType.Panel)

      expect(browser.menus.removeAll).toHaveBeenCalledTimes(1)
      expect(browser.menus.create).not.toHaveBeenCalled()
    } finally {
      Settings.values.contextMenuPanelItems = original
    }
  })
})
