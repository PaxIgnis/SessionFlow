/*
 * Regression: treeItemIndentIncrease / treeItemIndentDecrease were wiping tab
 * group membership because they processed each item through moveTreeItems one
 * at a time, and applyDropTabGroup cleared the group whenever the tab landed at
 * a position that was not surrounded by both-side group members under the
 * default 'same-group-both-adjacent' setting.
 */

import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { Tree } from '@/services/background-tree'
import { Settings } from '@/services/settings'
import { State, type TabGroupMetadata } from '@/types/session-tree'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeBrowser } from '../helpers/fake-browser'
import { createTab, createWindow, resetTree } from '../helpers/tree-fixtures'

function group(uid: string = 'g', id: number = -1): TabGroupMetadata {
  return { uid: uid as UID, id, title: 'Work', color: 'blue', collapsed: false }
}

describe('indent preserves tab group', () => {
  const browser = installFakeBrowser()

  beforeEach(() => {
    vi.clearAllMocks()
    resetTree()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
  })

  it('increase indent keeps group on all selected tabs, not just the last one', async () => {
    const anchor = createTab('anchor' as UID, { id: -1, state: State.SAVED })
    const a = createTab('a' as UID, {
      id: -1,
      state: State.SAVED,
      tabGroup: group(),
    })
    const b = createTab('b' as UID, {
      id: -1,
      state: State.SAVED,
      tabGroup: group(),
    })
    const c = createTab('c' as UID, {
      id: -1,
      state: State.SAVED,
      tabGroup: group(),
    })
    createWindow('w' as UID, [anchor, a, b, c], { id: -1 })

    await Tree.treeItemIndentIncrease([a.uid, b.uid, c.uid])

    expect(Tree.tabsByUid.get(a.uid)?.tabGroup?.uid).toBe('g')
    expect(Tree.tabsByUid.get(b.uid)?.tabGroup?.uid).toBe('g')
    expect(Tree.tabsByUid.get(c.uid)?.tabGroup?.uid).toBe('g')
  })

  it('increase indent keeps group on the first tab in a group', async () => {
    const anchor = createTab('anchor' as UID, { id: -1, state: State.SAVED })
    const first = createTab('first' as UID, {
      id: -1,
      state: State.SAVED,
      tabGroup: group(),
    })
    const second = createTab('second' as UID, {
      id: -1,
      state: State.SAVED,
      tabGroup: group(),
    })
    createWindow('w' as UID, [anchor, first, second], { id: -1 })

    await Tree.treeItemIndentIncrease([first.uid])

    expect(Tree.tabsByUid.get(first.uid)?.tabGroup?.uid).toBe('g')
  })

  it('increase indent keeps group on the last tab in a group', async () => {
    const anchor = createTab('anchor' as UID, { id: -1, state: State.SAVED })
    const first = createTab('first' as UID, {
      id: -1,
      state: State.SAVED,
      tabGroup: group(),
    })
    const last = createTab('last' as UID, {
      id: -1,
      state: State.SAVED,
      tabGroup: group(),
    })
    createWindow('w' as UID, [anchor, first, last], { id: -1 })

    await Tree.treeItemIndentIncrease([last.uid])

    expect(Tree.tabsByUid.get(last.uid)?.tabGroup?.uid).toBe('g')
  })

  it('increase indent keeps group on open tabs without ungrouping them in Firefox', async () => {
    const anchor = createTab('anchor' as UID, { id: 1, state: State.OPEN })
    const a = createTab('a' as UID, {
      id: 2,
      state: State.OPEN,
      tabGroup: group('g', 7),
    })
    const b = createTab('b' as UID, {
      id: 3,
      state: State.OPEN,
      tabGroup: group('g', 7),
    })
    createWindow('w' as UID, [anchor, a, b], { id: 100, state: State.OPEN })

    await Tree.treeItemIndentIncrease([a.uid, b.uid])

    expect(Tree.tabsByUid.get(a.uid)?.tabGroup).toEqual(group('g', 7))
    expect(Tree.tabsByUid.get(b.uid)?.tabGroup).toEqual(group('g', 7))
    expect(browser.tabs.ungroup).not.toHaveBeenCalled()
  })

  it('decrease indent keeps group on all selected tabs', async () => {
    const a = createTab('a' as UID, {
      id: -1,
      state: State.SAVED,
      tabGroup: group(),
      indentLevel: 2,
    })
    const b = createTab('b' as UID, {
      id: -1,
      state: State.SAVED,
      tabGroup: group(),
      indentLevel: 2,
    })
    const c = createTab('c' as UID, {
      id: -1,
      state: State.SAVED,
      tabGroup: group(),
      indentLevel: 2,
    })
    const anchor = createTab('anchor' as UID, {
      id: -1,
      state: State.SAVED,
      isParent: true,
    })
    createWindow('w' as UID, [anchor, a, b, c], { id: -1, indentLevel: 0 })
    a.parentUid = anchor.uid
    b.parentUid = anchor.uid
    c.parentUid = anchor.uid

    await Tree.treeItemIndentDecrease([a.uid, b.uid, c.uid])

    expect(Tree.tabsByUid.get(a.uid)?.tabGroup?.uid).toBe('g')
    expect(Tree.tabsByUid.get(b.uid)?.tabGroup?.uid).toBe('g')
    expect(Tree.tabsByUid.get(c.uid)?.tabGroup?.uid).toBe('g')
  })
})
