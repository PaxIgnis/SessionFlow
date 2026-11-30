import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRaw } from 'vue'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { DragAndDrop } from '@/services/drag-and-drop'
import { SessionTree } from '@/services/foreground-tree'
import { Settings } from '@/services/settings'
import { DragType, type Tab } from '@/types/session-tree'
import {
  createFakeDragEvent,
  createFakeDragTarget,
  installFakeDocument,
  type FakeDragTarget,
} from '../helpers/fake-dom'
import {
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../helpers/foreground-tree-fixtures'

vi.mock('@/services/foreground-messages', () => ({}))

/*
 * Firefox sends a drag event for every mouse move. Each one re-validated the
 * drop target, which scans the dragged items and the whole tree, and rewrote
 * the row's marker classes, which makes Firefox restyle before its next hit
 * test. On a 10k-item tree a fast mouse outran that work, and the markers
 * trailed the pointer for seconds. Repeated events over the same row and zone
 * now reuse the result and leave the row's classes alone.
 */
describe('repeated dragover events', () => {
  let restoreDocument: () => void

  beforeEach(() => {
    restoreDocument = installFakeDocument()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
    resetForegroundTree([
      makeForegroundWindow('window-1' as UID, [
        makeForegroundTab('dragged' as UID),
        makeForegroundTab('target' as UID),
      ]),
    ])
    DragAndDrop.start({
      dragType: DragType.TAB,
      items: [SessionTree.tabsByUid.get('dragged' as UID)!],
    })
  })

  afterEach(() => {
    DragAndDrop.onDragEnd({} as DragEvent)
    restoreDocument()
  })

  /** Counts class changes, which are what make Firefox restyle. */
  function countClassWrites(target: FakeDragTarget): () => number {
    let writes = 0
    const { add, remove } = target.classList
    target.classList.add = (...names) => {
      writes += 1
      add(...names)
    }
    target.classList.remove = (...names) => {
      writes += 1
      remove(...names)
    }
    return () => writes
  }

  it('leaves the row alone while the pointer stays in the same zone', () => {
    const target = createFakeDragTarget({ id: 'target' as UID, type: 'tab' })
    const writes = countClassWrites(target)

    DragAndDrop.onDragMove(createFakeDragEvent({ target, yRatio: 0.1 }))
    const afterFirst = writes()
    for (const yRatio of [0.12, 0.15, 0.2, 0.1]) {
      const event = createFakeDragEvent({ target, yRatio })
      DragAndDrop.onDragMove(event)
      expect(event.dataTransfer?.dropEffect).toBe('move')
    }

    expect(afterFirst).toBeGreaterThan(0)
    expect(writes()).toBe(afterFirst)
    expect(target.classList.contains('drag-over-above')).toBe(true)
  })

  it('updates the marker when the pointer moves to another zone', () => {
    const target = createFakeDragTarget({ id: 'target' as UID, type: 'tab' })

    DragAndDrop.onDragMove(createFakeDragEvent({ target, yRatio: 0.1 }))
    DragAndDrop.onDragMove(createFakeDragEvent({ target, yRatio: 0.9 }))

    expect(target.classList.contains('drag-over-above')).toBe(false)
    expect(target.classList.contains('drag-over-below')).toBe(true)
  })

  it('validates again after the tree changes', () => {
    const target = createFakeDragTarget({ id: 'target' as UID, type: 'tab' })
    DragAndDrop.onDragMove(createFakeDragEvent({ target, yRatio: 0.5 }))
    expect(DragAndDrop.dragState.isValidDropTarget).toBe(true)

    const tab = toRaw(SessionTree.tabsByUid.get('target' as UID)) as Tab
    SessionTree.applyDelta({
      op: 'tabRemoved',
      windowUid: tab.windowUid,
      tabUid: tab.uid,
    })
    DragAndDrop.onDragMove(createFakeDragEvent({ target, yRatio: 0.5 }))

    expect(DragAndDrop.dragState.isValidDropTarget).toBe(false)
  })

  it('validates again when the copy modifier changes', () => {
    Settings.values.enableCopyOnDragAndDrop = true
    const ownRow = createFakeDragTarget({ id: 'dragged' as UID, type: 'tab' })

    DragAndDrop.onDragMove(createFakeDragEvent({ target: ownRow, yRatio: 0.5 }))
    expect(DragAndDrop.dragState.isValidDropTarget).toBe(false)

    const copy = createFakeDragEvent({
      target: ownRow,
      yRatio: 0.5,
      altKey: true,
    })
    DragAndDrop.onDragMove(copy)
    expect(DragAndDrop.dragState.isValidDropTarget).toBe(true)
    expect(copy.dataTransfer?.dropEffect).toBe('copy')
  })
})
