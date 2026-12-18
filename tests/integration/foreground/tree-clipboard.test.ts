import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { SessionTree } from '@/services/foreground-tree'
import { Selection } from '@/services/selection'
import { Settings } from '@/services/settings'
import {
  clearTreeClipboard,
  CLIPBOARD_FLASH_MS,
  ClipboardFlash,
  copyTreeItems,
  cutRowUids,
  cutTreeItems,
  dropOutdatedTreeClipboard,
  pasteTreeItems,
  planPaste,
  TreeClipboard,
} from '@/services/tree-clipboard'
import { recordSystemClipboardAfterTreeCopy } from '@/services/system-clipboard'
import { handleTreeKeydown, selectKeyboardItem } from '@/services/tree-keyboard'
import { SelectionType, State, TreeItem } from '@/types/session-tree'
import {
  makeForegroundNote,
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../../helpers/foreground-tree-fixtures'
import { keydown } from '../../helpers/keyboard-events'

const moveTreeItems = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => undefined),
)
const importExternalUrls = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => undefined),
)
const showNotification = vi.hoisted(() => vi.fn())
const contextMenuTarget = vi.hoisted(() => ({
  current: null as TreeItem | null,
}))

vi.mock('@/services/foreground-messages', () => ({
  moveTreeItems,
  importExternalUrls,
}))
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

beforeEach(() => {
  vi.clearAllMocks()
  resetForegroundTree()
  clearTreeClipboard()
  Selection.clearSelection()
  contextMenuTarget.current = null
  ClipboardFlash.uids = new Set()
  Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
})

describe('tree clipboard', () => {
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

  it('enables paste with an empty clipboard when links may be on the system clipboard', async () => {
    setUpTree()
    const { contextMenuItemsTree } =
      await import('@/services/context-menu-items-tree')
    Settings.values.pasteFromSystemClipboard = true

    expect(contextMenuItemsTree.pasteTreeItem().enabled).toBe(true)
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

describe('clipboard shortcuts', () => {
  it('cuts with Ctrl+X and pastes below the selected row with Ctrl+V', async () => {
    const { tab, windowB } = setUpTree()

    selectKeyboardItem(tab('tab-a1'))
    const cut = keydown('x', { ctrlKey: true })
    await handleTreeKeydown(cut, [])
    expect(cut.preventDefault).toHaveBeenCalled()
    expect(TreeClipboard).toMatchObject({ mode: 'cut', uids: ['tab-a1'] })

    selectKeyboardItem(tab('tab-b1'))
    await handleTreeKeydown(keydown('v', { ctrlKey: true }), [])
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
  })

  it('copies with Ctrl+C and pastes at the end of the tree with nothing selected', async () => {
    const { note } = setUpTree()

    selectKeyboardItem(note)
    await handleTreeKeydown(keydown('c', { ctrlKey: true }), [])
    expect(TreeClipboard).toMatchObject({ mode: 'copy', uids: ['note'] })

    Selection.clearSelection()
    await handleTreeKeydown(keydown('v', { ctrlKey: true }), [])
    expect(moveTreeItems).toHaveBeenCalledOnce()
    expect(moveTreeItems.mock.calls[0]?.[4]).toBe(true)
    expect(TreeClipboard.mode).toBe('copy')
  })

  it('notifies instead of pasting where the clipboard cannot go', async () => {
    const { windowA, windowB } = setUpTree()

    cutTreeItems([windowA])
    selectKeyboardItem(windowA)
    await handleTreeKeydown(keydown('v', { ctrlKey: true }), [])
    expect(moveTreeItems).not.toHaveBeenCalled()
    expect(showNotification).toHaveBeenCalledWith(
      expect.stringContaining('pasted'),
    )

    clearTreeClipboard()
    vi.clearAllMocks()
    selectKeyboardItem(windowB)
    await handleTreeKeydown(keydown('v', { ctrlKey: true }), [])
    expect(showNotification).toHaveBeenCalledWith('There is nothing to paste.')
  })

  it('notifies when a cut mixes windows and tabs', async () => {
    const { windowA, tab } = setUpTree()

    Selection.selectedItems.value = [
      { item: windowA, type: SelectionType.WINDOW },
      { item: tab('tab-b1'), type: SelectionType.TAB },
    ]
    Selection.anchor.value = windowA
    await handleTreeKeydown(keydown('x', { ctrlKey: true }), [])
    expect(TreeClipboard.mode).toBeNull()
    expect(showNotification).toHaveBeenCalledWith(
      'Windows and tabs can’t be cut or copied together.',
    )
  })

  it('clears a cut with Escape and leaves a copy alone', async () => {
    const { tab } = setUpTree()

    cutTreeItems([tab('tab-a1')])
    const escape = keydown('Escape')
    await handleTreeKeydown(escape, [])
    expect(escape.preventDefault).toHaveBeenCalled()
    expect(TreeClipboard.mode).toBeNull()

    copyTreeItems([tab('tab-a1')])
    const second = keydown('Escape')
    await handleTreeKeydown(second, [])
    expect(second.preventDefault).not.toHaveBeenCalled()
    expect(TreeClipboard.mode).toBe('copy')
  })

  it('leaves Ctrl+C to the browser while page text is selected', async () => {
    const { tab } = setUpTree()
    vi.stubGlobal('getSelection', () => ({
      isCollapsed: false,
      toString: () => 'some text',
    }))
    try {
      selectKeyboardItem(tab('tab-a1'))
      const copy = keydown('c', { ctrlKey: true })
      await handleTreeKeydown(copy, [])
      expect(copy.preventDefault).not.toHaveBeenCalled()
      expect(TreeClipboard.mode).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('uses remapped keys and ignores the old ones', async () => {
    const { tab } = setUpTree()
    Settings.values.shortcutCopy = 'Ctrl+Shift+C'

    selectKeyboardItem(tab('tab-a1'))
    await handleTreeKeydown(keydown('c', { ctrlKey: true }), [])
    expect(TreeClipboard.mode).toBeNull()
    await handleTreeKeydown(keydown('C', { ctrlKey: true, shiftKey: true }), [])
    expect(TreeClipboard.mode).toBe('copy')
  })
})

describe('clipboard highlight', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it('highlights the copied rows and the children a paste would take, then stops', () => {
    const { tab } = setUpTree()

    copyTreeItems([tab('tab-a2')])
    expect([...ClipboardFlash.uids]).toEqual(['tab-a2', 'tab-a3'])

    vi.advanceTimersByTime(CLIPBOARD_FLASH_MS)
    expect(ClipboardFlash.uids.size).toBe(0)
  })

  it('leaves out children the paste would leave behind', () => {
    const { tab } = setUpTree()
    Settings.values.clipboardIncludeChildren = 'never'

    copyTreeItems([tab('tab-a2')])
    expect([...ClipboardFlash.uids]).toEqual(['tab-a2'])
  })

  it('highlights every row of a copied window, whatever the children setting', () => {
    const { windowB } = setUpTree()
    Settings.values.clipboardIncludeChildren = 'never'

    copyTreeItems([windowB])
    expect(new Set(ClipboardFlash.uids)).toEqual(
      new Set(['window-b', 'tab-b1', 'tab-b2']),
    )
  })

  it('restarts on a second copy and keeps it for the full time', () => {
    const { tab } = setUpTree()

    copyTreeItems([tab('tab-a1')])
    const first = ClipboardFlash.generation
    vi.advanceTimersByTime(CLIPBOARD_FLASH_MS - 100)
    copyTreeItems([tab('tab-a1')])
    expect(ClipboardFlash.generation).toBe(first + 1)
    vi.advanceTimersByTime(CLIPBOARD_FLASH_MS - 100)
    expect(ClipboardFlash.uids.has('tab-a1' as UID)).toBe(true)
  })

  it('highlights cut rows too', () => {
    const { tab } = setUpTree()

    cutTreeItems([tab('tab-a2')])
    expect([...ClipboardFlash.uids]).toEqual(['tab-a2', 'tab-a3'])
  })

  it('does not highlight a refused cut or copy', () => {
    const { windowA, tab } = setUpTree()

    cutTreeItems([windowA, tab('tab-b1')])
    copyTreeItems([windowA, tab('tab-b1')])
    expect(ClipboardFlash.uids.size).toBe(0)
  })
})

describe('dimmed cut rows', () => {
  it('dims the rows a paste would move until the cut is pasted', async () => {
    const { tab } = setUpTree()

    cutTreeItems([tab('tab-a2')])
    expect([...cutRowUids.value]).toEqual(['tab-a2', 'tab-a3'])

    await pasteTreeItems(tab('tab-b1'))
    expect(cutRowUids.value.size).toBe(0)
  })

  it('undims when the cut is cleared or replaced by a copy', () => {
    const { tab } = setUpTree()

    cutTreeItems([tab('tab-a1')])
    clearTreeClipboard()
    expect(cutRowUids.value.size).toBe(0)

    cutTreeItems([tab('tab-a1')])
    copyTreeItems([tab('tab-a1')])
    expect(cutRowUids.value.size).toBe(0)
  })

  it('stops dimming a cut row that leaves the tree', () => {
    const { tab } = setUpTree()

    cutTreeItems([tab('tab-a1'), tab('tab-b1')])
    expect(cutRowUids.value.has('tab-a1' as UID)).toBe(true)

    resetForegroundTree([
      makeForegroundWindow('window-b' as UID, [
        makeForegroundTab('tab-b1' as UID),
      ]),
    ])
    expect([...cutRowUids.value]).toEqual(['tab-b1'])
  })
})

describe('mirroring to the system clipboard', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('writes cut or copied tabs in the chosen format when turned on', async () => {
    const { tab } = setUpTree()
    const writeText = vi.fn(async (_text: string) => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    Settings.values.copyToSystemClipboard = true
    Settings.values.clipboardIncludeChildren = 'always'

    copyTreeItems([tab('tab-a2')])
    expect(writeText).toHaveBeenCalledWith(
      'https://example.test/tab-a2\nhttps://example.test/tab-a3',
    )

    Settings.values.systemClipboardFormat = 'markdown'
    cutTreeItems([tab('tab-a2')])
    expect(writeText).toHaveBeenLastCalledWith(
      '- [tab-a2](https://example.test/tab-a2)\n' +
        '  - [tab-a3](https://example.test/tab-a3)',
    )
  })

  it('leaves the system clipboard alone when turned off', () => {
    const { tab } = setUpTree()
    const writeText = vi.fn()
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    copyTreeItems([tab('tab-a1')])
    expect(writeText).not.toHaveBeenCalled()
  })

  it('keeps the tree clipboard and says so when the write fails', async () => {
    const { tab } = setUpTree()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: vi.fn(async () => Promise.reject(new Error('no'))),
      },
    })
    Settings.values.copyToSystemClipboard = true

    expect(copyTreeItems([tab('tab-a1')])).toBeUndefined()
    expect(TreeClipboard.mode).toBe('copy')
    await vi.waitFor(() => {
      expect(showNotification).toHaveBeenCalledWith(
        'Couldn’t copy to the system clipboard.',
      )
    })
    consoleError.mockRestore()
  })
})

describe('pasting from the system clipboard', () => {
  /** A system clipboard whose text the test can change, like another app. */
  function systemClipboard(initial: string) {
    const clipboard = {
      text: initial,
      readText: vi.fn(async () => clipboard.text),
      writeText: vi.fn(async (text: string) => {
        clipboard.text = text
      }),
    }
    vi.stubGlobal('navigator', { clipboard })
    return clipboard
  }

  async function flushPromises() {
    for (let i = 0; i < 5; i++) await Promise.resolve()
  }

  beforeEach(async () => {
    // Forget the record of earlier tests: an unreadable clipboard records
    // nothing.
    vi.stubGlobal('navigator', {
      clipboard: { readText: async () => undefined },
    })
    recordSystemClipboardAfterTreeCopy(Promise.resolve())
    await flushPromises()
    Settings.values.pasteFromSystemClipboard = true
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('pastes links copied elsewhere after a tree copy, and drops the tree clipboard', async () => {
    const { tab, windowB } = setUpTree()
    const clipboard = systemClipboard('old text')

    copyTreeItems([tab('tab-a1')])
    await flushPromises()
    clipboard.text = 'Page\nhttps://elsewhere.test/'
    expect(await pasteTreeItems(tab('tab-b1'))).toBeUndefined()

    expect(moveTreeItems).not.toHaveBeenCalled()
    expect(importExternalUrls).toHaveBeenCalledWith(
      [{ url: 'https://elsewhere.test/', title: 'Page' }],
      1,
      undefined,
      windowB.uid,
    )
    expect(TreeClipboard.mode).toBeNull()
  })

  it('pastes the tree clipboard while the system clipboard is unchanged', async () => {
    const { tab } = setUpTree()
    systemClipboard('https://unchanged.test/')

    copyTreeItems([tab('tab-a1')])
    await flushPromises()
    await pasteTreeItems(tab('tab-b1'))

    expect(importExternalUrls).not.toHaveBeenCalled()
    expect(moveTreeItems).toHaveBeenCalledOnce()
  })

  it('compares with what a cut or copy wrote to the system clipboard', async () => {
    const { tab } = setUpTree()
    const clipboard = systemClipboard('old text')
    Settings.values.copyToSystemClipboard = true

    copyTreeItems([tab('tab-a1')])
    // Paste right away, before the write and the record have settled.
    await pasteTreeItems(tab('tab-b1'))

    expect(clipboard.writeText).toHaveBeenCalled()
    expect(importExternalUrls).not.toHaveBeenCalled()
    expect(moveTreeItems).toHaveBeenCalledOnce()
  })

  it('does not paste a cut again as links once it has been moved', async () => {
    const { tab } = setUpTree()
    systemClipboard('https://unchanged.test/')

    cutTreeItems([tab('tab-a1')])
    await flushPromises()
    await pasteTreeItems(tab('tab-b1'))
    expect(await pasteTreeItems(tab('tab-b2'))).toBe(
      'There is nothing to paste.',
    )
    expect(importExternalUrls).not.toHaveBeenCalled()
  })

  it('pastes links at the bottom of a window, or the tree end, with nothing cut or copied', async () => {
    const { windowA, windowB } = setUpTree()
    systemClipboard('https://a.test/')

    await pasteTreeItems(windowA)
    expect(importExternalUrls).toHaveBeenLastCalledWith(
      [{ url: 'https://a.test/' }],
      windowA.children.length,
      undefined,
      windowA.uid,
    )

    await pasteTreeItems(null)
    expect(importExternalUrls).toHaveBeenLastCalledWith(
      [{ url: 'https://a.test/' }],
      windowB.children.length,
      undefined,
      windowB.uid,
    )
  })

  it('says so when the newer text has no links', async () => {
    const { tab } = setUpTree()
    systemClipboard('just words')

    expect(await pasteTreeItems(tab('tab-b1'))).toBe(
      'The clipboard has no links to paste.',
    )
    expect(importExternalUrls).not.toHaveBeenCalled()
  })

  it('keeps the tree clipboard when the system clipboard cannot be read', async () => {
    const { tab } = setUpTree()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('navigator', {
      clipboard: { readText: vi.fn(async () => Promise.reject(new Error())) },
    })

    copyTreeItems([tab('tab-a1')])
    await pasteTreeItems(tab('tab-b1'))

    expect(moveTreeItems).toHaveBeenCalledOnce()
    consoleError.mockRestore()
  })

  it('never reads the system clipboard while turned off', async () => {
    const { tab } = setUpTree()
    const clipboard = systemClipboard('https://a.test/')
    Settings.values.pasteFromSystemClipboard = false

    copyTreeItems([tab('tab-a1')])
    await pasteTreeItems(tab('tab-b1'))

    expect(clipboard.readText).not.toHaveBeenCalled()
    expect(moveTreeItems).toHaveBeenCalledOnce()
  })

  it('drops a pending cut when the page regains focus after a copy elsewhere', async () => {
    const { tab } = setUpTree()
    const clipboard = systemClipboard('old text')

    cutTreeItems([tab('tab-a1')])
    await flushPromises()
    await dropOutdatedTreeClipboard()
    expect(TreeClipboard.mode).toBe('cut')

    clipboard.text = 'https://elsewhere.test/'
    await dropOutdatedTreeClipboard()
    expect(TreeClipboard.mode).toBeNull()
  })

  it('keeps a cut made while the focus check was reading', async () => {
    const { tab } = setUpTree()
    const clipboard = systemClipboard('old text')
    cutTreeItems([tab('tab-a1')])
    await flushPromises()
    clipboard.text = 'https://elsewhere.test/'

    const check = dropOutdatedTreeClipboard()
    cutTreeItems([tab('tab-b1')])
    await check

    expect(TreeClipboard).toMatchObject({ mode: 'cut', uids: ['tab-b1'] })
  })
})
