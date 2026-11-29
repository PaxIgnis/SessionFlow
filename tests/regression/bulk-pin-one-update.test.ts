import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionTree } from '@/services/foreground-tree'
import { Tree } from '@/services/background-tree'
import type { SessionTreeDelta } from '@/types/runtime-port-service'
import {
  State,
  TreeItemType,
  type Tab,
  type TreeItem,
} from '@/types/session-tree'
import { installFakeBrowser } from '../helpers/fake-browser'
import { resetForegroundTree } from '../helpers/foreground-tree-fixtures'
import { createTab, createWindow, resetTree } from '../helpers/tree-fixtures'
import { expectTreeInvariants } from '../helpers/tree-invariants'

const emittedDeltas = vi.hoisted(() => [] as SessionTreeDelta[])

vi.mock('@/services/runtime-port-service', () => ({
  emitTreeDelta: (delta: SessionTreeDelta) => {
    emittedDeltas.push(structuredClone(delta))
  },
}))

const WINDOW_UID = 'window-1' as UID

/*
 * Pinning a selection sent one command per tab, and each saved tab's move was
 * published and rendered separately: about 100 ms per tab on a large window,
 * so minutes for a thousand tabs. One command now pins every tab and
 * publishes a single update per window.
 */
describe('bulk pin and unpin', () => {
  let browser: ReturnType<typeof installFakeBrowser>

  beforeEach(() => {
    browser = installFakeBrowser()
    emittedDeltas.length = 0
  })

  function buildWindow(pinnedUids: string[] = []): void {
    resetTree()
    resetForegroundTree()
    const tab = (uid: string, overrides: Partial<Tab> = {}) =>
      createTab(uid as UID, {
        pinned: pinnedUids.includes(uid),
        ...overrides,
      })
    createWindow(WINDOW_UID, [
      tab('a'),
      tab('b'),
      tab('open', { id: 5, state: State.OPEN }),
      tab('c', { isParent: true }),
      tab('c1', { parentUid: 'c' as UID, indentLevel: 2 }),
      tab('d'),
      tab('e', { isParent: true, collapsed: true }),
      tab('e1', { parentUid: 'e' as UID, indentLevel: 2 }),
    ])
    Tree.recomputeSessionTree(false)
    SessionTree.replaceSessionTree(structuredClone(Tree.Items))
    emittedDeltas.length = 0
  }

  function order(): string[] {
    return rows().map(({ uid, pinned }) => `${uid}${pinned ? '*' : ''}`)
  }

  /** Everything the per-tab recomputes would have settled. */
  function rowsOf(children: ReadonlyArray<TreeItem>) {
    return children.map((child) => ({
      uid: child.uid,
      pinned: child.type === TreeItemType.TAB && Boolean(child.pinned),
      parentUid: child.parentUid,
      indentLevel: child.indentLevel,
      isVisible: child.isVisible,
    }))
  }

  function rows() {
    return rowsOf(Tree.windowsByUid.get(WINDOW_UID)!.children)
  }

  it('pins saved tabs like one-at-a-time pinning, with one update', () => {
    const selection = ['d', 'c', 'e', 'b', 'open'] as UID[]
    buildWindow(['a'])
    for (const uid of selection) Tree.pinTab(uid)
    const perTabRows = rows()
    const perTabDeltas = emittedDeltas.length

    buildWindow(['a'])
    browser.tabs.update.mockClear()
    Tree.pinTabs(selection)

    expect(rows()).toEqual(perTabRows)
    expect(order()).toEqual(['a*', 'd*', 'c*', 'e*', 'b*', 'open', 'c1', 'e1'])
    expect(perTabDeltas).toBeGreaterThan(1)
    expect(emittedDeltas.map((delta) => delta.op)).toEqual(['windowUpdated'])
    expect(browser.tabs.update).toHaveBeenCalledOnce()
    expect(browser.tabs.update).toHaveBeenCalledWith(5, { pinned: true })
    expectTreeInvariants()
  })

  it('unpins saved tabs like one-at-a-time unpinning, with one update', () => {
    const pinned = ['a', 'b', 'd', 'e']
    const selection = ['e', 'b'] as UID[]
    buildWindow(pinned)
    const reorder = (uids: string[]) =>
      Tree.windowsByUid
        .get(WINDOW_UID)!
        .children.sort(
          (left, right) =>
            Number(uids.includes(right.uid)) - Number(uids.includes(left.uid)),
        )
    reorder(pinned)
    for (const uid of selection) Tree.unpinTab(uid)
    const perTabRows = rows()

    buildWindow(pinned)
    reorder(pinned)
    Tree.unpinTabs(selection)

    expect(rows()).toEqual(perTabRows)
    expect(order().slice(0, 4)).toEqual(['a*', 'd*', 'b', 'e'])
    expect(emittedDeltas.map((delta) => delta.op)).toEqual(['windowUpdated'])
    expectTreeInvariants()
  })

  it('brings the session tree view to the same state as the background', () => {
    buildWindow()
    Tree.pinTabs(['c', 'e'] as UID[])

    for (const delta of emittedDeltas) {
      expect(SessionTree.applyDelta(delta)).toBe(true)
    }

    expect(rowsOf(SessionTree.windowsByUid.get(WINDOW_UID)!.children)).toEqual(
      rows(),
    )
  })

  it('publishes nothing when every tab is already in the requested state', () => {
    buildWindow(['a'])

    Tree.pinTabs(['a', 'missing'] as UID[])
    Tree.unpinTabs(['b'] as UID[])

    expect(emittedDeltas).toEqual([])
  })
})
