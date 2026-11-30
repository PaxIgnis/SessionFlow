import { SessionTree } from '@/services/foreground-tree'
import type { Tab, TopLevelTreeItem } from '@/types/session-tree'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { effectScope, toRaw, watchEffect, type EffectScope } from 'vue'
import {
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../helpers/foreground-tree-fixtures'

/*
 * Moves, deletes and indents publish the whole tree. Applying it wrote every
 * property of every item through the reactive proxy and replaced every list,
 * so each row re-rendered. Only values that changed are written now, and a
 * list is replaced only when its items or their order changed.
 */
describe('full-tree updates', () => {
  let scope: EffectScope

  beforeEach(() => {
    resetForegroundTree([
      makeForegroundWindow('window-1' as UID, [
        makeForegroundTab('tab-a' as UID, {
          tabGroup: {
            id: 1,
            uid: 'group-1' as UID,
            title: 'Group',
            color: 'blue',
            collapsed: false,
          },
        }),
        makeForegroundTab('tab-b' as UID, { collapsed: true }),
      ]),
      makeForegroundWindow('window-2' as UID, [
        makeForegroundTab('tab-c' as UID),
      ]),
    ])
    scope = effectScope()
  })

  afterEach(() => {
    scope.stop()
  })

  /** Counts re-runs of an effect, as a row or list render would. */
  function track(read: () => void): () => number {
    let runs = 0
    scope.run(() =>
      watchEffect(
        () => {
          runs += 1
          read()
        },
        { flush: 'sync' },
      ),
    )
    return () => runs - 1
  }

  function tab(uid: string): Tab {
    return SessionTree.tabsByUid.get(uid as UID)!
  }

  function publishedTree(edit: (items: TopLevelTreeItem[]) => void) {
    const items = structuredClone(toRaw(SessionTree.reactiveItems.value))
    edit(items)
    return SessionTree.applyDelta({ op: 'treeReplaced', treeItems: items })
  }

  function findTab(items: TopLevelTreeItem[], uid: string): Tab {
    for (const item of items) {
      if (!('children' in item)) continue
      const found = item.children.find((child) => child.uid === uid)
      if (found) return found as Tab
    }
    throw new Error(`missing ${uid}`)
  }

  it('leaves unchanged items and lists alone', () => {
    const tabA = track(() => {
      const { title, indentLevel, tabGroup } = tab('tab-a')
      void [title, indentLevel, tabGroup?.color]
    })
    const otherWindow = track(() => {
      for (const child of SessionTree.windowsByUid.get('window-2' as UID)!
        .children)
        void child.uid
    })
    const topLevel = track(() => {
      for (const item of SessionTree.reactiveItems.value) void item.uid
    })

    expect(
      publishedTree((items) => {
        findTab(items, 'tab-b').title = 'Renamed'
      }),
    ).toBe(true)

    expect(tab('tab-b').title).toBe('Renamed')
    expect(tabA()).toBe(0)
    expect(otherWindow()).toBe(0)
    expect(topLevel()).toBe(0)
  })

  it('still applies nested changes, removed properties and reordering', () => {
    const tabA = track(() => void tab('tab-a').tabGroup?.color)

    publishedTree((items) => {
      findTab(items, 'tab-a').tabGroup!.color = 'red'
      delete findTab(items, 'tab-b').collapsed
      items.reverse()
    })

    expect(tabA()).toBe(1)
    expect(tab('tab-a').tabGroup?.color).toBe('red')
    expect('collapsed' in tab('tab-b')).toBe(false)
    expect(SessionTree.reactiveItems.value.map((item) => item.uid)).toEqual([
      'window-2',
      'window-1',
    ])
  })
})
