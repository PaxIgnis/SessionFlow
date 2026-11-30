import { Tree } from '@/services/background-tree'
import type { SessionTreeDelta } from '@/types/runtime-port-service'
import { State, type TreeItem } from '@/types/session-tree'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeBrowser } from '../helpers/fake-browser'
import { createTab, createWindow, resetTree } from '../helpers/tree-fixtures'
import { expectTreeInvariants } from '../helpers/tree-invariants'

const emittedDeltas = vi.hoisted(() => [] as SessionTreeDelta[])

vi.mock('@/services/runtime-port-service', () => ({
  emitTreeDelta: (delta: SessionTreeDelta) => {
    emittedDeltas.push(delta)
  },
}))

const WINDOW_UID = 'window-1' as UID
const work = {
  cookieStoreId: 'firefox-container-1',
  name: 'Work',
  color: 'blue',
  colorCode: '#37adff',
  icon: 'briefcase',
  iconUrl: 'resource://briefcase.svg',
}

function buildWindow(): void {
  resetTree()
  createWindow(
    WINDOW_UID,
    ['a', 'b', 'c', 'd', 'e'].map((uid) => createTab(uid as UID)),
  )
  Tree.recomputeSessionTree(false)
  emittedDeltas.length = 0
}

function shape() {
  return (Tree.windowsByUid.get(WINDOW_UID)!.children as TreeItem[]).map(
    ({ uid, parentUid, indentLevel }) => ({ uid, parentUid, indentLevel }),
  )
}

function treeReplacedCount(): number {
  return emittedDeltas.filter((delta) => delta.op === 'treeReplaced').length
}

/*
 * Indenting a selection moved one item at a time, and each move copied and
 * sent the whole tree.
 */
describe('bulk indent', () => {
  beforeEach(() => {
    installFakeBrowser()
  })

  it.each([
    { label: 'increase', run: Tree.treeItemIndentIncrease },
    { label: 'decrease', run: Tree.treeItemIndentDecrease },
  ])(
    '$label sends the whole tree once, with the same result as one at a time',
    async ({ label, run }) => {
      const prepare = async () => {
        buildWindow()
        if (label === 'decrease') {
          await Tree.treeItemIndentIncrease(['b', 'c', 'd'] as UID[])
          emittedDeltas.length = 0
        }
      }
      const selection = ['b', 'c', 'd'] as UID[]

      await prepare()
      for (const uid of selection) await run([uid])
      const oneAtATime = shape()
      const oneAtATimeUpdates = treeReplacedCount()

      await prepare()
      await run(selection)

      expect(shape()).toEqual(oneAtATime)
      expect(oneAtATimeUpdates).toBeGreaterThan(1)
      expect(treeReplacedCount()).toBe(1)
      expectTreeInvariants()
    },
  )
})

/*
 * Setting the container of a selection sent one command per tab, and each
 * command read the container list from Firefox and rendered on its own.
 * One command now covers the selection.
 */
describe('bulk container change', () => {
  let browser: ReturnType<typeof installFakeBrowser>

  beforeEach(() => {
    browser = installFakeBrowser()
    resetTree()
    browser.contextualIdentities.query.mockResolvedValue([work])
  })

  it('reads the containers once and updates every saved tab', async () => {
    const tabs = ['a', 'b', 'c'].map((uid) =>
      createTab(uid as UID, { id: -1, state: State.SAVED }),
    )
    createWindow(WINDOW_UID, tabs, { id: -1 })

    const result = await Tree.setTabsContainer({
      tabUids: tabs.map((tab) => tab.uid),
      cookieStoreId: work.cookieStoreId,
    })

    expect(result).toBeUndefined()
    expect(browser.contextualIdentities.query).toHaveBeenCalledOnce()
    for (const tab of tabs) {
      expect(Tree.tabsByUid.get(tab.uid)?.container?.cookieStoreId).toBe(
        work.cookieStoreId,
      )
    }
  })

  it('changes the other tabs and warns when some cannot be changed', async () => {
    const normal = createTab('normal' as UID, { id: -1 })
    createWindow(WINDOW_UID, [normal], { id: -1 })
    const privateTab = createTab('private' as UID, {
      id: -1,
      windowUid: 'private-window' as UID,
    })
    createWindow('private-window' as UID, [privateTab], {
      id: -1,
      incognito: true,
    })

    const result = await Tree.setTabsContainer({
      tabUids: [privateTab.uid, normal.uid, 'missing' as UID],
      cookieStoreId: work.cookieStoreId,
    })

    expect(Tree.tabsByUid.get(normal.uid)?.container?.cookieStoreId).toBe(
      work.cookieStoreId,
    )
    expect(Tree.tabsByUid.get(privateTab.uid)?.container).toBeUndefined()
    expect(result).toEqual({
      warnings: [
        expect.objectContaining({
          code: 'container-change-partial',
          affectedCount: 2,
        }),
      ],
    })
  })
})
