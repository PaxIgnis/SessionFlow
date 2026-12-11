import { describe, expect, it } from 'vitest'
import backup from '../fixtures/tabs-outliner-backup.json'
import { validateSessionSnapshotPayload } from '@/services/session-snapshot-codec'
import { parseSessionSnapshotImport } from '@/services/session-snapshot-import'
import { projectSnapshotForRestore } from '@/services/session-snapshot-restore'
import type { ParsedSessionSnapshotImport } from '@/types/session-snapshots'
import { State, TreeItemType } from '@/types/session-tree'

/*
 * Imports kept windows with no items. A Tabs Outliner window whose only child
 * was another window ended up empty once the nested window was moved out as
 * its sibling, and empty Simple Tab Groups groups, Tab Stash folders and
 * Session Buddy folders each became an empty saved window. Restoring the whole
 * snapshot then added those empty windows to the tree.
 */

const parse = (value: unknown) =>
  parseSessionSnapshotImport(
    typeof value === 'string' ? value : JSON.stringify(value),
  )
const outliner = (...records: unknown[]) =>
  parse([backup.data[0], ...records, backup.data.at(-1)])
const outlinerTab = (path: number[]) => [
  2001,
  { data: { url: 'https://example.com/', title: 'Tab' } },
  path,
]
const windowTitles = ({ payload }: ParsedSessionSnapshotImport) =>
  payload.items.flatMap((item) =>
    item.type === TreeItemType.WINDOW ? [item.title] : [],
  )
const emptyWindowsWarning = ({ summary }: ParsedSessionSnapshotImport) =>
  summary.warnings.find(({ code }) => code === 'empty-windows')

describe('import of empty windows', () => {
  it('drops a Tabs Outliner window whose only child was a nested window', () => {
    const imported = outliner(
      [2001, { type: 'savedwin', data: {} }, [0]],
      [2001, { type: 'savedwin', data: {}, colapsed: true }, [0, 0]],
      outlinerTab([0, 0, 0]),
    )
    const { items } = imported.payload
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      type: TreeItemType.WINDOW,
      uid: 'tabs-outliner-0.0',
      collapsed: true,
    })
    expect(imported.summary.counts.windows).toBe(1)
    expect(imported.summary.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'nested-windows', count: 1 }),
        expect.objectContaining({ code: 'empty-windows', count: 1 }),
      ]),
    )
  })

  it('clears the parent flag of a note left without children', () => {
    const { items } = outliner(
      [2001, { type: 'textnote', data: { note: 'Topic' } }, [0]],
      [2001, { type: 'savedwin', data: {} }, [0, 0]],
      [2001, { type: 'savedwin', data: {} }, [1]],
      outlinerTab([1, 0]),
    ).payload
    expect(items.map((item) => item.type)).toEqual([
      TreeItemType.NOTE,
      TreeItemType.WINDOW,
    ])
    expect(items[0]).toMatchObject({ isParent: false, collapsed: false })
  })

  it('keeps the parent flag of a note that still has a window', () => {
    const { items } = outliner(
      [2001, { type: 'textnote', data: { note: 'Topic' } }, [0]],
      [2001, { type: 'savedwin', data: {} }, [0, 0]],
      [2001, { type: 'savedwin', data: {} }, [0, 1]],
      outlinerTab([0, 1, 0]),
    ).payload
    expect(items).toHaveLength(2)
    expect(items[0].isParent).toBe(true)
    expect(items[1]).toMatchObject({ parentUid: items[0].uid })
  })

  it('drops an empty Simple Tab Groups group', () => {
    const imported = parse({
      version: '5.2',
      groups: [
        { id: 1, title: 'Empty', tabs: [] },
        { id: 2, title: 'Full', tabs: [{ url: 'https://example.com/' }] },
      ],
    })
    expect(windowTitles(imported)).toEqual(['Full'])
    expect(imported.summary.counts).toMatchObject({ windows: 1, tabs: 1 })
    expect(emptyWindowsWarning(imported)?.count).toBe(1)
  })

  it('drops an empty Tab Stash folder', () => {
    const imported = parse(
      '## Empty\n\n## Full\n\n- [Example](https://example.com/)\n',
    )
    expect(windowTitles(imported)).toEqual(['Full'])
    expect(emptyWindowsWarning(imported)?.count).toBe(1)
  })

  it('drops an empty Session Buddy folder and clears its collection note', () => {
    const imported = parse({
      collections: [
        { title: 'Empty', folders: [{ title: 'Nothing', links: [] }] },
        {
          title: 'Full',
          folders: [
            { title: 'Reading', links: [{ url: 'https://example.com/' }] },
          ],
        },
      ],
    })
    const { items } = imported.payload
    expect(items.map((item) => item.type)).toEqual([
      TreeItemType.NOTE,
      TreeItemType.NOTE,
      TreeItemType.WINDOW,
    ])
    expect(items[0].isParent).toBe(false)
    expect(items[1].isParent).toBe(true)
    expect(emptyWindowsWarning(imported)?.count).toBe(1)
  })

  it('drops an empty window from a Session Flow snapshot file', () => {
    const imported = parse({
      schemaVersion: 1,
      items: [
        {
          type: TreeItemType.WINDOW,
          uid: 'empty',
          state: State.SAVED,
          incognito: false,
          indentLevel: 0,
          children: [],
        },
      ],
    })
    expect(imported.payload.items).toEqual([])
    expect(emptyWindowsWarning(imported)?.count).toBe(1)
  })

  it('imports a source without empty windows unchanged and without warning', () => {
    const imported = parse('- [Example](https://example.com/)\n')
    expect(imported.payload.items).toHaveLength(1)
    expect(emptyWindowsWarning(imported)).toBeUndefined()
  })

  it('skips empty windows in snapshots imported before they were dropped', () => {
    const payload = validateSessionSnapshotPayload({
      schemaVersion: 1,
      items: [
        {
          type: TreeItemType.NOTE,
          uid: 'note',
          text: 'Topic',
          indentLevel: 0,
          isParent: true,
          collapsed: true,
        },
        {
          type: TreeItemType.WINDOW,
          uid: 'empty',
          parentUid: 'note',
          state: State.SAVED,
          incognito: false,
          indentLevel: 1,
          children: [],
        },
        {
          type: TreeItemType.WINDOW,
          uid: 'full',
          state: State.SAVED,
          incognito: false,
          indentLevel: 0,
          children: [
            {
              type: TreeItemType.TAB,
              uid: 'tab',
              windowUid: 'full',
              state: State.SAVED,
              url: 'https://example.com/',
              title: 'Example',
              pinned: false,
              indentLevel: 1,
            },
          ],
        },
      ],
    })
    const { items, counts } = projectSnapshotForRestore({
      payload,
      mode: 'all',
      selectedUids: new Set(),
      existingUids: new Set(),
    })
    expect(items.map((item) => item.type)).toEqual([
      TreeItemType.NOTE,
      TreeItemType.WINDOW,
    ])
    expect(items[0]).toMatchObject({ isParent: false, collapsed: false })
    expect(counts).toMatchObject({ windows: 1, tabs: 1 })
  })
})
