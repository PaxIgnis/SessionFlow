<script lang="ts" setup>
import TextSegments from '@/components/TextSegments.vue'
import {
  type FaviconService,
  firefoxInternalPageIconStyle,
  isFirefoxInternalPageIcon,
  onFaviconError,
} from '@/services/favicons'
import * as Messages from '@/services/foreground-messages'
import { SessionTree } from '@/services/foreground-tree'
import { formatNumber, i18n } from '@/services/i18n'
import type { TreeSearchMatch } from '@/services/tree-search'
import { selectKeyboardItem } from '@/services/tree-keyboard'
import {
  describeSearchResult,
  revealSearchMatch,
  SEARCH_RESULTS_CHUNK,
  treeSearchFilteredOut,
  treeSearchQuery,
  treeSearchResults,
  TreeSearchView,
  updateTreeSearch,
} from '@/services/tree-search-view'
import { isNote, isTab, isWindow } from '@/services/tree-utils'
import { State, type Tab, type Window } from '@/types/session-tree'
import { computed, nextTick, onMounted, ref, watch } from 'vue'

const props = defineProps<{ faviconService: FaviconService }>()
const emit = defineEmits<{ reveal: [] }>()

const LOAD_MORE_DISTANCE_PX = 400

const panelRef = ref<HTMLElement | null>(null)
let revealing = false

const matches = computed(() => treeSearchResults.value.matches)
const rows = computed(() =>
  matches.value.slice(0, TreeSearchView.shownCount).map((match) => ({
    match,
    ...describeSearchResult(match, treeSearchQuery.value),
  })),
)

function showMore(): boolean {
  if (TreeSearchView.shownCount >= matches.value.length) return false
  TreeSearchView.shownCount += SEARCH_RESULTS_CHUNK
  return true
}

function onScroll() {
  const panel = panelRef.value
  if (!panel) return
  TreeSearchView.scrollTop = panel.scrollTop
  if (
    panel.scrollTop + panel.clientHeight >
    panel.scrollHeight - LOAD_MORE_DISTANCE_PX
  ) {
    showMore()
  }
}

function focusSearchBox() {
  document.querySelector<HTMLElement>('.tree-search-input')?.focus()
}

async function focusResult(index: number) {
  if (index < 0) {
    focusSearchBox()
    return
  }
  if (index >= rows.value.length) {
    if (!showMore()) return
    await nextTick()
  }
  panelRef.value
    ?.querySelectorAll<HTMLElement>('[data-search-result-uid]')
    [index]?.focus()
}

function onResultKeydown(
  event: KeyboardEvent,
  index: number,
  match: TreeSearchMatch,
) {
  // Enter held since the search box only moves here; it must not also activate.
  if (event.key === 'Enter' && event.repeat) {
    event.preventDefault()
    return
  }
  if (event.altKey || event.shiftKey || event.metaKey) return
  if (event.ctrlKey) {
    if (event.key !== 'Enter') return
    open(match)
  } else if (event.key === 'ArrowDown') void focusResult(index + 1)
  else if (event.key === 'ArrowUp') void focusResult(index - 1)
  else if (event.key === 'Home') void focusResult(0)
  else if (event.key === 'End') void focusResult(rows.value.length - 1)
  else return
  event.preventDefault()
  event.stopPropagation()
}

function open({ item }: TreeSearchMatch) {
  if (isNote(item)) return
  Messages.openOrFocusItem(item).catch((error) => {
    console.error('Failed to open the search result:', error)
  })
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

function openLabel(item: Tab | Window): string {
  return i18n.t(item.state === State.SAVED ? 'open' : 'switchTo')
}

function clearFilters() {
  updateTreeSearch({ type: 'all', state: 'any' })
  focusSearchBox()
}

function favicon(tab: Tab): string {
  return props.faviconService.getFavicon(
    tab.url,
    SessionTree.windowsByUid.get(tab.windowUid)?.incognito === true,
  )
}

function restorePosition() {
  if (panelRef.value) panelRef.value.scrollTop = TreeSearchView.scrollTop
}

// A new search starts at the top; returning to one restores its position.
watch(treeSearchQuery, restorePosition, { flush: 'post' })
onMounted(() => {
  restorePosition()
  // Tab may have reached the tree just before the results covered it.
  if (document.activeElement?.closest('.sessiontree-content')) focusSearchBox()
})
</script>

<template>
  <div
    ref="panelRef"
    class="tree-search-panel"
    @click.stop
    @contextmenu.stop
    @scroll.passive="onScroll"
  >
    <div
      class="tree-search-count"
      role="status"
    >
      <template v-if="matches.length > 0">
        {{
          i18n.t('countSearchResult', matches.length, [
            formatNumber(matches.length),
          ])
        }}
      </template>
      <template v-else-if="treeSearchFilteredOut">
        {{ i18n.t('searchFilteredOut') }}
      </template>
      <template v-else>{{ i18n.t('noSearchResults') }}</template>
    </div>
    <button
      v-if="treeSearchFilteredOut"
      type="button"
      class="tree-search-clear-filters"
      @click="clearFilters"
    >
      {{ i18n.t('clearFilters') }}
    </button>
    <ul class="tree-search-results">
      <li
        v-for="({ match, label, title, location, details }, index) in rows"
        :key="match.item.uid"
        class="tree-search-row"
        @keydown="onResultKeydown($event, index, match)"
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
        <button
          v-if="!isNote(match.item)"
          type="button"
          class="tree-search-open"
          tabindex="-1"
          :aria-label="openLabel(match.item)"
          :title="openLabel(match.item)"
          @click="open(match)"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path d="M10 5H5v14h14v-5M14 4h6v6M20 4l-9 9" />
          </svg>
        </button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
/* Covers the tree between the search bar and the toolbar. The tree stays
   rendered underneath, so leaving the results does not rebuild its rows. */
.tree-search-panel {
  background: var(--tree-background);
  font-family: var(--font-family-session-tree);
  inset: 0;
  overflow-x: hidden;
  overflow-y: auto;
  position: absolute;
  z-index: 28;
}

.tree-search-panel svg {
  fill: none;
  height: 14px;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.6;
  width: 14px;
}

.tree-search-count {
  color: var(--list-item-discarded-foreground);
  font-size: var(--font-size-2xs);
  padding: 6px 10px 4px;
}

.tree-search-clear-filters {
  background: var(--list-item-hover-background);
  border: 1px solid var(--tree-edge);
  border-radius: 4px;
  color: var(--list-item-open-foreground);
  cursor: pointer;
  font-family: inherit;
  font-size: var(--font-size-2xs);
  margin: 2px 10px 6px;
  padding: 3px 8px;
}

.tree-search-results {
  list-style: none;
  margin: 0;
  padding: 0 4px 8px;
}

.tree-search-row {
  position: relative;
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

.tree-search-row:hover > .tree-search-result {
  background: var(--list-item-hover-background);
}

.tree-search-open {
  align-items: center;
  background: var(--list-item-hover-background);
  border: 0;
  border-radius: 4px;
  color: var(--list-item-discarded-foreground);
  cursor: pointer;
  display: flex;
  height: 22px;
  justify-content: center;
  opacity: 0;
  padding: 0;
  position: absolute;
  right: 4px;
  top: 2px;
  width: 26px;
}

.tree-search-row:hover > .tree-search-open,
.tree-search-row:focus-within > .tree-search-open {
  opacity: 1;
}

.tree-search-open:hover {
  color: var(--list-item-active-foreground);
}

.tree-search-result:focus-visible,
.tree-search-open:focus-visible,
.tree-search-clear-filters:focus-visible {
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
