import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { Settings } from '@/services/settings'
import { State, Tab, TreeItemType, WindowChild } from '@/types/session-tree'
import { loadBackgroundHandlers } from '../../helpers/background-handler-harness'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

describe('background browser-event move ordering', () => {
  beforeEach(() => {
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.doUnmock('@/services/background-actions')
    vi.doUnmock('@/services/background-on-created-queue')
    vi.doUnmock('@/services/background-session-restore')
    vi.doUnmock('@/services/background-tree')
    vi.doUnmock('@/services/runtime-port-service')
    vi.doUnmock('@/services/selection')
  })

  it('reconciles every tab of overlapping moves to Firefox order (EV-15)', async () => {
    const harness = await loadBackgroundHandlers()
    const { fakeBrowser, initializeListeners, mocks } = harness
    const window = treeWindow([treeTab(10), treeTab(11), treeTab(12)])
    mocks.Items.push(window)
    const firstQuery = deferred<browser.tabs.Tab[]>()
    const secondQuery = deferred<browser.tabs.Tab[]>()
    const thirdQuery = deferred<browser.tabs.Tab[]>()
    fakeBrowser.tabs.query
      .mockReturnValueOnce(firstQuery.promise)
      .mockReturnValueOnce(secondQuery.promise)
      .mockReturnValueOnce(thirdQuery.promise)
    initializeListeners()
    const moveListener = fakeBrowser.tabs.onMoved.listeners[0]

    const firstMove = Promise.resolve(
      moveListener(10, { windowId: 20, fromIndex: 0, toIndex: 0 }),
    )
    const secondMove = Promise.resolve(
      moveListener(11, { windowId: 20, fromIndex: 1, toIndex: 0 }),
    )
    const latestMove = Promise.resolve(
      moveListener(12, { windowId: 20, fromIndex: 2, toIndex: 1 }),
    )
    await vi.waitFor(() => {
      expect(fakeBrowser.tabs.query).toHaveBeenCalledTimes(3)
    })

    thirdQuery.resolve([
      browserTab(11, 0),
      browserTab(12, 1),
      browserTab(10, 2),
    ])
    await latestMove
    secondQuery.resolve([
      browserTab(11, 0),
      browserTab(10, 1),
      browserTab(12, 2),
    ])
    await secondMove
    firstQuery.resolve([
      browserTab(10, 0),
      browserTab(11, 1),
      browserTab(12, 2),
    ])
    await firstMove

    expect(childIds(window)).toEqual([11, 12, 10])
    expect(mocks.recomputeSessionTree).toHaveBeenCalledOnce()
    expect(mocks.emitTreeDelta).toHaveBeenCalledOnce()
    expect(mocks.emitTreeDelta).toHaveBeenCalledWith({
      op: 'windowUpdated',
      window: expect.objectContaining({ uid: 'window-20' }),
    })
  })

  it('keeps saved tabs, notes, separators and pinned tabs in place when several tabs move', async () => {
    const harness = await loadBackgroundHandlers()
    const { fakeBrowser, initializeListeners, mocks } = harness
    const window = treeWindow([
      treeTab(1, { pinned: true }),
      treeTab(2, { pinned: true }),
      treeTab(10),
      treeNote('note'),
      treeTab(90, { state: State.SAVED }),
      treeSeparator('separator'),
      treeTab(11),
      treeTab(12),
      treeTab(13),
    ])
    mocks.Items.push(window)
    harness.setBrowserTabs(20, [
      browserTab(2, 0, { pinned: true }),
      browserTab(1, 1, { pinned: true }),
      browserTab(10, 2),
      browserTab(12, 3),
      browserTab(13, 4),
      browserTab(11, 5),
    ])
    initializeListeners()

    await Promise.all([
      fakeBrowser.tabs.onMoved.emitAsync(2, {
        windowId: 20,
        fromIndex: 1,
        toIndex: 0,
      }),
      fakeBrowser.tabs.onMoved.emitAsync(12, {
        windowId: 20,
        fromIndex: 4,
        toIndex: 3,
      }),
      fakeBrowser.tabs.onMoved.emitAsync(13, {
        windowId: 20,
        fromIndex: 5,
        toIndex: 4,
      }),
    ])

    expect(window.children.map((child) => child.uid)).toEqual([
      'tab-2',
      'tab-1',
      'tab-10',
      'note',
      'tab-90',
      'separator',
      'tab-12',
      'tab-13',
      'tab-11',
    ])
    expect(mocks.addTab).not.toHaveBeenCalled()
    expect(mocks.removeTab).not.toHaveBeenCalled()
    expect(mocks.updateNote).not.toHaveBeenCalled()
    expect(mocks.updateSeparator).not.toHaveBeenCalled()
    expect(mocks.recomputeSessionTree).toHaveBeenCalledOnce()
    expect(mocks.emitTreeDelta).toHaveBeenCalledOnce()
  })

  it('keeps parents valid when several child tabs move out of their parent', async () => {
    const harness = await loadBackgroundHandlers()
    const { fakeBrowser, initializeListeners, mocks } = harness
    const window = treeWindow([
      treeTab(10, { isParent: true }),
      treeTab(11, { parentUid: 'tab-10' as UID, indentLevel: 2 }),
      treeTab(12, { parentUid: 'tab-10' as UID, indentLevel: 2 }),
      treeTab(13),
    ])
    mocks.Items.push(window)
    harness.setBrowserTabs(20, [
      browserTab(10, 0),
      browserTab(13, 1),
      browserTab(11, 2),
      browserTab(12, 3),
    ])
    initializeListeners()

    await Promise.all([
      fakeBrowser.tabs.onMoved.emitAsync(11, {
        windowId: 20,
        fromIndex: 1,
        toIndex: 3,
      }),
      fakeBrowser.tabs.onMoved.emitAsync(12, {
        windowId: 20,
        fromIndex: 1,
        toIndex: 3,
      }),
    ])

    expect(childIds(window)).toEqual([10, 13, 11, 12])
    const [parent, , firstMoved, secondMoved] = window.children as Tab[]
    expect(firstMoved.parentUid).toBeUndefined()
    expect(secondMoved.parentUid).toBeUndefined()
    expect(parent.isParent).toBe(false)
    expect(mocks.emitTreeDelta).toHaveBeenCalledOnce()
  })

  it('moves a parent tab into another subtree without creating a parent cycle', async () => {
    const harness = await loadBackgroundHandlers()
    const { fakeBrowser, initializeListeners, mocks } = harness
    const window = treeWindow([
      treeTab(10, { isParent: true }),
      treeTab(11, { parentUid: 'tab-10' as UID, indentLevel: 2 }),
      treeTab(12, { isParent: true }),
      treeTab(13, { parentUid: 'tab-12' as UID, indentLevel: 2 }),
    ])
    mocks.Items.push(window)
    harness.setBrowserTabs(20, [
      browserTab(11, 0),
      browserTab(12, 1),
      browserTab(10, 2),
      browserTab(13, 3),
    ])
    initializeListeners()

    await fakeBrowser.tabs.onMoved.emitAsync(10, {
      windowId: 20,
      fromIndex: 0,
      toIndex: 2,
    })

    expect(childIds(window)).toEqual([11, 12, 10, 13])
    const [promotedChild, newParent, moved, sibling] = window.children as Tab[]
    expect(promotedChild.parentUid).toBeUndefined()
    expect(moved.parentUid).toBe('tab-12')
    expect(sibling.parentUid).toBe('tab-12')
    expect(newParent.isParent).toBe(true)
    expect(moved.isParent).toBe(false)
  })

  it('moves a tab across a collapsed hierarchy without rewriting notes or separators (EV-13)', async () => {
    const { fakeBrowser, initializeListeners, mocks } =
      await loadBackgroundHandlers()
    mocks.Items.push(
      treeWindow([
        treeTab(10, { collapsed: true, isParent: true }),
        {
          type: TreeItemType.NOTE,
          uid: 'note-child' as UID,
          windowUid: 'window-20' as UID,
          selected: false,
          indentLevel: 2,
          parentUid: 'tab-10' as UID,
          text: 'Child note',
        },
        {
          type: TreeItemType.SEPARATOR,
          uid: 'separator-child' as UID,
          windowUid: 'window-20' as UID,
          selected: false,
          indentLevel: 2,
          parentUid: 'tab-10' as UID,
        },
        treeTab(11),
      ]),
    )
    fakeBrowser.tabs.query.mockResolvedValueOnce([
      browserTab(11, 0),
      browserTab(10, 1),
    ])
    initializeListeners()

    await fakeBrowser.tabs.onMoved.emitAsync(11, {
      windowId: 20,
      fromIndex: 1,
      toIndex: 0,
    })

    expect(mocks.Items[0]).toMatchObject({
      children: [
        { uid: 'tab-11', parentUid: undefined },
        { uid: 'tab-10' },
        { uid: 'note-child', parentUid: 'tab-10' },
        { uid: 'separator-child', parentUid: 'tab-10' },
      ],
    })
    expect(mocks.updateNote).not.toHaveBeenCalled()
    expect(mocks.updateSeparator).not.toHaveBeenCalled()
    expect(mocks.recomputeSessionTree).toHaveBeenCalledOnce()
  })

  it('does not emit tree mutations for a no-op browser move (EV-14)', async () => {
    const { fakeBrowser, initializeListeners, mocks } =
      await loadBackgroundHandlers()
    mocks.Items.push(treeWindow([treeTab(10), treeTab(11)]))
    fakeBrowser.tabs.query.mockResolvedValueOnce([
      browserTab(10, 0),
      browserTab(11, 1),
    ])
    initializeListeners()

    await fakeBrowser.tabs.onMoved.emitAsync(10, {
      windowId: 20,
      fromIndex: 0,
      toIndex: 0,
    })

    expect(mocks.removeTab).not.toHaveBeenCalled()
    expect(mocks.addTab).not.toHaveBeenCalled()
    expect(mocks.updateTab).not.toHaveBeenCalled()
    expect(mocks.updateNote).not.toHaveBeenCalled()
    expect(mocks.updateSeparator).not.toHaveBeenCalled()
    expect(mocks.recomputeSessionTree).not.toHaveBeenCalled()
  })

  it('leaves the tree unchanged when tab-order lookup rejects', async () => {
    const { fakeBrowser, initializeListeners, mocks } =
      await loadBackgroundHandlers()
    mocks.Items.push(treeWindow([treeTab(10), treeTab(11)]))
    fakeBrowser.tabs.query.mockRejectedValueOnce(new Error('query failed'))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    initializeListeners()

    await expect(
      fakeBrowser.tabs.onMoved.emitAsync(11, {
        windowId: 20,
        fromIndex: 1,
        toIndex: 0,
      }),
    ).resolves.toBeUndefined()

    expect(mocks.removeTab).not.toHaveBeenCalled()
    expect(mocks.addTab).not.toHaveBeenCalled()
    expect(mocks.recomputeSessionTree).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledWith(
      'Failed to reconcile moved tab:',
      expect.any(Error),
    )
  })

  it.each(['group-first', 'tab-first'] as const)(
    'converges when native-group and individual move events arrive %s (EV-16)',
    async (eventOrder) => {
      const { fakeBrowser, initializeListeners, mocks } =
        await loadBackgroundHandlers()
      mocks.Items.push(treeWindow([treeTab(10), treeTab(11)]))
      fakeBrowser.tabs.query.mockResolvedValueOnce([
        browserTab(11, 0),
        browserTab(10, 1),
      ])
      initializeListeners()
      const group = {
        id: 7,
        windowId: 20,
        title: 'Research',
        color: 'blue',
        collapsed: false,
      } satisfies browser.tabGroups.TabGroup
      const emitGroupMove = () => fakeBrowser.tabGroups.onMoved.emit(group)
      const emitTabMove = () =>
        fakeBrowser.tabs.onMoved.emitAsync(11, {
          windowId: 20,
          fromIndex: 1,
          toIndex: 0,
        })

      if (eventOrder === 'group-first') {
        emitGroupMove()
        await emitTabMove()
      } else {
        await emitTabMove()
        emitGroupMove()
      }

      expect(mocks.tabGroupMoved).toHaveBeenCalledOnce()
      expect(mocks.tabGroupMoved).toHaveBeenCalledWith(group)
      expect(childIds(mocks.Items[0] as { children: WindowChild[] })).toEqual([
        11, 10,
      ])
      expect(mocks.recomputeSessionTree).toHaveBeenCalledOnce()
      expect(mocks.emitTreeDelta).toHaveBeenCalledOnce()
    },
  )
})

function treeTab(id: number, overrides: Partial<Tab> = {}): Tab {
  return {
    type: TreeItemType.TAB,
    uid: `tab-${id}` as UID,
    id,
    windowUid: 'window-20' as UID,
    selected: false,
    state: State.OPEN,
    indentLevel: 1,
    active: id === 10,
    pinned: false,
    title: `Tab ${id}`,
    url: `https://example.test/${id}`,
    ...overrides,
  }
}

function treeWindow(children: WindowChild[]) {
  return {
    type: TreeItemType.WINDOW,
    uid: 'window-20' as UID,
    id: 20,
    incognito: false,
    selected: false,
    state: State.OPEN,
    indentLevel: 0,
    children,
  }
}

function treeNote(uid: string): WindowChild {
  return {
    type: TreeItemType.NOTE,
    uid: uid as UID,
    windowUid: 'window-20' as UID,
    selected: false,
    indentLevel: 1,
    text: 'Note',
  }
}

function treeSeparator(uid: string): WindowChild {
  return {
    type: TreeItemType.SEPARATOR,
    uid: uid as UID,
    windowUid: 'window-20' as UID,
    selected: false,
    indentLevel: 1,
  }
}

function childIds(window: { children: WindowChild[] }): number[] {
  return window.children.flatMap((child) =>
    child.type === TreeItemType.TAB ? [child.id] : [],
  )
}

function browserTab(
  id: number,
  index: number,
  overrides: Partial<browser.tabs.Tab> = {},
): browser.tabs.Tab {
  return {
    id,
    windowId: 20,
    index,
    active: id === 10,
    discarded: false,
    pinned: false,
    title: `Tab ${id}`,
    url: `https://example.test/${id}`,
    ...overrides,
  } as browser.tabs.Tab
}
