import { describe, expect, it } from 'vitest'
import {
  CONTEXT_MENU_DEFAULTS,
  defaultContextMenuLayout,
} from '@/defaults/context-menu'
import {
  addContextMenuDivider,
  contextMenuConfigFromLayout,
  isContextMenuDivider,
  isDefaultContextMenuLayout,
  moveContextMenuLayoutEntry,
  normalizeContextMenuLayout,
  removeContextMenuLayoutEntry,
} from '@/services/context-menu-layout'
import { ContextMenuItemType } from '@/types/context-menu'

const ids = (layout: { id: string }[]) => layout.map((entry) => entry.id)

describe('context menu layout', () => {
  it('keeps a complete layout as the user ordered it', () => {
    const layout = defaultContextMenuLayout('note').reverse()
    layout[2].visible = false

    expect(normalizeContextMenuLayout('note', layout)).toEqual(layout)
  })

  it('drops unreadable entries, unknown actions and repeats', () => {
    const layout = normalizeContextMenuLayout('panel', [
      { id: 'pasteTreeItem', visible: false },
      { id: 'pasteTreeItem', visible: true },
      { id: 'editNote', visible: true },
      { id: 'notAnAction', visible: true },
      { id: 'newWindow' },
      'createNote',
      null,
    ])

    expect(layout.find((entry) => entry.id === 'pasteTreeItem')).toEqual({
      id: 'pasteTreeItem',
      visible: false,
    })
    expect(ids(layout).sort()).toEqual(ids(CONTEXT_MENU_DEFAULTS.panel).sort())
  })

  it('shows an action missing from the stored layout after the one it follows by default', () => {
    // Stored before paste existed, with the user's own order.
    const layout = normalizeContextMenuLayout('separator', [
      { id: 'deleteTreeItem', visible: true },
      { id: 'createNote', visible: true },
      { id: 'createSeparatorBelow', visible: false },
      { id: 'treeItemIndentIncrease', visible: true },
      { id: 'treeItemIndentDecrease', visible: true },
      { id: 'cutTreeItem', visible: true },
    ])

    expect(layout).toEqual([
      { id: 'deleteTreeItem', visible: true },
      { id: 'createNote', visible: true },
      { id: 'createSeparatorBelow', visible: false },
      { id: 'treeItemIndentIncrease', visible: true },
      { id: 'treeItemIndentDecrease', visible: true },
      { id: 'cutTreeItem', visible: true },
      { id: 'copyTreeItem', visible: true },
      { id: 'pasteTreeItem', visible: true },
    ])
  })

  it('puts a missing first default action at the top', () => {
    const layout = normalizeContextMenuLayout('panel', [
      { id: 'pasteTreeItem', visible: true },
    ])

    expect(ids(layout)).toEqual([
      'createNote',
      'createSeparator',
      'newWindow',
      'pasteTreeItem',
    ])
  })

  it('rejects a stored value that is not a list', () => {
    expect(() => normalizeContextMenuLayout('tab', { id: 'openTab' })).toThrow(
      'Invalid context menu layout for tab',
    )
  })

  it('moves an entry without changing the original layout', () => {
    const original = defaultContextMenuLayout('panel')

    const moved = moveContextMenuLayoutEntry(original, 3, 0)

    expect(ids(moved)).toEqual([
      'pasteTreeItem',
      'createNote',
      'createSeparator',
      'newWindow',
    ])
    expect(original).toEqual(defaultContextMenuLayout('panel'))
    expect(ids(moveContextMenuLayoutEntry(original, 0, 99))).toEqual([
      'createSeparator',
      'newWindow',
      'pasteTreeItem',
      'createNote',
    ])
  })

  it('builds a menu configuration from the visible actions in order', () => {
    expect(
      contextMenuConfigFromLayout([
        { id: 'newWindow', visible: true },
        { id: 'createNote', visible: false },
        { id: 'pasteTreeItem', visible: true },
      ]),
    ).toEqual([
      { type: ContextMenuItemType.Action, id: 'newWindow' },
      { type: ContextMenuItemType.Action, id: 'pasteTreeItem' },
    ])
  })

  it('recognizes the default layout only when nothing is moved or hidden', () => {
    const layout = defaultContextMenuLayout('window')
    expect(isDefaultContextMenuLayout('window', layout)).toBe(true)
    expect(
      isDefaultContextMenuLayout(
        'window',
        moveContextMenuLayoutEntry(layout, 0, 1),
      ),
    ).toBe(false)
    layout[0].visible = false
    expect(isDefaultContextMenuLayout('window', layout)).toBe(false)
  })

  it('keeps the dividers the user added where they put them', () => {
    const layout = normalizeContextMenuLayout('panel', [
      { id: 'createNote', visible: true },
      { id: 'divider-1', visible: true },
      { id: 'createSeparator', visible: true },
      { id: 'divider-1', visible: true },
      // A divider is never stored hidden by the editor: show it.
      { id: 'divider-2', visible: false },
      { id: 'divider-x', visible: true },
      { id: 'divider-', visible: true },
      { id: 'newWindow', visible: true },
      { id: 'pasteTreeItem', visible: true },
    ])

    expect(layout).toEqual([
      { id: 'createNote', visible: true },
      { id: 'divider-1', visible: true },
      { id: 'createSeparator', visible: true },
      { id: 'divider-2', visible: true },
      { id: 'newWindow', visible: true },
      { id: 'pasteTreeItem', visible: true },
    ])
  })

  it('adds each divider with an id no other divider in the menu has', () => {
    const once = addContextMenuDivider(defaultContextMenuLayout('panel'))
    const twice = addContextMenuDivider(once)
    const afterRemoval = addContextMenuDivider(
      removeContextMenuLayoutEntry(twice, twice.length - 2),
    )

    expect(ids(twice).slice(-2)).toEqual(['divider-1', 'divider-2'])
    expect(ids(afterRemoval).slice(-2)).toEqual(['divider-2', 'divider-3'])
    expect(isContextMenuDivider('divider-3')).toBe(true)
    expect(isContextMenuDivider('createSeparator')).toBe(false)
    expect(isDefaultContextMenuLayout('panel', once)).toBe(false)
  })

  it('removes an entry without changing the original layout', () => {
    const original = addContextMenuDivider(defaultContextMenuLayout('panel'))

    expect(ids(removeContextMenuLayoutEntry(original, 4))).toEqual(
      ids(defaultContextMenuLayout('panel')),
    )
    expect(original).toHaveLength(5)
  })

  it('turns dividers into menu separators', () => {
    expect(
      contextMenuConfigFromLayout([
        { id: 'newWindow', visible: true },
        { id: 'divider-4', visible: true },
        { id: 'pasteTreeItem', visible: true },
      ]),
    ).toEqual([
      { type: ContextMenuItemType.Action, id: 'newWindow' },
      { type: ContextMenuItemType.Separator, id: 'divider-4' },
      { type: ContextMenuItemType.Action, id: 'pasteTreeItem' },
    ])
  })
})
