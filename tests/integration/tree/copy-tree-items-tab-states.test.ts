import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { Tree } from '@/services/background-tree'
import { Settings } from '@/services/settings'
import { State, Tab } from '@/types/session-tree'
import { createTab, createWindow, resetTree } from '../../helpers/tree-fixtures'
import { installFakeBrowser } from '../../helpers/fake-browser'
import { expectTreeInvariants } from '../../helpers/tree-invariants'

const emitTreeDelta = vi.hoisted(() => vi.fn())

vi.mock('@/services/runtime-port-service', () => ({ emitTreeDelta }))

describe('copied tab states on a copy move', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    emitTreeDelta.mockReset()
    installFakeBrowser()
    resetTree()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
  })

  function setUp() {
    const open = createTab('tab-open' as UID, { id: 10, state: State.OPEN })
    const discarded = createTab('tab-discarded' as UID, {
      id: 11,
      state: State.DISCARDED,
    })
    const saved = createTab('tab-saved' as UID, { state: State.SAVED })
    const source = createWindow('source' as UID, [open, discarded, saved], {
      id: 1,
      state: State.OPEN,
    })
    const target = createWindow('target' as UID, [], {
      id: 2,
      state: State.OPEN,
    })
    const openTab = vi
      .spyOn(Tree, 'openTab')
      .mockImplementation(async ({ tabUid, discarded }) => {
        Tree.tabsByUid.get(tabUid)!.state = discarded
          ? State.DISCARDED
          : State.OPEN
      })
    return { open, discarded, saved, source, target, openTab }
  }

  it('leaves copies saved unless asked to match the originals', async () => {
    const { open, discarded, saved, source, target, openTab } = setUp()

    await Tree.moveTreeItems(
      [open.uid, discarded.uid, saved.uid],
      0,
      undefined,
      target.uid,
      true,
      false,
    )

    expect(openTab).not.toHaveBeenCalled()
    expect(target.children).toHaveLength(3)
    expect(
      target.children.every((child) => (child as Tab).state === State.SAVED),
    ).toBe(true)
    expect(source.children).toEqual([open, discarded, saved])
    expectTreeInvariants()
  })

  it('opens each copy whose original is open or discarded', async () => {
    const { open, discarded, saved, source, target, openTab } = setUp()

    await Tree.moveTreeItems(
      [open.uid, discarded.uid, saved.uid],
      0,
      undefined,
      target.uid,
      true,
      false,
      false,
      true,
    )

    const [openCopy, discardedCopy, savedCopy] = target.children as Tab[]
    expect(openTab).toHaveBeenCalledTimes(2)
    expect(openCopy.state).toBe(State.OPEN)
    expect(discardedCopy.state).toBe(State.DISCARDED)
    expect(savedCopy.state).toBe(State.SAVED)
    expect(openCopy.uid).not.toBe(open.uid)
    expect(source.children).toEqual([open, discarded, saved])
    expect(open.state).toBe(State.OPEN)
    expectTreeInvariants()
  })
})
