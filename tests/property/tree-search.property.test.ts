import { Tree } from '@/services/background-tree'
import { createTreeSearchQuery, searchTree } from '@/services/tree-search'
import { isSeparator, isWindow, walkTreeItems } from '@/services/tree-utils'
import type { TreeItem } from '@/types/session-tree'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { resetTree } from '../helpers/tree-fixtures'
import { expectTreeInvariants } from '../helpers/tree-invariants'
import {
  materializeTree,
  richTreeSpecArbitrary,
} from './background-tree-generators'

const PROPERTY_RUNS = 100

describe('tree search properties', () => {
  it('reaches every searchable item once, with ancestors matching its parents', () => {
    fc.assert(
      fc.property(richTreeSpecArbitrary, (spec) => {
        resetTree()
        materializeTree(spec)
        expectTreeInvariants()

        const topLevel = Tree.Items as TreeItem[]
        const byUid = new Map<UID, TreeItem>()
        walkTreeItems(topLevel, (item) => byUid.set(item.uid, item))
        const parentOf = (item: TreeItem) =>
          byUid.get(
            (item.parentUid ??
              (isWindow(item) ? undefined : item.windowUid)) as UID,
          )

        // Each type filter lists all items of that type.
        const matches = (['tabs', 'windows', 'notes'] as const).flatMap(
          (type) =>
            searchTree(topLevel, createTreeSearchQuery('', { type })).matches,
        )

        expect(matches.map((match) => match.item.uid).sort()).toEqual(
          [...byUid.values()]
            .filter((item) => !isSeparator(item))
            .map((item) => item.uid)
            .sort(),
        )
        for (const { item, ancestors } of matches) {
          const expected: UID[] = []
          for (let p = parentOf(item); p; p = parentOf(p)) {
            expected.unshift(p.uid)
          }
          expect(ancestors.map((ancestor) => ancestor.uid)).toEqual(expected)
        }
      }),
      { numRuns: PROPERTY_RUNS },
    )
  })
})
