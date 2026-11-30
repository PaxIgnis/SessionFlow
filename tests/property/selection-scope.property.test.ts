import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { Tree } from '@/services/background-tree'
import { collectDraggedItemsWithIncludedChildren } from '@/services/drag-and-drop-actions'
import { SessionTree } from '@/services/foreground-tree'
import {
  collectContextMenuActionItems,
  getLogicalTreeOrder,
  withActionItemsCache,
  type ContextMenuDescendantScope,
} from '@/services/selection-actions'
import { SelectionType, TreeItem, TreeItemType } from '@/types/session-tree'
import { resetTree } from '../helpers/tree-fixtures'
import {
  materializeTree,
  richTreeSpecArbitrary,
} from './background-tree-generators'

const PROPERTY_RUNS = 100

/*
 * References: the implementations before they were rewritten to use uid
 * indexes and sets. They searched each item's list, and the selection, once
 * per selected item, which made "always" scopes quadratic.
 */
function referenceActionItems(
  items: readonly TreeItem[],
  scope: ContextMenuDescendantScope,
): TreeItem[] {
  const logicalItems = getLogicalTreeOrder()
  const currentByUid = new Map(logicalItems.map((item) => [item.uid, item]))
  const includedUids = new Set<UID>()
  for (const selectedItem of items) {
    const item = currentByUid.get(selectedItem.uid) ?? selectedItem
    includedUids.add(item.uid)
    if (item.type === TreeItemType.WINDOW) {
      item.children.forEach((child) => includedUids.add(child.uid))
      continue
    }
    if (scope === 'never' || (scope === 'collapsed' && !item.collapsed)) {
      continue
    }
    const containingItems = item.windowUid
      ? (SessionTree.windowsByUid.get(item.windowUid)?.children ?? [])
      : (SessionTree.reactiveItems.value as TreeItem[])
    const itemIndex = containingItems.findIndex(
      (candidate) => candidate.uid === item.uid,
    )
    if (itemIndex === -1) continue
    const itemIndent = item.indentLevel ?? 0
    for (let index = itemIndex + 1; index < containingItems.length; index++) {
      const candidate = containingItems[index]
      if ((candidate.indentLevel ?? 0) <= itemIndent) break
      includedUids.add(candidate.uid)
      if (candidate.type === TreeItemType.WINDOW) {
        candidate.children.forEach((child) => includedUids.add(child.uid))
      }
    }
  }
  return logicalItems.filter((item) => includedUids.has(item.uid))
}

function referenceDraggedItems(
  items: TreeItem[],
  scope: 'always' | 'collapsed',
): TreeItem[] {
  const additionalItems: TreeItem[] = []
  for (const item of items) {
    if (item.type !== TreeItemType.TAB) continue
    const shouldInclude =
      item.isParent &&
      (scope === 'always' || (item.collapsed && scope === 'collapsed'))
    if (!shouldInclude) continue
    const window = SessionTree.windowsByUid.get(item.windowUid)
    if (!window) continue
    const parentIndex = window.children.findIndex(
      (child) => child.uid === item.uid,
    )
    if (parentIndex === -1) continue
    const parentIndent = item.indentLevel ?? 1
    for (let i = parentIndex + 1; i < window.children.length; i++) {
      const child = window.children[i]
      if ((child.indentLevel ?? 0) <= parentIndent) break
      if (
        !items.some((existing) => existing.uid === child.uid) &&
        !additionalItems.some((existing) => existing.uid === child.uid)
      ) {
        additionalItems.push(child)
      }
    }
  }
  return items.concat(additionalItems)
}

const uids = (items: readonly TreeItem[]) => items.map((item) => item.uid)

const scenarioArbitrary = fc.record({
  spec: richTreeSpecArbitrary,
  picks: fc.array(fc.boolean(), { maxLength: 60 }),
  scope: fc.constantFrom<ContextMenuDescendantScope>(
    'never',
    'collapsed',
    'always',
  ),
})

describe('selection scope properties', () => {
  it('collects the same action items as searching for each selected item', () => {
    fc.assert(
      fc.property(scenarioArbitrary, ({ spec, picks, scope }) => {
        resetTree()
        materializeTree(spec)
        SessionTree.replaceSessionTree(structuredClone(Tree.Items))
        const selected = getLogicalTreeOrder().filter((_, i) => picks[i])

        const expected = uids(referenceActionItems(selected, scope))
        expect(uids(collectContextMenuActionItems(selected, scope))).toEqual(
          expected,
        )
        // A menu build reuses the result; it must not change it.
        withActionItemsCache(() => {
          collectContextMenuActionItems(selected, scope)
          expect(uids(collectContextMenuActionItems(selected, scope))).toEqual(
            expected,
          )
        })
      }),
      { numRuns: PROPERTY_RUNS },
    )
  })

  it('collects the same dragged items as searching for each dragged tab', () => {
    fc.assert(
      fc.property(scenarioArbitrary, ({ spec, picks, scope }) => {
        resetTree()
        materializeTree(spec)
        SessionTree.replaceSessionTree(structuredClone(Tree.Items))
        const dragged = getLogicalTreeOrder().filter(
          (item, i) => picks[i] && item.type === TreeItemType.TAB,
        )
        if (scope === 'never') return

        expect(
          uids(
            collectDraggedItemsWithIncludedChildren(
              dragged,
              SelectionType.TAB,
              scope,
              SessionTree.windowsByUid,
            ),
          ),
        ).toEqual(uids(referenceDraggedItems(dragged, scope)))
      }),
      { numRuns: PROPERTY_RUNS },
    )
  })
})
