import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import {
  State,
  Tab,
  TreeItemType,
  Window,
  WindowChild,
} from '@/types/session-tree'
import { loadBackgroundHandlers } from '../helpers/background-handler-harness'

interface BrowserEventCommand {
  kind: 'create' | 'move' | 'remove' | 'attach'
  tabSeed: number
  windowSeed: number
  indexSeed: number
}

const commandsArbitrary = fc.array(
  fc.record({
    kind: fc.constantFrom('create', 'move', 'remove', 'attach'),
    tabSeed: fc.nat(),
    windowSeed: fc.nat(),
    indexSeed: fc.nat(),
  }),
  { minLength: 1, maxLength: 20 },
)

interface GeneratedWindowItem {
  kind: 'live' | 'saved' | 'note'
  depthStep: number
}

interface GeneratedMove {
  tabSeed: number
  indexSeed: number
  awaitAfter: boolean
}

const overlappingMovesArbitrary = fc.record({
  items: fc.array(
    fc.record({
      kind: fc.constantFrom<GeneratedWindowItem['kind']>(
        'live',
        'live',
        'live',
        'saved',
        'note',
      ),
      depthStep: fc.integer({ min: -2, max: 1 }),
    }),
    { minLength: 1, maxLength: 10 },
  ),
  pinnedCount: fc.nat({ max: 3 }),
  moves: fc.array(
    fc.record({
      tabSeed: fc.nat(),
      indexSeed: fc.nat(),
      awaitAfter: fc.boolean(),
    }),
    { minLength: 1, maxLength: 6 },
  ),
})

describe('Firefox browser-event sequence properties', () => {
  it('keeps one tree tab per live Firefox tab through create/move/remove/attach sequences', async () => {
    const harness = await loadBackgroundHandlers()
    harness.initializeListeners()
    const windows = [treeWindow(20), treeWindow(30)]
    const browserTabs = new Map<number, browser.tabs.Tab>()
    let nextTabId = 100

    harness.applyTabMutationsToItems()

    await fc.assert(
      fc.asyncProperty(commandsArbitrary, async (commands) => {
        harness.mocks.Items.splice(0, harness.mocks.Items.length, ...windows)
        harness.mocks.windowsByUid.clear()
        harness.mocks.tabsByUid.clear()
        windows.forEach((window) => {
          window.children.splice(0)
          harness.mocks.windowsByUid.set(window.uid, window)
        })
        browserTabs.clear()
        nextTabId = 100
        syncBrowserTabs(harness, windows, browserTabs)

        for (const command of commands) {
          if (command.kind === 'create' || browserTabs.size === 0) {
            const window = windows[command.windowSeed % windows.length]
            const tab = browserTab(nextTabId++, window.id, 0)
            browserTabs.set(tab.id!, tab)
            syncBrowserTabs(harness, windows, browserTabs)
            await harness.fakeBrowser.tabs.onCreated.emitAsync(tab)
          } else {
            const tab = select([...browserTabs.values()], command.tabSeed)!
            if (tab.id === undefined || tab.windowId === undefined) {
              throw new Error('Generated browser tab requires id and windowId')
            }
            const tabId = tab.id
            const currentWindowId = tab.windowId
            if (command.kind === 'remove') {
              browserTabs.delete(tabId)
              await harness.fakeBrowser.tabs.onRemoved.emitAsync(tabId, {
                windowId: currentWindowId,
                isWindowClosing: false,
              })
              syncBrowserTabs(harness, windows, browserTabs)
            } else if (command.kind === 'attach') {
              const oldWindowId = currentWindowId
              const destination = windows.find(
                (window) => window.id !== oldWindowId,
              )!
              const oldPosition = tab.index
              harness.fakeBrowser.tabs.onDetached.emit(tabId, {
                oldWindowId,
                oldPosition,
              })
              tab.windowId = destination.id
              tab.index = command.indexSeed
              syncBrowserTabs(harness, windows, browserTabs)
              await harness.fakeBrowser.tabs.onAttached.emitAsync(tabId, {
                newWindowId: destination.id,
                newPosition: tab.index,
              })
            } else {
              const sameWindowTabs = [...browserTabs.values()].filter(
                (candidate) => candidate.windowId === tab.windowId,
              )
              const fromIndex = tab.index
              tab.index = command.indexSeed % sameWindowTabs.length
              syncBrowserTabs(harness, windows, browserTabs)
              await harness.fakeBrowser.tabs.onMoved.emitAsync(tabId, {
                windowId: currentWindowId,
                fromIndex,
                toIndex: tab.index,
              })
            }
          }

          expectTreeMatchesBrowser(windows, browserTabs)
        }
      }),
      { numRuns: 30 },
    )
  })

  it('matches Firefox order when several tab moves overlap', async () => {
    const harness = await loadBackgroundHandlers()
    harness.initializeListeners()

    await fc.assert(
      fc.asyncProperty(
        overlappingMovesArbitrary,
        async ({ items, pinnedCount, moves }) => {
          const window = generatedWindow(items, pinnedCount)
          const liveTabs = window.children.filter(isLiveTab)
          fc.pre(liveTabs.length > 0)
          const pinnedTotal = liveTabs.filter((tab) => tab.pinned).length
          harness.mocks.Items.splice(0, harness.mocks.Items.length, window)
          harness.mocks.windowsByUid.clear()
          harness.mocks.windowsByUid.set(window.uid, window)
          harness.mocks.tabsByUid.clear()
          liveTabs.forEach((tab) => harness.mocks.tabsByUid.set(tab.uid, tab))
          const otherItemUids = window.children
            .filter((item) => !isLiveTab(item))
            .map((item) => item.uid)

          const browserOrder = liveTabs.map((tab) => tab.id)
          let chunk: Array<{ tabId: number; from: number; to: number }> = []
          for (const [moveIndex, move] of moves.entries()) {
            const from = move.tabSeed % browserOrder.length
            const pinned = from < pinnedTotal
            const start = pinned ? 0 : pinnedTotal
            const size = pinned ? pinnedTotal : browserOrder.length - start
            const to = start + (move.indexSeed % size)
            const [tabId] = browserOrder.splice(from, 1)
            browserOrder.splice(to, 0, tabId)
            chunk.push({ tabId, from, to })
            if (!move.awaitAfter && moveIndex < moves.length - 1) continue

            // Firefox has finished the whole action before any handler reads
            // the window, so every overlapping query sees the final order.
            harness.setBrowserTabs(
              window.id,
              browserOrder.map((id, index) =>
                browserTab(id, window.id, index, index < pinnedTotal),
              ),
            )
            harness.mocks.emitTreeDelta.mockClear()
            await Promise.all(
              chunk.map(({ tabId, from, to }) =>
                harness.fakeBrowser.tabs.onMoved.emitAsync(tabId, {
                  windowId: window.id,
                  fromIndex: from,
                  toIndex: to,
                }),
              ),
            )
            chunk = []

            expect(
              window.children.filter(isLiveTab).map((tab) => tab.id),
            ).toEqual(browserOrder)
            expect(harness.mocks.emitTreeDelta.mock.calls.length).toBeLessThan(
              2,
            )
            expectValidHierarchy(window.children)
            expect(
              window.children
                .filter((item) => !isLiveTab(item))
                .map((item) => item.uid),
            ).toEqual(otherItemUids)
            const isPinned = (item: WindowChild) =>
              item.type === TreeItemType.TAB && item.pinned
            const lastPinned = window.children.findLastIndex(isPinned)
            expect(
              window.children.slice(0, lastPinned + 1).every(isPinned),
            ).toBe(true)
          }
        },
      ),
      { numRuns: 100 },
    )
  })
})

function syncBrowserTabs(
  harness: Awaited<ReturnType<typeof loadBackgroundHandlers>>,
  windows: Window[],
  tabs: Map<number, browser.tabs.Tab>,
): void {
  for (const window of windows) {
    const ordered = [...tabs.values()]
      .filter((tab) => tab.windowId === window.id)
      .sort((left, right) => left.index - right.index)
    ordered.forEach((tab, index) => {
      tab.index = index
    })
    harness.setBrowserTabs(window.id, ordered)
    harness.setBrowserWindow({
      id: window.id,
      type: 'normal',
      incognito: false,
      tabs: ordered,
    } as browser.windows.Window)
  }
}

function expectTreeMatchesBrowser(
  windows: Window[],
  tabs: Map<number, browser.tabs.Tab>,
): void {
  const treeTabs = windows.flatMap((window) =>
    window.children.filter(
      (item): item is Tab => item.type === TreeItemType.TAB,
    ),
  )
  expect(treeTabs).toHaveLength(tabs.size)
  expect(new Set(treeTabs.map((tab) => tab.id))).toEqual(new Set(tabs.keys()))

  for (const window of windows) {
    const browserOrder = [...tabs.values()]
      .filter((tab) => tab.windowId === window.id)
      .sort((left, right) => left.index - right.index)
      .map((tab) => tab.id)
    expect(window.children.map((item) => (item as Tab).id)).toEqual(
      browserOrder,
    )
  }
}

function treeWindow(id: number): Window {
  return {
    type: TreeItemType.WINDOW,
    uid: `window-${id}` as UID,
    id,
    incognito: false,
    selected: false,
    state: State.OPEN,
    children: [],
    indentLevel: 0,
  }
}

function browserTab(
  id: number,
  windowId: number,
  index: number,
  pinned: boolean = false,
) {
  return {
    id,
    windowId,
    index,
    active: false,
    discarded: false,
    pinned,
    title: `Tab ${id}`,
    url: `https://example.test/${id}`,
  } as browser.tabs.Tab
}

function generatedWindow(
  items: GeneratedWindowItem[],
  pinnedCount: number,
): Window {
  const window = treeWindow(20)
  let nextId = 100
  const pinnedTabs = Array.from({ length: pinnedCount }, () =>
    generatedTab(nextId++, State.OPEN, true),
  )
  const generated: WindowChild[] = []
  const depths: number[] = []
  for (const [index, item] of items.entries()) {
    const previousDepth = depths[index - 1] ?? -1
    const depth = Math.max(
      0,
      Math.min(previousDepth + 1, previousDepth + item.depthStep),
    )
    const child: WindowChild =
      item.kind === 'note'
        ? {
            type: TreeItemType.NOTE,
            uid: `note-${nextId++}` as UID,
            windowUid: window.uid,
            selected: false,
            indentLevel: 1,
            text: 'Note',
          }
        : generatedTab(
            nextId++,
            item.kind === 'live' ? State.OPEN : State.SAVED,
            false,
          )
    if (depth > 0) {
      const parentIndex = depths.lastIndexOf(depth - 1)
      const parent = generated[parentIndex] as Tab
      child.parentUid = parent.uid
      child.indentLevel = depth + 1
      parent.isParent = true
    }
    depths.push(depth)
    generated.push(child)
  }
  window.children.push(...pinnedTabs, ...generated)
  return window
}

function generatedTab(id: number, state: State, pinned: boolean): Tab {
  return {
    type: TreeItemType.TAB,
    uid: `tab-${id}` as UID,
    id: state === State.OPEN ? id : -1,
    windowUid: 'window-20' as UID,
    selected: false,
    state,
    indentLevel: 1,
    active: false,
    pinned,
    title: `Tab ${id}`,
    url: `https://example.test/${id}`,
  }
}

function isLiveTab(item: WindowChild): item is Tab {
  return (
    item.type === TreeItemType.TAB &&
    (item.state === State.OPEN || item.state === State.DISCARDED)
  )
}

/**
 * Children must be a valid flattened tree: each parent appears before its
 * children, subtrees are contiguous, and isParent marks exactly the items
 * that have children.
 */
function expectValidHierarchy(children: WindowChild[]): void {
  const ancestors: WindowChild[] = []
  for (const child of children) {
    if (child.parentUid === undefined) {
      ancestors.length = 0
    } else {
      const parentIndex = ancestors.findLastIndex(
        (ancestor) => ancestor.uid === child.parentUid,
      )
      expect(
        parentIndex,
        `${child.uid} is outside the subtree of ${child.parentUid}`,
      ).toBeGreaterThanOrEqual(0)
      ancestors.length = parentIndex + 1
    }
    ancestors.push(child)
  }
  for (const item of children) {
    if (item.type === TreeItemType.SEPARATOR) continue
    expect(Boolean(item.isParent), `isParent for ${item.uid}`).toBe(
      children.some((child) => child.parentUid === item.uid),
    )
  }
}

function select<T>(items: T[], seed: number): T | undefined {
  if (items.length === 0) return undefined
  return items[seed % items.length]
}
