<script setup lang="ts">
import { SessionTree } from '@/services/foreground-tree'
import { formatNumber, i18n } from '@/services/i18n'
import {
  createTreeItemTally,
  formatStateBreakdown,
  tallyTreeItem,
} from '@/services/tree-utils'
import { TreeItemType, type TreeItem } from '@/types/session-tree'
import { computed, toRaw } from 'vue'

/*
 * Tallies every tab in the tree by session state.
 *
 * Its own component so that a tab changing state re-renders this bar only.
 */
const treeComposition = computed(() => {
  void SessionTree.revision.value
  const tally = createTreeItemTally()

  for (const item of toRaw(SessionTree.reactiveItems.value) as TreeItem[]) {
    if (item.type !== TreeItemType.WINDOW) continue
    for (const child of item.children) tallyTreeItem(tally, child)
  }

  // Summed from the three drawn states, so the number
  // always matches what the bar beside it accounts for.
  const breakdown = formatStateBreakdown(tally)
  return {
    open: tally.open,
    unloaded: tally.unloaded,
    saved: tally.saved,
    total: tally.open + tally.unloaded + tally.saved,
    title: breakdown || i18n.t('noTabs'),
  }
})
</script>

<template>
  <div class="session-root-meta">
    <span
      class="session-root-composition"
      role="img"
      :aria-label="treeComposition.title"
    >
      <i
        v-if="treeComposition.open"
        class="session-root-composition-open"
        :style="{ flexGrow: treeComposition.open }"
      ></i>
      <i
        v-if="treeComposition.unloaded"
        class="session-root-composition-unloaded"
        :style="{ flexGrow: treeComposition.unloaded }"
      ></i>
      <i
        v-if="treeComposition.saved"
        class="session-root-composition-saved"
        :style="{ flexGrow: treeComposition.saved }"
      ></i>
    </span>
    <span class="session-root-count">{{
      formatNumber(treeComposition.total, { useGrouping: false })
    }}</span>
  </div>
</template>

<style scoped>
.session-root-meta {
  align-items: center;
  display: flex;
  gap: 7px;
  margin-inline-start: auto;
}

.session-root-composition {
  background: rgba(255, 255, 255, 0.06);
  border-radius: 2px;
  display: flex;
  gap: 1px;
  height: 3px;
  overflow: hidden;
  width: 56px;
}

.session-root-composition-open {
  background: var(--state-live);
}

.session-root-composition-unloaded {
  background: color-mix(in srgb, var(--state-live) 45%, transparent);
}

.session-root-composition-saved {
  background: color-mix(in srgb, var(--state-rest) 62%, transparent);
}

.session-root-count {
  color: var(--list-item-discarded-foreground);
  font-family: var(--font-mono);
  font-size: var(--font-size-2xs);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  min-width: 17px;
  text-align: end;
}
</style>
