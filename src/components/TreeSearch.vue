<script lang="ts" setup>
import { formatNumber, i18n } from '@/services/i18n'
import type { TreeSearchState, TreeSearchType } from '@/services/tree-search'
import {
  closeTreeSearch,
  treeSearchResults,
  treeSearchVisible,
  TreeSearchView,
  updateTreeSearch,
} from '@/services/tree-search-view'
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const INPUT_DELAY_MS = 100

const TYPE_FILTERS: { value: TreeSearchType; label: string }[] = [
  { value: 'all', label: i18n.t('searchAllTypes') },
  { value: 'tabs', label: i18n.t('tabsLabel') },
  { value: 'windows', label: i18n.t('windows') },
  { value: 'notes', label: i18n.t('notes') },
]
const STATE_FILTERS: { value: TreeSearchState; label: string }[] = [
  { value: 'any', label: i18n.t('searchAnyState') },
  { value: 'open', label: i18n.t('openState') },
  { value: 'saved', label: i18n.t('saved') },
]

const inputText = ref(TreeSearchView.text)
const inputRef = ref<HTMLInputElement | null>(null)
let inputTimer: ReturnType<typeof setTimeout> | undefined

function onInput() {
  openResults()
  clearTimeout(inputTimer)
  inputTimer = setTimeout(applyInput, INPUT_DELAY_MS)
}

function applyInput() {
  clearTimeout(inputTimer)
  updateTreeSearch({ text: inputText.value })
}

function openResults() {
  TreeSearchView.open = true
}

function setFilter(changes: Parameters<typeof updateTreeSearch>[0]) {
  openResults()
  // Includes text typed so recently that it was not applied yet.
  updateTreeSearch({ text: inputText.value, ...changes })
}

async function goToResults(event: KeyboardEvent) {
  if (event.isComposing) return
  openResults()
  applyInput()
  await nextTick()
  document.querySelector<HTMLElement>('[data-search-result-uid]')?.focus()
}

function focusInput() {
  inputRef.value?.focus()
  inputRef.value?.select()
}

onMounted(focusInput)
watch(() => TreeSearchView.focusRequest, focusInput)
onBeforeUnmount(() => clearTimeout(inputTimer))
</script>

<template>
  <div
    class="tree-search"
    role="search"
    @click.stop
    @contextmenu.stop
    @keydown.esc.prevent.stop="closeTreeSearch"
  >
    <div class="tree-search-bar">
      <input
        ref="inputRef"
        v-model="inputText"
        type="text"
        class="tree-search-input"
        autocomplete="off"
        spellcheck="false"
        :placeholder="i18n.t('searchTree')"
        :aria-label="i18n.t('searchTree')"
        @focus="openResults"
        @click="openResults"
        @input="onInput"
        @keydown.enter.prevent="goToResults"
        @keydown.down.exact.prevent="goToResults"
      />
      <button
        type="button"
        class="tree-search-close"
        :aria-label="i18n.t('closeSearch')"
        :title="i18n.t('closeSearch')"
        @click="closeTreeSearch"
      >
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
    <div class="tree-search-filters">
      <div
        class="tree-search-filter-group"
        role="group"
        :aria-label="i18n.t('searchFilterType')"
      >
        <button
          v-for="{ value, label } in TYPE_FILTERS"
          :key="value"
          type="button"
          class="tree-search-filter"
          :data-search-type="value"
          :aria-pressed="TreeSearchView.type === value"
          @click="setFilter({ type: value })"
        >
          {{ label }}
          <span
            v-if="treeSearchVisible"
            class="tree-search-filter-count"
            >{{ formatNumber(treeSearchResults.counts[value]) }}</span
          >
        </button>
      </div>
      <div
        class="tree-search-filter-group"
        role="group"
        :aria-label="i18n.t('searchFilterState')"
      >
        <button
          v-for="{ value, label } in STATE_FILTERS"
          :key="value"
          type="button"
          class="tree-search-filter"
          :data-search-state="value"
          :aria-pressed="TreeSearchView.state === value"
          @click="setFilter({ state: value })"
        >
          {{ label }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tree-search {
  border-bottom: 1px solid var(--tree-edge);
  flex: 0 0 auto;
  font-family: var(--font-family-session-tree);
}

.tree-search-bar {
  align-items: center;
  box-sizing: border-box;
  display: flex;
  height: 34px;
  padding: 0 8px;
  position: relative;
}

.tree-search-input {
  background: var(--list-item-hover-background);
  border: 1px solid var(--tree-edge);
  border-radius: 4px;
  box-sizing: border-box;
  color: var(--list-item-open-foreground);
  flex: 1 1 auto;
  font-family: inherit;
  font-size: var(--font-size-xs);
  height: 24px;
  min-width: 0;
  padding: 0 26px 0 8px;
  text-overflow: ellipsis;
}

.tree-search-input::placeholder {
  color: var(--list-item-discarded-foreground);
  opacity: 1;
}

.tree-search-input:focus {
  border-color: var(--state-live);
  outline: none;
}

.tree-search-close {
  align-items: center;
  background: transparent;
  border: 0;
  border-radius: 4px;
  color: var(--list-item-discarded-foreground);
  cursor: pointer;
  display: flex;
  height: 20px;
  justify-content: center;
  padding: 0;
  position: absolute;
  right: 11px;
  width: 20px;
}

.tree-search-close:hover {
  color: var(--list-item-active-foreground);
}

.tree-search svg {
  fill: none;
  height: 14px;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.6;
  width: 14px;
}

.tree-search-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 3px 10px;
  justify-content: space-between;
  padding: 0 8px 5px;
}

.tree-search-filter-group {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
}

.tree-search-filter {
  background: transparent;
  border: 0;
  border-radius: 4px;
  color: var(--list-item-discarded-foreground);
  cursor: pointer;
  font-family: inherit;
  font-size: var(--font-size-2xs);
  padding: 2px 5px;
  white-space: nowrap;
}

.tree-search-filter:hover {
  background: var(--list-item-hover-background);
  color: var(--list-item-active-foreground);
}

.tree-search-filter[aria-pressed='true'] {
  background: var(--list-item-selected-background);
  color: var(--state-live);
}

.tree-search-filter-count {
  opacity: 0.75;
}

.tree-search-filter:focus-visible,
.tree-search-close:focus-visible {
  outline: 2px solid var(--state-live);
  outline-offset: -2px;
}
</style>
