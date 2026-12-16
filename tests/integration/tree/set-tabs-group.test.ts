import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { Tree } from '@/services/background-tree'
import { Settings } from '@/services/settings'
import { State, TabGroupMetadata } from '@/types/session-tree'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeBrowser } from '../../helpers/fake-browser'
import { createTab, createWindow, resetTree } from '../../helpers/tree-fixtures'

function group(
  uid: string = 'research',
  id: number = 7,
  overrides: Partial<TabGroupMetadata> = {},
): TabGroupMetadata {
  return {
    uid: uid as UID,
    id,
    title: 'Research',
    color: 'blue',
    collapsed: false,
    ...overrides,
  }
}

describe('setting the tab group of tabs', () => {
  const browser = installFakeBrowser()

  beforeEach(() => {
    resetTree()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
    vi.mocked(browser.tabGroups.update).mockImplementation(
      async (groupId, properties) => ({
        id: groupId,
        windowId: 100,
        title: properties.title,
        color: properties.color ?? 'blue',
        collapsed: properties.collapsed ?? false,
      }),
    )
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('adds open and saved tabs to an open group in their window', async () => {
    const member = createTab('member' as UID, {
      id: 10,
      state: State.OPEN,
      tabGroup: group(),
    })
    const open = createTab('open' as UID, { id: 11, state: State.OPEN })
    const saved = createTab('saved' as UID, { state: State.SAVED })
    createWindow('window' as UID, [member, open, saved], {
      id: 100,
      state: State.OPEN,
    })
    vi.mocked(browser.tabs.group).mockResolvedValue(7)

    await Tree.setTabsGroup({
      tabUids: [open.uid, saved.uid],
      groupUid: 'research' as UID,
    })

    expect(browser.tabs.group).toHaveBeenCalledWith({
      tabIds: [11],
      groupId: 7,
    })
    expect(open.tabGroup).toEqual(group())
    expect(saved.tabGroup).toEqual(group('research', -1))
    expect(member.tabGroup).toEqual(group())
  })

  it('records a saved group on saved tabs without calling Firefox', async () => {
    const member = createTab('member' as UID, { tabGroup: group('old', -1) })
    const saved = createTab('saved' as UID)
    createWindow('window' as UID, [member, saved])

    await Tree.setTabsGroup({ tabUids: [saved.uid], groupUid: 'old' as UID })

    expect(browser.tabs.group).not.toHaveBeenCalled()
    expect(saved.tabGroup).toEqual(group('old', -1))
  })

  it('recreates a saved group in Firefox when an open tab joins it', async () => {
    const member = createTab('member' as UID, { tabGroup: group('old', -1) })
    const open = createTab('open' as UID, { id: 11, state: State.OPEN })
    createWindow('window' as UID, [member, open], {
      id: 100,
      state: State.OPEN,
    })
    vi.mocked(browser.tabs.group).mockResolvedValue(9)

    await Tree.setTabsGroup({ tabUids: [open.uid], groupUid: 'old' as UID })

    expect(browser.tabs.group).toHaveBeenCalledWith({
      tabIds: [11],
      createProperties: { windowId: 100 },
    })
    expect(browser.tabGroups.update).toHaveBeenCalledWith(9, {
      title: 'Research',
      color: 'blue',
      collapsed: false,
    })
    expect(open.tabGroup).toEqual(group('old', 9))
    expect(member.tabGroup).toEqual(group('old', -1))
  })

  it('creates a new named group with the chosen color', async () => {
    const first = createTab('first' as UID, { id: 10, state: State.OPEN })
    const second = createTab('second' as UID, {
      id: 11,
      state: State.OPEN,
      tabGroup: group('previous', 4),
    })
    createWindow('window' as UID, [first, second], {
      id: 100,
      state: State.OPEN,
    })
    vi.mocked(browser.tabs.group).mockResolvedValue(12)

    await Tree.setTabsGroup({
      tabUids: [first.uid, second.uid],
      newGroup: { title: '  Reading  ', color: 'green' },
    })

    expect(browser.tabs.group).toHaveBeenCalledWith({
      tabIds: [10, 11],
      createProperties: { windowId: 100 },
    })
    expect(browser.tabGroups.update).toHaveBeenCalledWith(12, {
      title: 'Reading',
      color: 'green',
      collapsed: false,
    })
    expect(first.tabGroup).toMatchObject({
      id: 12,
      title: 'Reading',
      color: 'green',
    })
    expect(second.tabGroup).toEqual(first.tabGroup)
    expect(first.tabGroup!.uid).not.toBe('previous')
    expect(Tree.existingUidsSet.has(first.tabGroup!.uid)).toBe(true)
  })

  it('creates an unnamed group when the title is blank', async () => {
    const saved = createTab('saved' as UID)
    createWindow('window' as UID, [saved])

    await Tree.setTabsGroup({
      tabUids: [saved.uid],
      newGroup: { title: '   ', color: 'red' },
    })

    expect(saved.tabGroup).toMatchObject({ id: -1, color: 'red' })
    expect(saved.tabGroup!.title).toBeUndefined()
  })

  it('removes tabs from their groups and ungroups only live members', async () => {
    const live = createTab('live' as UID, {
      id: 10,
      state: State.OPEN,
      tabGroup: group(),
    })
    const saved = createTab('saved' as UID, { tabGroup: group('research', -1) })
    const ungrouped = createTab('ungrouped' as UID, {
      id: 11,
      state: State.OPEN,
    })
    createWindow('window' as UID, [live, saved, ungrouped], {
      id: 100,
      state: State.OPEN,
    })

    await Tree.setTabsGroup({ tabUids: [live.uid, saved.uid, ungrouped.uid] })

    expect(browser.tabs.ungroup).toHaveBeenCalledWith([10])
    expect(live.tabGroup).toBeUndefined()
    expect(saved.tabGroup).toBeUndefined()
  })

  it('clears groups across windows', async () => {
    const first = createTab('first' as UID, { tabGroup: group('a', -1) })
    const second = createTab('second' as UID, { tabGroup: group('b', -1) })
    createWindow('one' as UID, [first])
    createWindow('two' as UID, [second])

    await Tree.setTabsGroup({ tabUids: [first.uid, second.uid] })

    expect(first.tabGroup).toBeUndefined()
    expect(second.tabGroup).toBeUndefined()
    expect(browser.tabs.ungroup).not.toHaveBeenCalled()
  })

  it('rejects joining a group with tabs from several windows', async () => {
    const first = createTab('first' as UID)
    const second = createTab('second' as UID)
    createWindow('one' as UID, [first])
    createWindow('two' as UID, [second])

    await expect(
      Tree.setTabsGroup({
        tabUids: [first.uid, second.uid],
        newGroup: { title: 'Mixed', color: 'blue' },
      }),
    ).rejects.toThrow()
    expect(first.tabGroup).toBeUndefined()
    expect(second.tabGroup).toBeUndefined()
  })

  it('rejects a group that is not in the tabs window', async () => {
    const elsewhere = createTab('elsewhere' as UID, { tabGroup: group() })
    const tab = createTab('tab' as UID)
    createWindow('one' as UID, [elsewhere])
    createWindow('two' as UID, [tab])

    await expect(
      Tree.setTabsGroup({ tabUids: [tab.uid], groupUid: 'research' as UID }),
    ).rejects.toThrow()
    expect(tab.tabGroup).toBeUndefined()
  })

  it('leaves pinned tabs and existing members alone', async () => {
    const member = createTab('member' as UID, {
      id: 10,
      state: State.OPEN,
      tabGroup: group(),
    })
    const pinned = createTab('pinned' as UID, {
      id: 11,
      state: State.OPEN,
      pinned: true,
    })
    createWindow('window' as UID, [pinned, member], {
      id: 100,
      state: State.OPEN,
    })

    await Tree.setTabsGroup({
      tabUids: [pinned.uid, member.uid],
      groupUid: 'research' as UID,
    })

    // Regrouping the group's only live member would make Firefox replace it.
    expect(browser.tabs.group).not.toHaveBeenCalled()
    expect(pinned.tabGroup).toBeUndefined()
    expect(member.tabGroup).toEqual(group())
  })
})
