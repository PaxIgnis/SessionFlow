<script lang="ts" setup>
import TextSegments from '@/components/TextSegments.vue'
import {
  type FaviconService,
  firefoxInternalPageIconStyle,
  isFirefoxInternalPageIcon,
  onFaviconError,
} from '@/services/favicons'
import { SessionTree } from '@/services/foreground-tree'
import { formatNumber, i18n } from '@/services/i18n'
import { searchTree, type TreeSearchMatch } from '@/services/tree-search'
import { selectKeyboardItem } from '@/services/tree-keyboard'
import {
  closeTreeSearch,
  describeSearchResult,
  revealSearchMatch,
  SEARCH_RESULTS_CHUNK,
  setTreeSearchText,
  treeSearchQuery,
  treeSearchVisible,
  TreeSearchView,
} from '@/services/tree-search-view'
import { isNote, isTab, isWindow } from '@/services/tree-utils'
import { State, type Tab, type TreeItem } from '@/types/session-tree'
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  toRaw,
  watch,
} from 'vue'

const props = defineProps<{ faviconService: FaviconService }>()
const emit = defineEmits<{ reveal: [] }>()

const INPUT_DELAY_MS = 100
const LOAD_MORE_DISTANCE_PX = 400

const inputText = ref(TreeSearchView.text)
const inputRef = ref<HTMLInputElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
let inputTimer: ReturnType<typeof setTimeout> | undefined
let revealing = false

// Reads raw items and depends on the revision, like the tree's own row list.
// Only read while results are shown, so a hidden search costs nothing.
const matches = computed(() => {
  void SessionTree.revision.value
  return searchTree(
    toRaw(SessionTree.reactiveItems.value) as TreeItem[],
    treeSearchQuery.value,
  ).matches
})
const rows = computed(() =>
  matches.value.slice(0, TreeSearchView.shownCount).map((match) => ({
    match,
    ...describeSearchResult(match, treeSearchQuery.value),
  })),
)

function onInput() {
  TreeSearchView.open = true
  clearTimeout(inputTimer)
  inputTimer = setTimeout(applyInput, INPUT_DELAY_MS)
}

function applyInput() {
  clearTimeout(inputTimer)
  setTreeSearchText(inputText.value)
}

function openResults() {
  TreeSearchView.open = true
}

function focusInput() {
  inputRef.value?.focus()
  inputRef.value?.select()
}

function onScroll() {
  const panel = panelRef.value
  if (!panel) return
  TreeSearchView.scrollTop = panel.scrollTop
  if (
    panel.scrollTop + panel.clientHeight >
      panel.scrollHeight - LOAD_MORE_DISTANCE_PX &&
    TreeSearchView.shownCount < matches.value.length
  ) {
    TreeSearchView.shownCount += SEARCH_RESULTS_CHUNK
  }
}

async function reveal(match: TreeSearchMatch) {
  if (revealing) return
  revealing = true
  try {
    emit('reveal')
    const item = await revealSearchMatch(match)
    if (item) selectKeyboardItem(item)
  } catch (error) {
    console.error('Failed to show the search result in the tree:', error)
  } finally {
    revealing = false
  }
}

function favicon(tab: Tab): string {
  return props.faviconService.getFavicon(
    tab.url,
    SessionTree.windowsByUid.get(tab.windowUid)?.incognito === true,
  )
}

// A new search starts at the top; returning to one restores its position.
watch([treeSearchVisible, () => TreeSearchView.text], async () => {
  await nextTick()
  if (!panelRef.value) return
  panelRef.value.scrollTop = TreeSearchView.scrollTop
  // Tab may have reached the tree just before the results covered it.
  if (document.activeElement?.closest('.sessiontree-content')) {
    inputRef.value?.focus()
  }
})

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
        @keydown.enter="applyInput"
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

    <div
      v-if="treeSearchVisible"
      ref="panelRef"
      class="tree-search-panel"
      @scroll.passive="onScroll"
    >
      <div
        class="tree-search-count"
        role="status"
      >
        {{
          matches.length === 0
            ? i18n.t('noSearchResults')
            : i18n.t('countSearchResult', matches.length, [
                formatNumber(matches.length),
              ])
        }}
      </div>
      <ul class="tree-search-results">
        <li
          v-for="{ match, label, title, location, details } in rows"
          :key="match.item.uid"
        >
          <button
            type="button"
            class="tree-search-result"
            :data-search-result-uid="match.item.uid"
            @click="reveal(match)"
          >
            <span
              class="tree-search-result-icon"
              aria-hidden="true"
            >
              <template v-if="isTab(match.item)">
                <span
                  v-if="isFirefoxInternalPageIcon(favicon(match.item))"
                  class="tree-item-firefox-internal-page-icon"
                  :style="firefoxInternalPageIconStyle(favicon(match.item))"
                ></span>
                <img
                  v-else
                  :src="favicon(match.item)"
                  alt=""
                  @error="onFaviconError"
                />
              </template>
              <svg
                v-else-if="isWindow(match.item)"
                viewBox="0 0 24 24"
              >
                <path d="M3.5 4.5h17v15h-17zM3.5 8.5h17" />
              </svg>
              <svg
                v-else
                viewBox="0 0 24 24"
              >
                <path d="M5 3.5h9l4 4V20.5H5zM14 3.5v4h4" />
              </svg>
            </span>
            <span class="tree-search-result-text">
              <span
                class="tree-search-result-title"
                :class="{
                  'tree-search-result-note': isNote(match.item),
                  'tree-search-result-saved':
                    !isNote(match.item) && match.item.state === State.SAVED,
                }"
              >
                <template v-if="label.length > 0">
                  <TextSegments
                    class="tree-item-custom-label"
                    :segments="label"
                  />
                  ~
                </template>
                <TextSegments :segments="title" />
              </span>
              <span
                v-for="detail in details"
                :key="detail.field"
                class="tree-search-result-detail"
              >
                <template v-if="detail.field === 'tabGroup'">
                  {{ i18n.t('tabGroup') }}
                </template>
                <template v-else-if="detail.field === 'container'">
                  {{ i18n.t('container') }}
                </template>
                <TextSegments :segments="detail.segments" />
              </span>
              <span
                v-if="location"
                class="tree-search-result-location"
                :title="location"
                >{{ location }}</span
              >
            </span>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.tree-search {
  flex: 0 0 auto;
  font-family: var(--font-family-session-tree);
}

.tree-search-bar {
  align-items: center;
  border-bottom: 1px solid var(--tree-edge);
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

/* Covers the tree between the search box and the toolbar. The tree stays
   rendered underneath, so leaving the results does not rebuild its rows. */
.tree-search-panel {
  background: var(--tree-background);
  bottom: 34px;
  left: 0;
  overflow-x: hidden;
  overflow-y: auto;
  position: absolute;
  right: 0;
  top: 34px;
  z-index: 28;
}

.tree-search-count {
  color: var(--list-item-discarded-foreground);
  font-size: var(--font-size-2xs);
  padding: 6px 10px 4px;
}

.tree-search-results {
  list-style: none;
  margin: 0;
  padding: 0 4px 8px;
}

.tree-search-result {
  align-items: flex-start;
  background: transparent;
  border: 0;
  border-radius: 4px;
  color: var(--list-item-open-foreground);
  cursor: pointer;
  display: flex;
  font-family: inherit;
  font-size: var(--font-size-xs);
  gap: 7px;
  padding: 4px 6px;
  text-align: start;
  width: 100%;
}

.tree-search-result:hover {
  background: var(--list-item-hover-background);
}

.tree-search-result:focus-visible,
.tree-search-close:focus-visible {
  outline: 2px solid var(--state-live);
  outline-offset: -2px;
}

.tree-search-result-icon {
  color: var(--list-item-discarded-foreground);
  display: flex;
  flex: 0 0 14px;
  height: 14px;
  margin-top: 1px;
}

.tree-search-result-icon > img,
.tree-search-result-icon > span {
  height: 14px;
  width: 14px;
}

.tree-search-result-text {
  flex: 1 1 auto;
  min-width: 0;
}

.tree-search-result-title,
.tree-search-result-detail,
.tree-search-result-location {
  display: block;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tree-search-result-saved {
  color: var(--list-item-saved-foreground);
}

.tree-search-result-note {
  color: var(--note-text-foreground);
}

.tree-search-result-detail,
.tree-search-result-location {
  color: var(--list-item-discarded-foreground);
  font-size: var(--font-size-2xs);
}
</style>
