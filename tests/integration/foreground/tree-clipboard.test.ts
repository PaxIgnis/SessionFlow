import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { SessionTree } from '@/services/foreground-tree'
import { Selection } from '@/services/selection'
import { Settings } from '@/services/settings'
import {
  clearTreeClipboard,
  copyTreeItems,
  cutTreeItems,
  pasteTreeItems,
  planPaste,
  TreeClipboard,
} from '@/services/tree-clipboard'
import { SelectionType, State, TreeItem } from '@/types/session-tree'
import {
  makeForegroundNote,
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../../helpers/foreground-tree-fixtures'

const moveTreeItems = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => undefined),
)
const showNotification = vi.hoisted(() => vi.fn())
const contextMenuTarget = vi.hoisted(() => ({
  current: null as TreeItem | null,
}))

vi.mock('@/services/foreground-messages', () => ({ moveTreeItems }))
vi.mock('@/services/notification-state', () => ({ showNotification }))
vi.mock('@/services/context-menu-actions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/context-menu-actions')>()),
  getContextMenuTarget: () => contextMenuTarget.current,
}))

/** Two windows of saved tabs and a top-level note, from the indexed tree. */
function setUpTree() {
  resetForegroundTree([
    makeForegroundWindow('window-a' as UID, [
      makeForegroundTab('tab-a1' as UID),
      makeForegroundTab('tab-a2' as UID, { isParent: true, collapsed: true }),
      makeForegroundTab('tab-a3' as UID, {
        indentLevel: 2,
        parentUid: 'tab-a2' as UID,
      }),
    ]),
    makeForegroundWindow('window-b' as UID, [
      makeForegroundTab('tab-b1' as UID),
      makeForegroundTab('tab-b2' as UID),
    ]),
    makeForegroundNote('note' as UID, { indentLevel: 0 }),
  ])
  return {
    windowA: SessionTree.windowsByUid.get('window-a' as UID)!,
    windowB: SessionTree.windowsByUid.get('window-b' as UID)!,
    tab: (uid: string) => SessionTree.tabsByUid.get(uid as UID)!,
    note: SessionTree.notesByUid.get('note' as UID)!,
  }
}

describe('tree clipboard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetForegroundTree()
    clearTreeClipboard()
    Selection.selectedItems.value = []
    contextMenuTarget.current = null
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
  })

  it('moves cut tabs below the target and then empties the clipboard', async () => {
    const { tab, windowB } = setUpTree()

    expect(cutTreeItems([tab('tab-a1')])).toBeUndefined()
    expect(await pasteTreeItems(tab('tab-b1'))).toBeUndefined()

    expect(moveTreeItems).toHaveBeenCalledWith(
      ['tab-a1'],
      1,
      undefined,
      windowB.uid,
      false,
      false,
      false,
    )
    expect(TreeClipboard.mode).toBeNull()
    expect(planPaste(tab('tab-b2')).ok).toBe(false)
  })

  it('keeps a copy for further pastes', async () => {
    const { tab, windowB } = setUpTree()

    copyTreeItems([tab('tab-a1')])
    await pasteTreeItems(tab('tab-b1'))
    await pasteTreeItems(tab('tab-b2'))

    expect(moveTreeItems).toHaveBeenCalledTimes(2)
    expect(moveTreeItems).toHaveBeenLastCalledWith(
      ['tab-a1'],
      2,
      undefined,
      windowB.uid,
      true,
      false,
      false,
    )
    expect(TreeClipboard.mode).toBe('copy')
  })

  it('asks pasted copies to match the originals when configured', async () => {
    const { tab } = setUpTree()
    Settings.values.pastedCopyState = 'match-original'

    copyTreeItems([tab('tab-a1')])
    await pasteTreeItems(tab('tab-b1'))
    cutTreeItems([tab('tab-a1')])
    await pasteTreeItems(tab('tab-b1'))

    expect(moveTreeItems.mock.calls[0]?.[6]).toBe(true)
    expect(moveTreeItems.mock.calls[1]?.[6]).toBe(false)
  })

  it('rejects windows and tabs together without touching the clipboard', () => {
    const { tab, windowB } = setUpTree()
    copyTreeItems([tab('tab-a1')])

    expect(cutTreeItems([windowB, tab('tab-a1')])).toBe(
      'Windows and tabs can’t be cut or copied together.',
    )
    expect(TreeClipboard).toMatchObject({ mode: 'copy', uids: ['tab-a1'] })
  })

  it('drops the children of a selected window and keeps tree order', () => {
    const { tab, windowA, windowB } = setUpTree()

    cutTreeItems([windowB, tab('tab-a1'), windowA, tab('tab-b1')])

    expect(TreeClipboard.uids).toEqual([windowA.uid, windowB.uid])
  })

  it.each([
    ['always', 'tab-a1', true],
    ['never', 'tab-a2', false],
    ['collapsed', 'tab-a2', true],
    ['collapsed', 'tab-a1', false],
  ] as const)(
    'includes children with the %s setting for %s: %s',
    (setting, uid, expected) => {
      const { tab } = setUpTree()
      Settings.values.clipboardIncludeChildren = setting

      copyTreeItems([tab(uid)])

      expect(TreeClipboard.includeDescendants).toBe(expected)
    },
  )

  it.each([
    ['bottom', 2],
    ['top', 0],
  ] as const)('puts tabs pasted onto a window at the %s', (setting, index) => {
    const { tab, windowB } = setUpTree()
    Settings.values.pasteTabsIntoWindowPosition = setting

    copyTreeItems([tab('tab-a1')])
    const plan = planPaste(windowB)

    expect(plan).toMatchObject({
      ok: true,
      command: { targetIndex: index, targetWindowUid: windowB.uid },
    })
  })

  it('pastes notes beside a window and at the end of the tree', () => {
    const { note, windowA } = setUpTree()

    copyTreeItems([note])

    expect(planPaste(windowA)).toMatchObject({
      ok: true,
      command: { targetIndex: 1, targetWindowUid: undefined },
    })
    expect(planPaste(null)).toMatchObject({
      ok: true,
      command: { targetIndex: 3, targetWindowUid: undefined },
    })
  })

  it('pastes tabs at the end of the last window from the panel', () => {
    const { tab, windowB } = setUpTree()

    copyTreeItems([tab('tab-a1')])

    expect(planPaste(null)).toMatchObject({
      ok: true,
      command: { targetIndex: 2, targetWindowUid: windowB.uid },
    })
  })

  it('refuses to paste a cut item onto itself', async () => {
    const { tab } = setUpTree()

    cutTreeItems([tab('tab-a1')])

    expect(await pasteTreeItems(tab('tab-a1'))).toBe(
      'The clipboard items can’t be pasted here.',
    )
    expect(moveTreeItems).not.toHaveBeenCalled()
    expect(TreeClipboard.mode).toBe('cut')
  })

  it('refuses to move an open tab into a private window', () => {
    resetForegroundTree([
      makeForegroundWindow('normal' as UID, [
        makeForegroundTab('open' as UID, { state: State.OPEN }),
      ]),
      makeForegroundWindow('private' as UID, [], { incognito: true }),
    ])
    const open = SessionTree.tabsByUid.get('open' as UID)!
    const privateWindow = SessionTree.windowsByUid.get('private' as UID)!

    cutTreeItems([open])
    expect(planPaste(privateWindow).ok).toBe(false)
    copyTreeItems([open])
    expect(planPaste(privateWindow).ok).toBe(true)
  })

  it('skips items that left the tree and has nothing to paste once all are gone', async () => {
    const { tab, windowB } = setUpTree()
    copyTreeItems([tab('tab-a1'), tab('tab-b2')])

    resetForegroundTree([
      makeForegroundWindow('window-b' as UID, [
        makeForegroundTab('tab-b1' as UID),
        makeForegroundTab('tab-b2' as UID),
      ]),
    ])
    await pasteTreeItems(SessionTree.tabsByUid.get('tab-b1' as UID)!)
    expect(moveTreeItems).toHaveBeenCalledWith(
      ['tab-b2'],
      1,
      undefined,
      windowB.uid,
      true,
      false,
      false,
    )

    resetForegroundTree([])
    expect(await pasteTreeItems(null)).toBe('There is nothing to paste.')
  })
})

describe('clipboard context menu items', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearTreeClipboard()
    Selection.selectedItems.value = []
    contextMenuTarget.current = null
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
  })

  it('cuts the selection and pastes below the clicked row', async () => {
    const { tab } = setUpTree()
    const { contextMenuItemsTree } =
      await import('@/services/context-menu-items-tree')
    Selection.selectedItems.value = [
      { item: tab('tab-a1'), type: SelectionType.TAB },
    ]

    const cut = contextMenuItemsTree.cutTreeItem()
    expect(cut).toMatchObject({ label: 'Cut', enabled: true })
    cut.action?.()
    expect(TreeClipboard).toMatchObject({ mode: 'cut', uids: ['tab-a1'] })

    contextMenuTarget.current = tab('tab-b2')
    const paste = contextMenuItemsTree.pasteTreeItem()
    expect(paste).toMatchObject({ label: 'Paste', enabled: true })
    paste.action?.()
    await vi.waitFor(() => expect(moveTreeItems).toHaveBeenCalled())
    expect(moveTreeItems.mock.calls[0]?.[1]).toBe(2)
  })

  it('disables cut and copy for windows mixed with tabs and paste with an empty clipboard', async () => {
    const { tab, windowB } = setUpTree()
    const { contextMenuItemsTree } =
      await import('@/services/context-menu-items-tree')
    Selection.selectedItems.value = [
      { item: windowB, type: SelectionType.WINDOW },
      { item: tab('tab-a1'), type: SelectionType.TAB },
    ]

    expect(contextMenuItemsTree.cutTreeItem().enabled).toBe(false)
    expect(contextMenuItemsTree.copyTreeItem().enabled).toBe(false)
    expect(contextMenuItemsTree.pasteTreeItem().enabled).toBe(false)
  })

  it('offers paste in every menu and only paste in the panel menu', async () => {
    const menus = await import('@/defaults/context-menu')
    const ids = (menu: { id: string }[]) => menu.map((item) => item.id)

    for (const menu of [
      menus.WINDOW_MENU,
      menus.TAB_MENU,
      menus.NOTE_MENU,
      menus.SEPARATOR_MENU,
    ]) {
      expect(ids(menu)).toEqual(
        expect.arrayContaining([
          'cutTreeItem',
          'copyTreeItem',
          'pasteTreeItem',
        ]),
      )
    }
    expect(ids(menus.PANEL_MENU)).toContain('pasteTreeItem')
    expect(ids(menus.PANEL_MENU)).not.toContain('cutTreeItem')
  })
})
