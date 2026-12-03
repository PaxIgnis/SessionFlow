import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { DragAndDrop } from '@/services/drag-and-drop'
import { SessionTree } from '@/services/foreground-tree'
import { Settings } from '@/services/settings'
import { DragType, type TreeItem } from '@/types/session-tree'
import {
  createFakeDragEvent,
  createFakeDragTarget,
  installFakeDocument,
} from '../helpers/fake-dom'
import {
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../helpers/foreground-tree-fixtures'

const moveTreeItems = vi.hoisted(() => vi.fn())

vi.mock('@/services/foreground-messages', () => ({
  importExternalUrls: vi.fn(),
  moveFirefoxNativeTabs: vi.fn(),
  moveTabs: vi.fn(),
  moveTreeItems,
  moveWindows: vi.fn(),
}))

/*
 * Dropping onto an item that is part of the drag showed a valid drop marker,
 * but the move changed nothing, because the target moves with the drag. Only
 * the top-level dragged items were rejected; a dragged child (selected, or
 * included with its parent) was treated as a descendant drop. Descendant
 * drops now only target descendants that are left out of the drag.
 */
describe('dropping onto an item that is part of the drag', () => {
  let restoreDocument: () => void

  beforeEach(() => {
    restoreDocument = installFakeDocument()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
    moveTreeItems.mockClear()
    // A > B > C, each the child of the one before, then D at the top.
    const a = makeForegroundTab('a' as UID, { indentLevel: 1, isParent: true })
    const b = makeForegroundTab('b' as UID, {
      indentLevel: 2,
      parentUid: a.uid,
      isParent: true,
    })
    const c = makeForegroundTab('c' as UID, {
      indentLevel: 3,
      parentUid: b.uid,
    })
    const d = makeForegroundTab('d' as UID, { indentLevel: 1 })
    resetForegroundTree([makeForegroundWindow('w' as UID, [a, b, c, d])])
  })

  afterEach(() => {
    DragAndDrop.onDragEnd({} as DragEvent)
    restoreDocument()
  })

  function drag(uids: string[]): void {
    DragAndDrop.start({
      dragType: DragType.TAB,
      items: uids.map(
        (uid) => SessionTree.tabsByUid.get(uid as UID)!,
      ) as TreeItem[],
    })
  }

  function dropOn(uid: string, yRatio: number): boolean {
    const target = createFakeDragTarget({ id: uid as UID, type: 'tab' })
    DragAndDrop.onDragMove(createFakeDragEvent({ target, yRatio }))
    const valid = DragAndDrop.dragState.isValidDropTarget
    DragAndDrop.onDrop(createFakeDragEvent({ target, yRatio }))
    return valid
  }

  it.each([0.1, 0.5, 0.9])(
    'rejects a selected child of another selected item (position %s)',
    (yRatio) => {
      drag(['a', 'b', 'c'])

      expect(dropOn('c', yRatio)).toBe(false)
      expect(moveTreeItems).not.toHaveBeenCalled()
    },
  )

  it('rejects a child included in the drag with its parent', () => {
    Settings.values.includeChildrenOfSelectedItems = 'always'
    drag(['b', 'c'])

    expect(dropOn('c', 0.9)).toBe(false)
    expect(moveTreeItems).not.toHaveBeenCalled()
  })

  it('still allows dropping onto a descendant left out of the drag', () => {
    // The default includes children of collapsed items only; B is expanded.
    drag(['b'])

    expect(dropOn('c', 0.9)).toBe(true)
    expect(moveTreeItems).toHaveBeenCalledOnce()
  })
})
