import { DEFAULT_SETTINGS } from '@/defaults/settings'
import * as Messages from '@/services/foreground-messages'
import { SessionTree } from '@/services/foreground-tree'
import { closeModal, ModalState } from '@/services/modal-state'
import { Selection } from '@/services/selection'
import { getLogicalTreeOrder } from '@/services/selection-actions'
import { Settings } from '@/services/settings'
import {
  handleTreeKeydown,
  keyboardMoveTarget,
  navigationTarget,
  selectKeyboardItem,
  setupTreeKeyboard,
} from '@/services/tree-keyboard'
import { SelectionType, State, type TreeItem } from '@/types/session-tree'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { flushMicrotasks, installFakeBrowser } from '../../helpers/fake-browser'
import { expectForegroundIndexes } from '../../helpers/foreground-invariants'
import { keydown } from '../../helpers/keyboard-events'
import {
  makeForegroundNote,
  makeForegroundSeparator,
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../../helpers/foreground-tree-fixtures'

function fixture(): TreeItem[] {
  const window = makeForegroundWindow('window' as UID, [
    makeForegroundTab('parent' as UID, { isParent: true, state: State.OPEN }),
    makeForegroundTab('child' as UID, {
      parentUid: 'parent' as UID,
      indentLevel: 2,
      state: State.SAVED,
    }),
    makeForegroundTab('sibling' as UID, { state: State.DISCARDED }),
    makeForegroundNote('note' as UID),
    makeForegroundSeparator('separator' as UID),
  ])
  resetForegroundTree([window])
  return getLogicalTreeOrder()
}

describe('tree keyboard interaction', () => {
  beforeEach(() => {
    resetForegroundTree()
    Selection.clearSelection()
    closeModal()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    closeModal()
  })

  it('accepts a close shortcut while activation is waiting for Firefox to finish reopening', async () => {
    installFakeBrowser()
    let listener!: (event: KeyboardEvent) => void
    vi.stubGlobal('window', {
      addEventListener: (_name: string, callback: typeof listener) => {
        listener = callback
      },
      removeEventListener: vi.fn(),
    })
    const items = fixture()
    selectKeyboardItem(items[1])
    Settings.values.shortcutClose = 'C'
    let finishOpening!: () => void
    vi.spyOn(Messages, 'treeItemDoubleClick').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishOpening = resolve
        }),
    )
    const close = vi.spyOn(Messages, 'closeTab').mockResolvedValue()
    const dispose = setupTreeKeyboard(() => items)
    try {
      listener(keydown('Enter'))
      const event = keydown('c')
      listener(event)
      await flushMicrotasks()
      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(close).toHaveBeenCalledWith(
        (items[1] as { id: number }).id,
        items[1].uid,
      )
    } finally {
      finishOpening()
      await flushMicrotasks()
      dispose()
    }
  })

  it('waits for a sibling move before computing another, while allowing selection navigation', async () => {
    installFakeBrowser()
    let listener!: (event: KeyboardEvent) => void
    vi.stubGlobal('window', {
      addEventListener: (_name: string, callback: typeof listener) => {
        listener = callback
      },
      removeEventListener: vi.fn(),
    })
    const items = fixture()
    selectKeyboardItem(items[4])
    let finishMoving!: () => void
    const move = vi.spyOn(Messages, 'moveTreeItems').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishMoving = resolve
        }),
    )
    const dispose = setupTreeKeyboard(() => items)
    try {
      listener(keydown('ArrowUp', { ctrlKey: true }))
      listener(keydown('ArrowUp', { ctrlKey: true, repeat: true }))
      listener(keydown('ArrowDown'))
      await flushMicrotasks()
      expect(move).toHaveBeenCalledOnce()
      expect(Selection.selectedItems.value[0].item.uid).toBe(items[5].uid)
    } finally {
      finishMoving()
      await flushMicrotasks()
      dispose()
    }
  })

  it('navigates only visible rows and wraps at the tree ends', async () => {
    const [window, parent, child, sibling, note, separator] = fixture()
    const visible = [window, parent, sibling, note, separator]
    selectKeyboardItem(parent)
    await handleTreeKeydown(keydown('ArrowDown'), visible)
    expect(Selection.selectedItems.value[0].item.uid).toBe(sibling.uid)
    expect(child.selected).toBe(false)
    await handleTreeKeydown(keydown('ArrowUp'), visible)
    expect(Selection.selectedItems.value[0].item.uid).toBe(parent.uid)
    expect(navigationTarget(window, 'ArrowUp', visible)?.uid).toBe(
      separator.uid,
    )
    expect(navigationTarget(separator, 'ArrowDown', visible)?.uid).toBe(
      window.uid,
    )
    expect(navigationTarget(window, 'ArrowDown', [window])?.uid).toBe(
      window.uid,
    )
    expect(navigationTarget(window, 'ArrowDown', [])).toBeUndefined()
    expectForegroundIndexes()
  })

  it('selects parents and first visible children without expanding collapsed branches', async () => {
    const [window, parent, child, ...rest] = fixture()
    const visible = [window, parent, child, ...rest]
    selectKeyboardItem(parent)
    await handleTreeKeydown(keydown('ArrowRight'), visible)
    expect(Selection.selectedItems.value[0].item.uid).toBe(child.uid)
    await handleTreeKeydown(keydown('ArrowLeft'), visible)
    expect(Selection.selectedItems.value[0].item.uid).toBe(parent.uid)
    expect(navigationTarget(parent, 'ArrowLeft', visible)?.uid).toBe(window.uid)
    expect(
      navigationTarget(parent, 'ArrowRight', [window, parent, ...rest]),
    ).toBeUndefined()
  })

  it('skips saved items and notes with Alt+arrows and includes unloaded open tabs', async () => {
    const items = fixture()
    selectKeyboardItem(items[1])
    await handleTreeKeydown(keydown('ArrowDown', { altKey: true }), items)
    expect(Selection.selectedItems.value[0].item.uid).toBe('sibling')
    await handleTreeKeydown(keydown('ArrowUp', { altKey: true }), items)
    expect(Selection.selectedItems.value[0].item.uid).toBe('parent')
    await handleTreeKeydown(keydown('ArrowUp', { altKey: true }), items)
    expect(Selection.selectedItems.value[0].item.uid).toBe('sibling')
    await handleTreeKeydown(keydown('ArrowDown', { altKey: true }), items)
    expect(Selection.selectedItems.value[0].item.uid).toBe('parent')
    expect(navigationTarget(items[1], 'ArrowUp', [items[1]], true)?.uid).toBe(
      'parent',
    )
    expect(
      navigationTarget(items[0], 'ArrowDown', [items[0], items[4]], true),
    ).toBeUndefined()
  })

  it('extends and shrinks a range from the anchor with Shift+Up/Down', async () => {
    const [window, parent, child, sibling, note, separator] = fixture()
    const visible = [window, parent, sibling, note, separator]
    const selectedUids = () =>
      Selection.selectedItems.value.map(({ item }) => item.uid)
    selectKeyboardItem(sibling)
    const event = keydown('ArrowDown', { shiftKey: true })
    await handleTreeKeydown(event, visible)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    await handleTreeKeydown(keydown('ArrowDown', { shiftKey: true }), visible)
    expect(selectedUids()).toEqual([sibling.uid, note.uid, separator.uid])
    // Stops at the tree end instead of wrapping like plain arrows.
    await handleTreeKeydown(keydown('ArrowDown', { shiftKey: true }), visible)
    expect(selectedUids()).toEqual([sibling.uid, note.uid, separator.uid])
    // Reversing shrinks back to the anchor, then grows past it.
    await handleTreeKeydown(keydown('ArrowUp', { shiftKey: true }), visible)
    await handleTreeKeydown(keydown('ArrowUp', { shiftKey: true }), visible)
    expect(selectedUids()).toEqual([sibling.uid])
    await handleTreeKeydown(keydown('ArrowUp', { shiftKey: true }), visible)
    // Like shift-click, the range covers the hidden child in between.
    expect(selectedUids()).toEqual([parent.uid, child.uid, sibling.uid])
    expect(Selection.anchor.value?.uid).toBe(sibling.uid)
    // A plain arrow drops the range and moves on from its end.
    await handleTreeKeydown(keydown('ArrowUp'), visible)
    expect(selectedUids()).toEqual([window.uid])
    expect(Selection.rangeEnd.value).toBeUndefined()
  })

  it('continues a shift-click range with Shift+arrows from the clicked end', async () => {
    const [window, parent, child, sibling, note] = fixture()
    const visible = [window, parent, child, sibling, note]
    Selection.selectItem(parent, SelectionType.TAB, {
      shiftKey: false,
    } as MouseEvent)
    Selection.selectItem(sibling, SelectionType.TAB, {
      shiftKey: true,
    } as MouseEvent)
    await handleTreeKeydown(keydown('ArrowDown', { shiftKey: true }), visible)
    expect(Selection.selectedItems.value.map(({ item }) => item.uid)).toEqual([
      parent.uid,
      child.uid,
      sibling.uid,
      note.uid,
    ])
    // A plain click resets the range end to the clicked item.
    Selection.selectItem(note, SelectionType.NOTE, {
      shiftKey: false,
    } as MouseEvent)
    expect(Selection.rangeEnd.value).toBeUndefined()
    await handleTreeKeydown(keydown('ArrowUp', { shiftKey: true }), visible)
    expect(Selection.selectedItems.value.map(({ item }) => item.uid)).toEqual([
      sibling.uid,
      note.uid,
    ])
  })

  it('ignores Shift+arrows with nothing selected or focused, and Ctrl+Shift+arrows', async () => {
    const items = fixture()
    const event = keydown('ArrowDown', { shiftKey: true })
    await handleTreeKeydown(event, items)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(Selection.selectedItems.value).toEqual([])
    selectKeyboardItem(items[1])
    await handleTreeKeydown(
      keydown('ArrowDown', { shiftKey: true, ctrlKey: true }),
      items,
    )
    expect(Selection.selectedItems.value.map(({ item }) => item.uid)).toEqual([
      items[1].uid,
    ])
  })

  it('starts a Shift+arrow range at the focused row, and restarts it when the anchor is gone', async () => {
    const [window, parent, child, sibling] = fixture()
    const visible = [window, parent, child, sibling]
    const row = {
      closest: (selector: string) =>
        selector === '[drag-and-drop-id]'
          ? { getAttribute: () => parent.uid }
          : null,
    } as unknown as HTMLElement
    await handleTreeKeydown(
      keydown('ArrowDown', { shiftKey: true, target: row }),
      visible,
    )
    expect(Selection.selectedItems.value.map(({ item }) => item.uid)).toEqual([
      parent.uid,
      child.uid,
    ])
    // An anchor no longer in the tree cannot range: select the next row only.
    Selection.anchor.value = { ...window, uid: 'removed' as UID }
    await handleTreeKeydown(keydown('ArrowDown', { shiftKey: true }), visible)
    expect(Selection.selectedItems.value.map(({ item }) => item.uid)).toEqual([
      sibling.uid,
    ])
    expect(Selection.anchor.value?.uid).toBe(sibling.uid)
  })

  it('uses the active end after an update swaps the range end object', async () => {
    const [window, parent, child, sibling, note] = fixture()
    selectKeyboardItem(parent)
    await handleTreeKeydown(keydown('ArrowDown', { shiftKey: true }), [
      window,
      parent,
      child,
      sibling,
      note,
    ])
    fixture()
    Selection.reconcileSelection()
    const current = getLogicalTreeOrder()
    expect(Selection.rangeEnd.value).toBe(
      current.find((item) => item.uid === child.uid),
    )
    await handleTreeKeydown(keydown('ArrowDown', { shiftKey: true }), current)
    expect(Selection.selectedItems.value.map(({ item }) => item.uid)).toEqual([
      parent.uid,
      child.uid,
      sibling.uid,
    ])
  })

  it('uses the same activation as double-click, and opens notes for editing', async () => {
    const items = fixture()
    const activate = vi
      .spyOn(Messages, 'treeItemDoubleClick')
      .mockResolvedValue()
    selectKeyboardItem(items[1])
    await handleTreeKeydown(keydown('Enter'), items)
    expect(activate).toHaveBeenCalledWith(items[1])
    selectKeyboardItem(items[4])
    await handleTreeKeydown(keydown('Enter'), items)
    expect(ModalState.active?.kind).toBe('editNote')
  })

  it('remaps activation and collapse, and leaves the old keys inactive', async () => {
    const items = fixture()
    const activate = vi
      .spyOn(Messages, 'treeItemDoubleClick')
      .mockResolvedValue()
    const collapse = vi
      .spyOn(Messages, 'toggleCollapseTab')
      .mockImplementation(() => undefined)
    Settings.values.shortcutActivate = 'A'
    Settings.values.shortcutCollapse = 'Ctrl+K'
    selectKeyboardItem(items[1])
    const enter = keydown('Enter')
    await handleTreeKeydown(enter, items)
    await handleTreeKeydown(keydown(' '), items)
    expect(enter.preventDefault).not.toHaveBeenCalled()
    expect(activate).not.toHaveBeenCalled()
    expect(collapse).not.toHaveBeenCalled()
    await handleTreeKeydown(keydown('a'), items)
    await handleTreeKeydown(keydown('k', { ctrlKey: true }), items)
    expect(activate).toHaveBeenCalledOnce()
    expect(collapse).toHaveBeenCalledWith(items[1].uid, undefined)
  })

  it('never handles typing, dialogs, composition, or already handled events', async () => {
    const items = fixture()
    const activate = vi
      .spyOn(Messages, 'treeItemDoubleClick')
      .mockResolvedValue()
    selectKeyboardItem(items[1])
    for (const overrides of [
      { target: { closest: () => ({}) } as unknown as HTMLElement },
      { isComposing: true },
      { defaultPrevented: true },
    ]) {
      const event = keydown('Enter', overrides)
      await handleTreeKeydown(event, items)
      expect(event.preventDefault).not.toHaveBeenCalled()
    }
    ModalState.active = {
      kind: 'editNote',
      note: makeForegroundNote('editing' as UID),
    }
    await handleTreeKeydown(keydown('Enter'), items)
    expect(activate).not.toHaveBeenCalled()
  })

  it('uses existing indent commands for Ctrl+Left/Right', async () => {
    const items = fixture()
    const increase = vi
      .spyOn(Messages, 'treeItemIndentIncrease')
      .mockImplementation(() => undefined)
    const decrease = vi
      .spyOn(Messages, 'treeItemIndentDecrease')
      .mockImplementation(() => undefined)
    selectKeyboardItem(items[3])
    await handleTreeKeydown(keydown('ArrowRight', { ctrlKey: true }), items)
    expect(increase).toHaveBeenCalledWith(['sibling'])
    selectKeyboardItem(items[2])
    await handleTreeKeydown(keydown('ArrowLeft', { ctrlKey: true }), items)
    expect(decrease).toHaveBeenCalledWith(['child'])
  })

  it('moves after a sibling subtree, never into it, using drag descendant settings', async () => {
    const items = fixture()
    const move = vi.spyOn(Messages, 'moveTreeItems').mockResolvedValue()
    selectKeyboardItem(items[3])
    await handleTreeKeydown(keydown('ArrowUp', { ctrlKey: true }), items)
    expect(move).toHaveBeenLastCalledWith(
      ['sibling'],
      0,
      undefined,
      'window',
      false,
      false,
    )
    selectKeyboardItem(items[1])
    items[1].collapsed = true
    await handleTreeKeydown(keydown('ArrowDown', { ctrlKey: true }), items)
    expect(move).toHaveBeenLastCalledWith(
      ['parent'],
      3,
      undefined,
      'window',
      false,
      true,
    )
    Settings.values.includeChildrenOfSelectedItems = 'never'
    await handleTreeKeydown(keydown('ArrowDown', { ctrlKey: true }), items)
    expect(move).toHaveBeenLastCalledWith(
      ['parent'],
      3,
      undefined,
      'window',
      false,
      false,
    )
  })

  it('outdents at either sibling boundary and keeps tabs inside windows', () => {
    const items = fixture()
    expect(keyboardMoveTarget(items[2], -1)).toEqual({
      targetIndex: 0,
      parentUid: undefined,
      targetWindowUid: 'window',
    })
    expect(keyboardMoveTarget(items[2], 1)).toEqual({
      targetIndex: 2,
      parentUid: undefined,
      targetWindowUid: 'window',
    })
    expect(keyboardMoveTarget(items[1], -1)).toBeUndefined()
    expect(keyboardMoveTarget(items[0], -1)).toBeUndefined()
    expect(keyboardMoveTarget(items[5], 1)).toEqual({
      targetIndex: 1,
      parentUid: undefined,
      targetWindowUid: undefined,
    })
    expectForegroundIndexes()
  })

  it('moves selected siblings together according to the drag selection preference', async () => {
    const items = fixture()
    const move = vi.spyOn(Messages, 'moveTreeItems').mockResolvedValue()
    selectKeyboardItem(items[3])
    Selection.selectItem(items[4], SelectionType.NOTE, {
      ctrlKey: true,
    } as MouseEvent)
    await handleTreeKeydown(keydown('ArrowUp', { ctrlKey: true }), items)
    expect(move).toHaveBeenLastCalledWith(
      ['sibling', 'note'],
      0,
      undefined,
      'window',
      false,
      false,
    )
    Settings.values.includeSelectedItemsWithDraggedItem = false
    await handleTreeKeydown(keydown('ArrowUp', { ctrlKey: true }), items)
    expect(move).toHaveBeenLastCalledWith(
      ['note'],
      2,
      undefined,
      'window',
      false,
      false,
    )
  })

  it('keeps selection on canonical foreground objects after snapshots and drops deleted selections', () => {
    const items = fixture()
    selectKeyboardItem(items[1])
    const snapshot = structuredClone(toRaw(SessionTree.reactiveItems.value))
    snapshot[0].selected = false
    if ('children' in snapshot[0])
      snapshot[0].children.forEach((item) => {
        item.selected = false
      })
    SessionTree.replaceSessionTree(snapshot)
    Selection.reconcileSelection()
    expect(SessionTree.tabsByUid.get('parent' as UID)?.selected).toBe(true)
    SessionTree.replaceSessionTree([])
    Selection.reconcileSelection()
    expect(Selection.selectedItems.value).toEqual([])
    expect(Selection.anchor.value).toBeUndefined()
    expectForegroundIndexes()
  })

  it('runs opt-in close/save/reload/pin/duplicate actions and edits the selected kind', async () => {
    const items = fixture()
    selectKeyboardItem(items[1])
    const close = vi.spyOn(Messages, 'closeTab').mockResolvedValue()
    const save = vi.spyOn(Messages, 'saveTabs').mockResolvedValue()
    vi.spyOn(Messages, 'saveWindows').mockResolvedValue()
    const reload = vi.spyOn(Messages, 'reloadTabs').mockResolvedValue()
    const pin = vi.spyOn(Messages, 'pinTabs').mockResolvedValue()
    const unpin = vi.spyOn(Messages, 'unpinTabs').mockResolvedValue()
    const duplicate = vi
      .spyOn(Messages, 'duplicateTreeItems')
      .mockImplementation(() => {})
    for (const [setting, letter] of [
      ['shortcutClose', 'C'],
      ['shortcutSave', 'S'],
      ['shortcutReload', 'R'],
      ['shortcutPin', 'P'],
      ['shortcutDuplicate', 'D'],
      ['shortcutEdit', 'E'],
    ] as const)
      Settings.values[setting] = letter
    for (const letter of ['c', 's', 'r', 'p', 'd'])
      await handleTreeKeydown(keydown(letter), items)
    expect(close).toHaveBeenCalledWith(
      (items[1] as { id: number }).id,
      'parent',
    )
    expect(save).toHaveBeenCalledWith([items[1]])
    expect(reload).toHaveBeenCalledWith([items[1]])
    expect(pin).toHaveBeenCalledWith([items[1]])
    expect(duplicate).toHaveBeenCalledWith(['parent'], false)
    ;(items[1] as { pinned: boolean }).pinned = true
    await handleTreeKeydown(keydown('p'), items)
    expect(unpin).toHaveBeenCalledWith([items[1]])
    await handleTreeKeydown(keydown('e'), items)
    expect(ModalState.active?.kind).toBe('editCustomLabel')
  })

  it('applies reload, unload and pin shortcuts to every tab of a selected window', async () => {
    const items = fixture()
    selectKeyboardItem(items[0])
    Settings.values.shortcutReload = 'R'
    Settings.values.shortcutUnload = 'U'
    Settings.values.shortcutPin = 'P'
    // A window always expands to its tabs, whatever the descendant scope says.
    Settings.values.contextMenuReloadDescendants = 'never'
    Settings.values.contextMenuUnloadDescendants = 'never'
    Settings.values.contextMenuPinDescendants = 'never'
    const reload = vi.spyOn(Messages, 'reloadTabs').mockResolvedValue()
    const unload = vi.spyOn(Messages, 'unloadTabs').mockResolvedValue()
    const pin = vi.spyOn(Messages, 'pinTabs').mockResolvedValue()
    const windowTabs = items.slice(1, 4)

    for (const letter of ['r', 'u', 'p'])
      await handleTreeKeydown(keydown(letter), items)

    expect(reload).toHaveBeenCalledWith(windowTabs)
    expect(unload).toHaveBeenCalledWith(windowTabs)
    expect(pin).toHaveBeenCalledWith(windowTabs)
  })

  it('unloads selected tabs, including descendants per the unload scope', async () => {
    const items = fixture()
    selectKeyboardItem(items[1])
    Settings.values.shortcutUnload = 'U'
    const unload = vi.spyOn(Messages, 'unloadTabs').mockResolvedValue()

    Settings.values.contextMenuUnloadDescendants = 'never'
    await handleTreeKeydown(keydown('u'), items)
    expect(unload).toHaveBeenLastCalledWith([items[1]])

    Settings.values.contextMenuUnloadDescendants = 'always'
    await handleTreeKeydown(keydown('u'), items)
    expect(unload).toHaveBeenLastCalledWith([
      expect.objectContaining({ uid: 'parent' }),
      expect.objectContaining({ uid: 'child' }),
    ])
  })

  it('duplicates descendants according to the configured duplicate scope', async () => {
    const items = fixture()
    selectKeyboardItem(items[1])
    Settings.values.shortcutDuplicate = 'D'
    Settings.values.duplicateTreeItemDescendants = 'complete-subtree'
    const duplicate = vi
      .spyOn(Messages, 'duplicateTreeItems')
      .mockImplementation(() => {})

    await handleTreeKeydown(keydown('d'), items)

    expect(duplicate).toHaveBeenCalledWith(['parent', 'child'], false)
  })

  it('closes saved items immediately, like the close button, without opening a modal', async () => {
    const items = fixture()
    Settings.values.shortcutClose = 'Delete'
    const closeTab = vi.spyOn(Messages, 'closeTab').mockResolvedValue()
    const closeWindow = vi.spyOn(Messages, 'closeWindow').mockResolvedValue()
    SessionTree.windowsByUid.get('window' as UID)!.state = State.SAVED
    for (const target of [items[2], items[0]]) {
      selectKeyboardItem(target)
      await handleTreeKeydown(keydown('Delete'), items)
      expect(ModalState.active).toBeNull()
    }
    expect(closeTab).toHaveBeenCalledWith(
      (items[2] as { id: number }).id,
      items[2].uid,
    )
    expect(closeWindow).toHaveBeenCalledWith(
      (items[0] as { id: number }).id,
      items[0].uid,
    )
    expectForegroundIndexes()
  })

  it('deletes notes and separators immediately with the same commands as their delete buttons', async () => {
    const items = fixture()
    Settings.values.shortcutClose = 'Delete'
    const removeNote = vi
      .spyOn(Messages, 'removeNote')
      .mockImplementation(() => {})
    const removeSeparator = vi
      .spyOn(Messages, 'removeSeparator')
      .mockImplementation(() => {})
    for (const item of items.slice(4)) {
      selectKeyboardItem(item)
      await handleTreeKeydown(keydown('Delete'), items)
      expect(ModalState.active).toBeNull()
    }
    expect(removeNote).toHaveBeenCalledWith('note')
    expect(removeSeparator).toHaveBeenCalledWith('separator')
    expectForegroundIndexes()
  })

  it('matches row deletion without applying the context menu descendant preference', async () => {
    const items = fixture()
    Settings.values.shortcutClose = 'Delete'
    Settings.values.contextMenuDeleteDescendants = 'always'
    items[4].isParent = true
    items[5].parentUid = items[4].uid
    items[5].indentLevel = 2
    const closeTab = vi.spyOn(Messages, 'closeTab').mockResolvedValue()
    const removeNote = vi
      .spyOn(Messages, 'removeNote')
      .mockImplementation(() => {})
    const removeSeparator = vi
      .spyOn(Messages, 'removeSeparator')
      .mockImplementation(() => {})
    for (const item of [items[1], items[4]]) {
      selectKeyboardItem(item)
      await handleTreeKeydown(keydown('Delete'), items)
    }
    expect(closeTab).toHaveBeenCalledExactlyOnceWith(
      (items[1] as { id: number }).id,
      items[1].uid,
    )
    expect(removeNote).toHaveBeenCalledExactlyOnceWith(items[4].uid)
    expect(removeSeparator).not.toHaveBeenCalled()
    expectForegroundIndexes()
  })

  it.each([
    ['note', 'separator'],
    ['separator', 'note'],
  ])(
    'focuses a surviving neighbor after deleting %s without selecting it',
    async (deletedUid, neighborUid) => {
      installFakeBrowser()
      vi.stubGlobal('window', {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })
      const items = fixture()
      const body = {}
      const documentMock = { activeElement: body, body, querySelector: vi.fn() }
      const rows = new Map(
        items.map((item) => {
          const row = {
            closest: (selector: string) =>
              selector === '[drag-and-drop-id]' ? row : null,
            getAttribute: () => item.uid,
            focus: vi.fn(() => {
              documentMock.activeElement = row
            }),
            scrollIntoView: vi.fn(),
          }
          return [item.uid, row] as const
        }),
      )
      documentMock.querySelector.mockImplementation((selector: string) =>
        rows.get(selector.split('"')[1] as UID),
      )
      vi.stubGlobal('document', documentMock)
      vi.stubGlobal('CSS', { escape: (value: string) => value })
      const visible = () => getLogicalTreeOrder()
      const dispose = setupTreeKeyboard(visible)
      try {
        selectKeyboardItem(items.find((item) => item.uid === deletedUid)!)
        await nextTick()
        const snapshot = structuredClone(toRaw(SessionTree.reactiveItems.value))
        if ('children' in snapshot[0])
          snapshot[0].children = snapshot[0].children.filter(
            (item) => item.uid !== deletedUid,
          )
        SessionTree.replaceSessionTree(snapshot)
        Selection.reconcileSelection()
        await nextTick()
        await nextTick()
        expect(documentMock.activeElement).toBe(rows.get(neighborUid as UID))
        expect(Selection.selectedItems.value).toEqual([])
        expect(visible().some((item) => item.selected)).toBe(false)
        await handleTreeKeydown(
          keydown('ArrowDown', {
            target: rows.get(neighborUid as UID) as unknown as EventTarget,
          }),
          visible(),
        )
        expect(Selection.selectedItems.value).toHaveLength(1)
        expect(Selection.selectedItems.value[0].item.uid).toBe(
          navigationTarget(
            visible().find((item) => item.uid === neighborUid)!,
            'ArrowDown',
            visible(),
          )?.uid,
        )
        expectForegroundIndexes()
      } finally {
        dispose()
        await nextTick()
      }
    },
  )

  /*
   * After every update that changed the visible rows, the focused row was
   * focused again and scrolled into view, even when it was still there.
   * Scrolling forces a layout of every row.
   */
  it('leaves a focused row alone when an update keeps it', async () => {
    installFakeBrowser()
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    const items = fixture()
    const body = {}
    const documentMock = { activeElement: body, body, querySelector: vi.fn() }
    const rows = new Map(
      items.map((item) => {
        const row = {
          isConnected: true,
          closest: (selector: string) =>
            selector === '[drag-and-drop-id]' ? row : null,
          getAttribute: () => item.uid,
          focus: vi.fn(() => {
            documentMock.activeElement = row
          }),
          scrollIntoView: vi.fn(),
        }
        return [item.uid, row] as const
      }),
    )
    documentMock.querySelector.mockImplementation((selector: string) =>
      rows.get(selector.split('"')[1] as UID),
    )
    vi.stubGlobal('document', documentMock)
    vi.stubGlobal('CSS', { escape: (value: string) => value })
    const dispose = setupTreeKeyboard(() => getLogicalTreeOrder())
    try {
      selectKeyboardItem(items.find((item) => item.uid === 'separator')!)
      await nextTick()
      const focusedRow = rows.get('separator' as UID)!
      expect(documentMock.activeElement).toBe(focusedRow)
      focusedRow.focus.mockClear()
      focusedRow.scrollIntoView.mockClear()

      const snapshot = structuredClone(toRaw(SessionTree.reactiveItems.value))
      if ('children' in snapshot[0])
        snapshot[0].children = snapshot[0].children.filter(
          (item) => item.uid !== 'note',
        )
      SessionTree.replaceSessionTree(snapshot)
      await nextTick()
      await nextTick()

      expect(documentMock.activeElement).toBe(focusedRow)
      expect(focusedRow.focus).not.toHaveBeenCalled()
      expect(focusedRow.scrollIntoView).not.toHaveBeenCalled()
    } finally {
      dispose()
      await nextTick()
    }
  })
})
