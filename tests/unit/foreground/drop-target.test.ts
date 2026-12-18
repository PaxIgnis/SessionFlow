import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import {
  getEffectiveDragType,
  isValidDropTarget,
  resolveDropCommand,
  type DropRequest,
} from '@/services/drop-target'
import { Settings } from '@/services/settings'
import {
  DragType,
  DropPosition,
  DropType,
  State,
  TreeItem,
} from '@/types/session-tree'
import {
  makeForegroundNote,
  makeForegroundSeparator,
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../../helpers/foreground-tree-fixtures'

function request(
  items: TreeItem[],
  destinationType: DropType,
  destinationUid: UID,
  dropPosition: DropPosition,
): DropRequest {
  const sourceType = getEffectiveDragType(items)
  if (sourceType === null) throw new Error('mixed items have no drop type')
  return { items, sourceType, destinationType, destinationUid, dropPosition }
}

describe('drop target resolution without a drag event', () => {
  beforeEach(() => {
    resetForegroundTree()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
  })

  it('places a tab below a parent tab after its whole subtree', () => {
    const moved = makeForegroundTab('moved' as UID)
    const parent = makeForegroundTab('parent' as UID, { isParent: true })
    const child = makeForegroundTab('child' as UID, {
      indentLevel: 2,
      parentUid: 'parent' as UID,
    })
    const after = makeForegroundTab('after' as UID)
    const window = makeForegroundWindow('window' as UID, [
      moved,
      parent,
      child,
      after,
    ])
    resetForegroundTree([window])

    const drop = request([moved], DropType.TAB, parent.uid, DropPosition.BELOW)

    expect(isValidDropTarget({ ...drop, copy: false })).toBe(true)
    expect(resolveDropCommand(drop)).toEqual({
      itemUids: [moved.uid],
      targetIndex: 3,
      parentUid: undefined,
      targetWindowUid: window.uid,
      includeDescendants: false,
    })
  })

  it('puts tabs, notes and separators together at the top of a window', () => {
    const tab = makeForegroundTab('tab' as UID)
    const source = makeForegroundWindow('source' as UID, [tab])
    const target = makeForegroundWindow('target' as UID, [
      makeForegroundTab('existing' as UID),
    ])
    const note = makeForegroundNote('note' as UID, { indentLevel: 0 })
    resetForegroundTree([source, target, note])

    const drop = request(
      [tab, note],
      DropType.WINDOW,
      target.uid,
      DropPosition.MID,
    )

    expect(drop.sourceType).toBe(DragType.TAB)
    expect(isValidDropTarget({ ...drop, copy: false })).toBe(true)
    expect(resolveDropCommand(drop)).toMatchObject({
      itemUids: [tab.uid, note.uid],
      targetIndex: 0,
      targetWindowUid: target.uid,
    })
  })

  it('places a note beside a window at the top level', () => {
    const first = makeForegroundWindow('first' as UID)
    const second = makeForegroundWindow('second' as UID)
    const note = makeForegroundNote('note' as UID, { indentLevel: 0 })
    resetForegroundTree([first, second, note])

    const drop = request([note], DropType.WINDOW, first.uid, DropPosition.BELOW)

    expect(isValidDropTarget({ ...drop, copy: false })).toBe(true)
    expect(resolveDropCommand(drop)).toMatchObject({
      itemUids: [note.uid],
      targetIndex: 1,
      targetWindowUid: undefined,
    })
  })

  it('has no drop type for windows mixed with tabs', () => {
    const tab = makeForegroundTab('tab' as UID)
    const source = makeForegroundWindow('source' as UID, [tab])
    const window = makeForegroundWindow('window' as UID)
    resetForegroundTree([source, window])

    expect(getEffectiveDragType([window, tab])).toBeNull()
  })

  it('rejects windows placed onto a tab', () => {
    const tab = makeForegroundTab('tab' as UID)
    const target = makeForegroundWindow('target' as UID, [tab])
    const window = makeForegroundWindow('window' as UID)
    resetForegroundTree([target, window])

    const drop = request([window], DropType.TAB, tab.uid, DropPosition.BELOW)

    expect(isValidDropTarget({ ...drop, copy: false })).toBe(false)
    expect(resolveDropCommand(drop)).toBeNull()
  })

  it('rejects tabs placed onto a note outside every window', () => {
    const tab = makeForegroundTab('tab' as UID)
    const window = makeForegroundWindow('window' as UID, [tab])
    const note = makeForegroundNote('note' as UID, { indentLevel: 0 })
    resetForegroundTree([window, note])

    const drop = request([tab], DropType.NOTE, note.uid, DropPosition.BELOW)

    expect(isValidDropTarget({ ...drop, copy: false })).toBe(false)
  })

  it('lets a copy land on its own source but not a move', () => {
    const tab = makeForegroundTab('tab' as UID)
    const window = makeForegroundWindow('window' as UID, [tab])
    resetForegroundTree([window])

    const drop = request([tab], DropType.TAB, tab.uid, DropPosition.BELOW)

    expect(isValidDropTarget({ ...drop, copy: false })).toBe(false)
    expect(isValidDropTarget({ ...drop, copy: true })).toBe(true)
  })

  it('rejects moving an open tab into a private window but allows a copy', () => {
    const tab = makeForegroundTab('tab' as UID, { state: State.OPEN })
    const normal = makeForegroundWindow('normal' as UID, [tab])
    const privateWindow = makeForegroundWindow('private' as UID, [], {
      incognito: true,
    })
    resetForegroundTree([normal, privateWindow])

    const drop = request(
      [tab],
      DropType.WINDOW,
      privateWindow.uid,
      DropPosition.MID,
    )

    expect(isValidDropTarget({ ...drop, copy: false })).toBe(false)
    expect(isValidDropTarget({ ...drop, copy: true })).toBe(true)
  })

  it('rejects an unpinned tab placed above a pinned tab', () => {
    const pinned = makeForegroundTab('pinned' as UID, { pinned: true })
    const unpinned = makeForegroundTab('unpinned' as UID)
    const window = makeForegroundWindow('window' as UID, [pinned, unpinned])
    resetForegroundTree([window])

    const drop = request(
      [unpinned],
      DropType.TAB,
      pinned.uid,
      DropPosition.ABOVE,
    )

    expect(isValidDropTarget({ ...drop, copy: false })).toBe(false)
  })

  it('has no child position on a separator', () => {
    const tab = makeForegroundTab('tab' as UID)
    const separator = makeForegroundSeparator('separator' as UID)
    const window = makeForegroundWindow('window' as UID, [tab, separator])
    resetForegroundTree([window])

    expect(
      resolveDropCommand(
        request([tab], DropType.SEPARATOR, separator.uid, DropPosition.MID),
      ),
    ).toBeNull()
  })

  it('places tabs at the end of the last window at the tree end', () => {
    const tab = makeForegroundTab('tab' as UID)
    const first = makeForegroundWindow('first' as UID, [tab])
    const last = makeForegroundWindow('last' as UID, [
      makeForegroundTab('existing' as UID),
    ])
    resetForegroundTree([first, last])

    expect(
      resolveDropCommand(
        request(
          [tab],
          DropType.TREE_END,
          'tree-end' as UID,
          DropPosition.BELOW,
        ),
      ),
    ).toMatchObject({ targetIndex: 1, targetWindowUid: last.uid })
  })
})
