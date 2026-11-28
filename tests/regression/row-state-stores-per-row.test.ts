import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  effectScope,
  nextTick,
  toRaw,
  watchEffect,
  type EffectScope,
} from 'vue'
import { SessionTree } from '@/services/foreground-tree'
import {
  useSessionRowStateStores,
  type SessionRowStateStores,
} from '@/services/session-row-state-stores'
import { State, type Tab } from '@/types/session-tree'
import {
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../helpers/foreground-tree-fixtures'

const WINDOW_UID = 'window-1' as UID

/*
 * The session tree passed each row its descendant summary as a prop from a
 * map rebuilt on every update, so any tab changing state re-rendered the tree
 * and diffed every row. Rows now read their own entry from a keyed store, and
 * only entries that changed are written.
 */
describe('per-row state stores', () => {
  let scope: EffectScope
  let stores: SessionRowStateStores

  beforeEach(() => {
    resetForegroundTree([
      makeForegroundWindow(WINDOW_UID, [
        makeForegroundTab('parent-a' as UID, { isParent: true }),
        makeForegroundTab('child-a' as UID, {
          indentLevel: 2,
          parentUid: 'parent-a' as UID,
          state: State.SAVED,
        }),
        makeForegroundTab('parent-b' as UID, { isParent: true }),
        makeForegroundTab('child-b' as UID, {
          indentLevel: 2,
          parentUid: 'parent-b' as UID,
          state: State.SAVED,
        }),
      ]),
    ])
    scope = effectScope()
    stores = scope.run(() => useSessionRowStateStores())!
  })

  afterEach(() => {
    scope.stop()
  })

  /** Counts re-runs of an effect that reads one row's summary, like a row. */
  function trackRow(uid: string): () => number {
    let runs = 0
    scope.run(() =>
      watchEffect(
        () => {
          runs += 1
          void stores.descendantSummaries.get(uid as UID)
        },
        { flush: 'sync' },
      ),
    )
    return () => runs - 1
  }

  function tab(uid: string): Tab {
    return SessionTree.tabsByUid.get(uid as UID)!
  }

  it('updates only the summary of the row whose descendant changed state', async () => {
    const parentA = trackRow('parent-a')
    const parentB = trackRow('parent-b')
    expect(stores.descendantSummaries.get('parent-a' as UID)).toMatchObject({
      childCount: 1,
      hasOpenDescendant: false,
    })

    expect(
      SessionTree.applyDelta({
        op: 'tabUpdated',
        tab: { ...structuredClone(toRaw(tab('child-a'))), state: State.OPEN },
      }),
    ).toBe(true)
    await nextTick()

    expect(stores.descendantSummaries.get('parent-a' as UID)).toMatchObject({
      hasOpenDescendant: true,
    })
    expect(parentA()).toBe(1)
    expect(parentB()).toBe(0)
  })

  it('leaves every row alone when an update changes no summary', async () => {
    const parentA = trackRow('parent-a')
    const parentB = trackRow('parent-b')

    SessionTree.applyDelta({
      op: 'tabUpdated',
      tab: { ...structuredClone(toRaw(tab('child-b'))), title: 'Renamed' },
    })
    await nextTick()

    expect(parentA()).toBe(0)
    expect(parentB()).toBe(0)
  })

  it('drops entries for removed rows', async () => {
    SessionTree.applyDelta({
      op: 'tabRemoved',
      windowUid: WINDOW_UID,
      tabUid: 'child-b' as UID,
    })
    await nextTick()

    expect(stores.descendantSummaries.get('parent-b' as UID)).toMatchObject({
      childCount: 0,
    })
    expect(stores.descendantSummaries.has('child-b' as UID)).toBe(false)
  })
})
