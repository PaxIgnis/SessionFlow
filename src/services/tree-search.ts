import { isNote, isSeparator, isTab, isWindow } from '@/services/tree-utils'
import {
  State,
  type Note,
  type Tab,
  type TreeItem,
  type Window,
} from '@/types/session-tree'

export type SearchableItem = Window | Tab | Note
export type TreeSearchType = 'all' | 'tabs' | 'windows' | 'notes'
export type TreeSearchState = 'any' | 'open' | 'saved'
export type TreeSearchField =
  | 'label'
  | 'title'
  | 'url'
  | 'note'
  | 'tabGroup'
  | 'container'

export interface TreeSearchQuery {
  /** Lowercase words an item must all contain, in any of its fields. */
  words: string[]
  type: TreeSearchType
  state: TreeSearchState
}

export interface TreeSearchMatch {
  item: SearchableItem
  /** Items the match is nested under, outermost first. */
  ancestors: TreeItem[]
}

export interface TreeSearchResults {
  /** Matches in tree order. */
  matches: TreeSearchMatch[]
  /** Matches of each type, ignoring the type filter but not the state filter. */
  counts: Record<TreeSearchType, number>
}

/** Start (inclusive) and end (exclusive) offsets into the original text. */
export interface TextRange {
  start: number
  end: number
}

export interface TreeSearchHighlight {
  field: TreeSearchField
  text: string
  ranges: TextRange[]
}

export function createTreeSearchQuery(
  text: string,
  filters: { type?: TreeSearchType; state?: TreeSearchState } = {},
): TreeSearchQuery {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  return {
    words: [...new Set(words)],
    type: filters.type ?? 'all',
    state: filters.state ?? 'any',
  }
}

/** Whether the query asks for anything. A filter without text counts. */
export function isTreeSearchActive(query: TreeSearchQuery): boolean {
  return query.words.length > 0 || query.type !== 'all' || query.state !== 'any'
}

/**
 * Finds the windows, tabs and notes that match a query, including those inside
 * collapsed items. Separators have nothing to search and are never matched.
 *
 * @param {TreeItem[]} topLevelItems - Top-level session tree items.
 * @param {TreeSearchQuery} query - Query from createTreeSearchQuery.
 * @returns {TreeSearchResults} Matches and counts; empty for an inactive query.
 */
export function searchTree(
  topLevelItems: readonly TreeItem[],
  query: TreeSearchQuery,
): TreeSearchResults {
  const results: TreeSearchResults = {
    matches: [],
    counts: { all: 0, tabs: 0, windows: 0, notes: 0 },
  }
  if (isTreeSearchActive(query)) {
    searchList(topLevelItems, undefined, query, results)
  }
  return results
}

/** Links to the parent's path, so only matches pay for listing ancestors. */
interface ItemPath {
  item: TreeItem
  parent?: ItemPath
}

function listAncestors(path: ItemPath): TreeItem[] {
  const ancestors: TreeItem[] = []
  for (let parent = path.parent; parent; parent = parent.parent) {
    ancestors.push(parent.item)
  }
  return ancestors.reverse()
}

function searchList(
  items: readonly TreeItem[],
  containerPath: ItemPath | undefined,
  query: TreeSearchQuery,
  results: TreeSearchResults,
): void {
  // Parents come before their children in a list, so a parent's path is known.
  const paths = new Map<UID, ItemPath>()

  for (const item of items) {
    const parent =
      item.parentUid === undefined ? undefined : paths.get(item.parentUid)
    const path: ItemPath = { item, parent: parent ?? containerPath }
    paths.set(item.uid, path)

    if (
      !isSeparator(item) &&
      matchesState(item, query.state) &&
      matchesWords(item, query.words)
    ) {
      const type = searchTypeOf(item)
      results.counts.all += 1
      results.counts[type] += 1
      if (query.type === 'all' || query.type === type) {
        results.matches.push({ item, ancestors: listAncestors(path) })
      }
    }

    if (isWindow(item)) searchList(item.children, path, query, results)
  }
}

function searchTypeOf(item: SearchableItem): Exclude<TreeSearchType, 'all'> {
  if (isWindow(item)) return 'windows'
  return isTab(item) ? 'tabs' : 'notes'
}

/** Unloaded items are still open in Firefox. Notes have no state to match. */
function matchesState(item: SearchableItem, state: TreeSearchState): boolean {
  if (state === 'any') return true
  if (isNote(item)) return false
  if (state === 'saved') return item.state === State.SAVED
  return item.state === State.OPEN || item.state === State.DISCARDED
}

function matchesWords(item: SearchableItem, words: string[]): boolean {
  if (words.length === 0) return true
  // Words never contain whitespace, so none can match across two fields.
  const text = searchFieldsOf(item)
    .map((field) => field.text)
    .join('\n')
    .toLowerCase()
  return words.every((word) => text.includes(word))
}

function searchFieldsOf(
  item: SearchableItem,
): { field: TreeSearchField; text: string }[] {
  const fields: { field: TreeSearchField; text: string | undefined }[] =
    isWindow(item)
      ? [{ field: 'title', text: item.title }]
      : isNote(item)
        ? [{ field: 'note', text: item.text }]
        : [
            { field: 'label', text: item.customLabel },
            { field: 'title', text: item.title },
            { field: 'url', text: item.url },
            { field: 'tabGroup', text: item.tabGroup?.title },
            { field: 'container', text: item.container?.name },
          ]
  return fields.filter(
    (entry): entry is { field: TreeSearchField; text: string } => !!entry.text,
  )
}

/**
 * Lists the fields of a match that contain any of the searched words, and where.
 * Meant for the results being drawn, so it is kept out of searchTree.
 */
export function getTreeSearchHighlights(
  item: SearchableItem,
  query: TreeSearchQuery,
): TreeSearchHighlight[] {
  return searchFieldsOf(item)
    .map((entry) => ({ ...entry, ranges: findRanges(entry.text, query.words) }))
    .filter((highlight) => highlight.ranges.length > 0)
}

function findRanges(text: string, words: string[]): TextRange[] {
  const lowerText = text.toLowerCase()
  const found: TextRange[] = []
  for (const word of words) {
    let index = lowerText.indexOf(word)
    while (index !== -1) {
      found.push({ start: index, end: index + word.length })
      index = lowerText.indexOf(word, index + 1)
    }
  }
  found.sort((left, right) => left.start - right.start)

  const merged: TextRange[] = []
  for (const range of found) {
    const previous = merged.at(-1)
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end)
    } else {
      merged.push(range)
    }
  }
  return merged
}
