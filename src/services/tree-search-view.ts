import * as Messages from '@/services/foreground-messages'
import { SessionTree } from '@/services/foreground-tree'
import { i18n } from '@/services/i18n'
import { flashRows } from '@/services/tree-clipboard'
import {
  createTreeSearchQuery,
  getTreeSearchHighlights,
  isTreeSearchActive,
  searchTree,
  type SearchableItem,
  type TextRange,
  type TreeSearchField,
  type TreeSearchMatch,
  type TreeSearchQuery,
  type TreeSearchState,
  type TreeSearchType,
} from '@/services/tree-search'
import { isTab, isWindow } from '@/services/tree-utils'
import type { TreeItem } from '@/types/session-tree'
import { computed, nextTick, shallowReactive, toRaw } from 'vue'

/** Results drawn at first, and added each time the list is scrolled down. */
export const SEARCH_RESULTS_CHUNK = 100
const EXCERPT_LENGTH = 300
const EXCERPT_LEAD = 20

/** Kept while the tree is shown, so a search can be picked up where it was. */
export const TreeSearchView = shallowReactive({
  /** Whether the search box is shown. It stays while a result is viewed. */
  barOpen: false,
  /** Bumped to move focus to the search box. */
  focusRequest: 0,
  /** Whether results may cover the tree, rather than the tree being shown. */
  open: false,
  text: '',
  type: 'all' as TreeSearchType,
  state: 'any' as TreeSearchState,
  shownCount: SEARCH_RESULTS_CHUNK,
  scrollTop: 0,
})

export const treeSearchQuery = computed(() =>
  createTreeSearchQuery(TreeSearchView.text, {
    type: TreeSearchView.type,
    state: TreeSearchView.state,
  }),
)

/** Whether search results currently cover the tree. */
export const treeSearchVisible = computed(
  () => TreeSearchView.open && isTreeSearchActive(treeSearchQuery.value),
)

// Reads raw items and depends on the revision, like the tree's own row list.
// Only read while results are shown, so a hidden search costs nothing.
export const treeSearchResults = computed(() => {
  void SessionTree.revision.value
  return searchTree(
    toRaw(SessionTree.reactiveItems.value) as TreeItem[],
    treeSearchQuery.value,
  )
})

/** Whether clearing the filters would help a search that finds nothing. */
export const treeSearchFilteredOut = computed(() => {
  if (treeSearchResults.value.matches.length > 0) return false
  if (TreeSearchView.type === 'all' && TreeSearchView.state === 'any') {
    return false
  }
  const unfiltered = createTreeSearchQuery(TreeSearchView.text)
  return (
    unfiltered.words.length === 0 ||
    searchTree(toRaw(SessionTree.reactiveItems.value) as TreeItem[], unfiltered)
      .matches.length > 0
  )
})

/** Changes what is searched for. A changed search starts at the top. */
export function updateTreeSearch(
  changes: Partial<Pick<typeof TreeSearchView, 'text' | 'type' | 'state'>>,
): void {
  const { text, type, state } = { ...TreeSearchView, ...changes }
  if (
    text === TreeSearchView.text &&
    type === TreeSearchView.type &&
    state === TreeSearchView.state
  ) {
    return
  }
  Object.assign(TreeSearchView, {
    text,
    type,
    state,
    shownCount: SEARCH_RESULTS_CHUNK,
    scrollTop: 0,
  })
}

/** Shows the search box, with any earlier results, and focuses it. */
export function openTreeSearch(): void {
  TreeSearchView.barOpen = true
  TreeSearchView.open = true
  TreeSearchView.focusRequest++
}

export function closeTreeSearch(): void {
  updateTreeSearch({ text: '', type: 'all', state: 'any' })
  TreeSearchView.barOpen = false
  TreeSearchView.open = false
}

export function toggleTreeSearch(): void {
  if (TreeSearchView.barOpen) closeTreeSearch()
  else openTreeSearch()
}

export interface TextSegment {
  text: string
  highlighted: boolean
}

export interface TreeSearchResultRow {
  label: TextSegment[]
  title: TextSegment[]
  /** Names of the items the result is nested under, such as `Work › DNS`. */
  location: string
  /** Matches that the label and title do not show. */
  details: { field: TreeSearchField; segments: TextSegment[] }[]
}

function treeItemName(item: TreeItem): string {
  if (isWindow(item)) return item.title || i18n.t('window')
  if (isTab(item)) return item.customLabel || item.title || item.url
  return 'text' in item ? item.text.trim().split('\n', 1)[0] : ''
}

function splitSegments(text: string, ranges: TextRange[]): TextSegment[] {
  const segments: TextSegment[] = []
  let offset = 0
  for (const { start, end } of ranges) {
    if (start > offset) {
      segments.push({ text: text.slice(offset, start), highlighted: false })
    }
    segments.push({ text: text.slice(start, end), highlighted: true })
    offset = end
  }
  if (offset < text.length) {
    segments.push({ text: text.slice(offset), highlighted: false })
  }
  return segments
}

/** Cuts long text down to the part around its first match. */
function excerptSegments(text: string, ranges: TextRange[]): TextSegment[] {
  const first = ranges[0]?.start ?? 0
  const start = first > EXCERPT_LEAD * 2 ? first - EXCERPT_LEAD : 0
  const end = start + EXCERPT_LENGTH
  const segments = splitSegments(
    text.slice(start, end),
    ranges
      .filter((range) => range.start < end)
      .map((range) => ({
        start: range.start - start,
        end: Math.min(range.end, end) - start,
      })),
  )
  if (start > 0) segments.unshift({ text: '…', highlighted: false })
  return segments
}

/** Prepares what a result shows. Only called for the results being drawn. */
export function describeSearchResult(
  { item, ancestors }: TreeSearchMatch,
  query: TreeSearchQuery,
): TreeSearchResultRow {
  const rangesOf = (field: TreeSearchField) =>
    getTreeSearchHighlights(item, query).find(
      (highlight) => highlight.field === field,
    )?.ranges ?? []

  const location = ancestors.map(treeItemName).join(' › ')
  if (isWindow(item)) {
    return {
      label: [],
      title: splitSegments(treeItemName(item), rangesOf('title')),
      location,
      details: [],
    }
  }
  if (!isTab(item)) {
    return {
      label: [],
      title: excerptSegments(item.text, rangesOf('note')),
      location,
      details: [],
    }
  }

  const unseenWords = query.words.filter(
    (word) =>
      !getTreeSearchHighlights(item, { ...query, words: [word] }).some(
        ({ field }) => field === 'label' || field === 'title',
      ),
  )
  return {
    label: splitSegments(item.customLabel ?? '', rangesOf('label')),
    title: splitSegments(item.title, rangesOf('title')),
    location,
    details: getTreeSearchHighlights(item, {
      ...query,
      words: unseenWords,
    }).map(({ field, text, ranges }) => ({
      field,
      segments: excerptSegments(text, ranges),
    })),
  }
}

function findLiveItem(uid: UID): TreeItem | undefined {
  return (
    SessionTree.windowsByUid.get(uid) ??
    SessionTree.tabsByUid.get(uid) ??
    SessionTree.notesByUid.get(uid)
  )
}

async function expandTreeItem(uid: UID): Promise<void> {
  // A toggle the user just started is waited for instead of sent, so the item
  // is checked again before giving up.
  for (let attempt = 0; attempt < 3; attempt++) {
    const item = findLiveItem(uid)
    if (!item?.collapsed) return
    if (isWindow(item)) await Messages.toggleCollapseWindow(uid)
    else if (isTab(item)) await Messages.toggleCollapseTab(uid)
    else await Messages.toggleCollapseNote(uid)
  }
}

/**
 * Leaves the results and shows a match in the tree: expands its collapsed
 * parents, scrolls to it and highlights it. The search text is kept.
 *
 * @returns {Promise<TreeItem | undefined>} The item in the tree, if it is still there.
 */
export async function revealSearchMatch({
  item,
  ancestors,
}: {
  item: Pick<SearchableItem, 'uid'>
  ancestors: readonly Pick<TreeItem, 'uid'>[]
}): Promise<TreeItem | undefined> {
  // One at a time: only one collapse toggle can be running.
  for (const ancestor of ancestors) await expandTreeItem(ancestor.uid)

  TreeSearchView.open = false
  await nextTick()
  const row = document.querySelector<HTMLElement>(
    `[drag-and-drop-id="${CSS.escape(item.uid)}"]`,
  )
  if (!row) return undefined
  row.scrollIntoView({ block: 'center' })
  flashRows(new Set([item.uid]))
  return findLiveItem(item.uid)
}
