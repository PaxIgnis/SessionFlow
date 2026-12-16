import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { Settings } from '@/services/settings'
import {
  State,
  Tab,
  TabGroupMetadata,
  TreeItemType,
  Window,
} from '@/types/session-tree'
import { loadBackgroundHandlers } from '../helpers/background-handler-harness'

const GROUP_ONE: TabGroupMetadata = {
  uid: 'group-1' as UID,
  id: 1,
  title: 'One',
  color: 'blue',
  collapsed: false,
}
const GROUP_TWO: TabGroupMetadata = {
  uid: 'group-2' as UID,
  id: 2,
  title: 'Two',
  color: 'green',
  collapsed: false,
}

/**
 * Adding tabs C and D to tab group 1 in a window ordered A (group 1),
 * B (group 2), C, D makes Firefox move both C and D in one action. Firefox
 * fires tabs.onMoved for C and then for D before either handler has read the
 * window, so only the newest handler reconciled, and it moved only D.
 */
describe('multi-tab Firefox moves', () => {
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

  it('follows every tab Firefox moves when tabs join an earlier group', async () => {
    const harness = await loadBackgroundHandlers()
    const window = treeWindow([
      treeTab(1, 'A', GROUP_ONE),
      treeTab(2, 'B', GROUP_TWO),
      treeTab(3, 'C'),
      treeTab(4, 'D'),
    ])
    harness.mocks.Items.push(window)
    harness.setBrowserTabs(20, [
      browserTab(1, 0),
      browserTab(3, 1),
      browserTab(4, 2),
      browserTab(2, 3),
    ])
    harness.initializeListeners()

    // The order Firefox 163 fires them in (TG-37), with no await in between.
    await Promise.all([
      harness.fakeBrowser.tabs.onMoved.emitAsync(3, {
        windowId: 20,
        fromIndex: 2,
        toIndex: 1,
      }),
      harness.fakeBrowser.tabs.onMoved.emitAsync(4, {
        windowId: 20,
        fromIndex: 3,
        toIndex: 2,
      }),
    ])

    expect(window.children.map((child) => (child as Tab).title)).toEqual([
      'A',
      'C',
      'D',
      'B',
    ])
    expect(harness.mocks.emitTreeDelta).toHaveBeenCalledOnce()
    expect(harness.mocks.emitTreeDelta).toHaveBeenCalledWith({
      op: 'windowUpdated',
      window: expect.objectContaining({ uid: 'window-20' }),
    })
  })
})

function treeWindow(children: Tab[]): Window {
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

function treeTab(id: number, title: string, tabGroup?: TabGroupMetadata): Tab {
  return {
    type: TreeItemType.TAB,
    uid: `tab-${id}` as UID,
    id,
    windowUid: 'window-20' as UID,
    selected: false,
    state: State.OPEN,
    indentLevel: 1,
    active: false,
    pinned: false,
    title,
    url: `https://example.test/${id}`,
    tabGroup: tabGroup && { ...tabGroup },
  }
}

function browserTab(id: number, index: number): browser.tabs.Tab {
  return {
    id,
    windowId: 20,
    index,
    active: false,
    discarded: false,
    pinned: false,
    url: `https://example.test/${id}`,
  } as browser.tabs.Tab
}
