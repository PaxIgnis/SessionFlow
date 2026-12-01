import { SessionTree } from '@/services/foreground-tree'
import {
  buildDescendantSummaries,
  buildSessionIndentGuideStates,
  createDescendantSummaryStabilizer,
  createIndentGuideStateStabilizer,
  syncRowStateStore,
  type TreeItemDescendantSummary,
} from '@/services/session-tree-rows'
import type { TreeItemIndentGuideState } from '@/services/tree-utils'
import type { TreeItem } from '@/types/session-tree'
import { shallowReactive, toRaw, watchEffect } from 'vue'

export interface SessionRowStateStores {
  indentGuideStates: ReadonlyMap<UID, TreeItemIndentGuideState>
  descendantSummaries: ReadonlyMap<UID, TreeItemDescendantSummary>
}

/**
 * Keeps per-row indent guides and descendant summaries for the session tree in
 * keyed stores that each row reads its own entry from. Passing them as props
 * meant every tab state change rebuilt both maps and re-rendered the session
 * tree, diffing every row. The stabilizers reuse unchanged entries, so only
 * the rows a change affects update.
 *
 * Call inside a component setup or effect scope; the watchers stop with it.
 */
export function useSessionRowStateStores(): SessionRowStateStores {
  const indentGuideStates = shallowReactive(
    new Map<UID, TreeItemIndentGuideState>(),
  )
  const descendantSummaries = shallowReactive(
    new Map<UID, TreeItemDescendantSummary>(),
  )
  const stabilizeIndentGuideStates = createIndentGuideStateStabilizer()
  const stabilizeDescendantSummaries = createDescendantSummaryStabilizer()

  // Both scans read raw items and follow the tree revision: tracking every
  // item through the proxies cost more than the scans, which re-ran on each
  // collapse or expand of a large window anyway.
  watchEffect(() => {
    void SessionTree.revision.value
    syncRowStateStore(
      indentGuideStates,
      stabilizeIndentGuideStates(
        buildSessionIndentGuideStates(
          toRaw(SessionTree.reactiveItems.value) as TreeItem[],
        ),
      ),
    )
  })
  watchEffect(() => {
    void SessionTree.revision.value
    syncRowStateStore(
      descendantSummaries,
      stabilizeDescendantSummaries(
        buildDescendantSummaries(
          toRaw(SessionTree.reactiveItems.value) as TreeItem[],
          SessionTree.windowsByUid,
        ),
      ),
    )
  })

  return { indentGuideStates, descendantSummaries }
}
