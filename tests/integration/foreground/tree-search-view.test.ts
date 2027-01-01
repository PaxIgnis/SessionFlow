import TreeSearch from '@/components/TreeSearch.vue'
import TreeSearchResults from '@/components/TreeSearchResults.vue'
import type { FaviconService } from '@/services/favicons'
import * as Messages from '@/services/foreground-messages'
import { SessionTree } from '@/services/foreground-tree'
import { Settings } from '@/services/settings'
import { ClipboardFlash } from '@/services/tree-clipboard'
import { handleTreeKeydown, selectKeyboardItem } from '@/services/tree-keyboard'
import { createTreeSearchQuery, searchTree } from '@/services/tree-search'
import {
  closeTreeSearch,
  describeSearchResult,
  revealSearchMatch,
  openTreeSearch,
  SEARCH_RESULTS_CHUNK,
  treeSearchVisible,
  TreeSearchView,
  updateTreeSearch,
  type TextSegment,
} from '@/services/tree-search-view'
import type { TreeItem } from '@/types/session-tree'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import {
  makeForegroundNote,
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../../helpers/foreground-tree-fixtures'
import { keydown } from '../../helpers/keyboard-events'

const uid = (value: string) => value as UID

/** Joins segments with the highlighted parts in brackets. */
const marked = (segments: TextSegment[]) =>
  segments
    .map(({ text, highlighted }) => (highlighted ? `[${text}]` : text))
    .join('')

function describeFirst(items: TreeItem[], text: string) {
  const query = createTreeSearchQuery(text)
  return describeSearchResult(searchTree(items, query).matches[0], query)
}

beforeEach(() => {
  resetForegroundTree()
  closeTreeSearch()
})

afterEach(() => {
  closeTreeSearch()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('search result contents', () => {
  it('highlights the label and title and names the location', () => {
    const items = [
      makeForegroundWindow(uid('window'), [
        makeForegroundTab(uid('parent'), { customLabel: 'Docs' }),
        makeForegroundTab(uid('child'), {
          title: 'Zone records',
          customLabel: 'My zone',
          indentLevel: 2,
          parentUid: uid('parent'),
        }),
      ]),
    ]
    const row = describeFirst(items, 'zone')

    expect(marked(row.label)).toBe('My [zone]')
    expect(marked(row.title)).toBe('[Zone] records')
    expect(row.location).toBe('Window › Docs')
    expect(row.details).toEqual([])
  })

  it('shows where a match is when the title does not contain it', () => {
    const items = [
      makeForegroundWindow(uid('window'), [
        makeForegroundTab(uid('tab'), {
          title: 'Zone records',
          url: 'https://dns.example/zone',
        }),
      ]),
    ]
    const [detail, ...rest] = describeFirst(items, 'zone dns').details

    expect(rest).toEqual([])
    expect(detail.field).toBe('url')
    expect(marked(detail.segments)).toBe('https://[dns].example/zone')
  })

  it('starts a long note near its first match', () => {
    const note = makeForegroundNote(uid('note'), {
      text: `${'filler '.repeat(40)}\nthe dns part`,
      indentLevel: 0,
    })
    const title = marked(describeFirst([note], 'dns').title)

    expect(title.startsWith('…')).toBe(true)
    expect(title).toContain('the [dns] part')
    expect(title.length).toBeLessThan(60)
  })
})

describe('search view state', () => {
  it('covers the tree only while open with search text', () => {
    TreeSearchView.open = true
    expect(treeSearchVisible.value).toBe(false)
    updateTreeSearch({ text: 'dns' })
    expect(treeSearchVisible.value).toBe(true)
    TreeSearchView.open = false
    expect(treeSearchVisible.value).toBe(false)
    expect(TreeSearchView.text).toBe('dns')
  })

  it('starts a changed search at the top', () => {
    updateTreeSearch({ text: 'dns' })
    TreeSearchView.scrollTop = 500
    TreeSearchView.shownCount = 300
    updateTreeSearch({ text: 'dns' })
    expect(TreeSearchView.scrollTop).toBe(500)
    updateTreeSearch({ text: 'dns2' })
    expect(TreeSearchView.scrollTop).toBe(0)
    expect(TreeSearchView.shownCount).toBe(SEARCH_RESULTS_CHUNK)
  })

  it('keeps tree shortcuts from acting on the covered tree', async () => {
    resetForegroundTree([makeForegroundWindow(uid('window'))])
    const window = SessionTree.windowsByUid.get(uid('window'))!
    selectKeyboardItem(window)
    TreeSearchView.open = true
    updateTreeSearch({ text: 'window' })
    const event = keydown('ArrowDown')

    await handleTreeKeydown(event, [window])

    expect(event.preventDefault).not.toHaveBeenCalled()

    await handleTreeKeydown(keydown('Escape'), [window])

    expect(treeSearchVisible.value).toBe(false)
    expect(TreeSearchView.text).toBe('')
  })
})

describe('search keys', () => {
  const inside = (selector: string) =>
    ({
      closest: (query: string) => (query.includes(selector) ? {} : null),
    }) as unknown as HTMLElement

  it('opens the search from the tree and from its own text box', async () => {
    const fromTree = keydown('f', { ctrlKey: true })
    await handleTreeKeydown(fromTree, [])
    expect(fromTree.preventDefault).toHaveBeenCalled()
    expect(TreeSearchView.barOpen).toBe(true)

    const requests = TreeSearchView.focusRequest
    await handleTreeKeydown(
      keydown('f', { ctrlKey: true, target: inside('input') }),
      [],
    )
    expect(TreeSearchView.focusRequest).toBe(requests + 1)
  })

  it.each(['input', 'button'])(
    'leaves plain keys to a focused %s',
    async (control) => {
      Settings.values.shortcutSearch = 'F'
      try {
        const typed = keydown('f', { target: inside(control) })
        await handleTreeKeydown(typed, [])
        expect(typed.preventDefault).not.toHaveBeenCalled()
        expect(TreeSearchView.barOpen).toBe(false)
      } finally {
        Settings.values.shortcutSearch = 'Ctrl+F'
      }
    },
  )

  it.each([
    ['the tree', undefined],
    ['a button', inside('button')],
  ])('closes an open search with Esc from %s', async (_place, target) => {
    openTreeSearch()
    updateTreeSearch({ text: 'dns' })
    TreeSearchView.open = false

    await handleTreeKeydown(keydown('Escape', { target }), [])

    expect(TreeSearchView.barOpen).toBe(false)
    expect(TreeSearchView.text).toBe('')
  })
})

describe('showing a result in the tree', () => {
  it('expands collapsed parents one at a time, outermost first', async () => {
    resetForegroundTree([
      makeForegroundWindow(
        uid('window'),
        [
          makeForegroundTab(uid('parent'), { collapsed: true }),
          makeForegroundTab(uid('open-parent'), {
            indentLevel: 2,
            parentUid: uid('parent'),
          }),
          makeForegroundTab(uid('child'), {
            indentLevel: 3,
            parentUid: uid('open-parent'),
          }),
        ],
        { collapsed: true },
      ),
    ])
    const calls: string[] = []
    const expand = (map: Map<UID, { collapsed?: boolean }>) =>
      async function (itemUid: UID) {
        calls.push(`start ${itemUid}`)
        await Promise.resolve()
        map.get(itemUid)!.collapsed = false
        calls.push(`end ${itemUid}`)
      }
    vi.spyOn(Messages, 'toggleCollapseWindow').mockImplementation(
      expand(SessionTree.windowsByUid),
    )
    vi.spyOn(Messages, 'toggleCollapseTab').mockImplementation(
      expand(SessionTree.tabsByUid),
    )
    const row = { scrollIntoView: vi.fn() }
    vi.stubGlobal('document', { querySelector: () => row })
    vi.stubGlobal('CSS', { escape: (value: string) => value })
    openTreeSearch()
    updateTreeSearch({ text: 'child' })

    const revealed = await revealSearchMatch({
      item: { uid: uid('child') },
      ancestors: ['window', 'parent', 'open-parent'].map((value) => ({
        uid: uid(value),
      })),
    })

    expect(calls).toEqual([
      'start window',
      'end window',
      'start parent',
      'end parent',
    ])
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
    expect(ClipboardFlash.uids.has(uid('child'))).toBe(true)
    expect(revealed).toBe(SessionTree.tabsByUid.get(uid('child')))
    expect(treeSearchVisible.value).toBe(false)
    expect(TreeSearchView.barOpen).toBe(true)
    expect(TreeSearchView.text).toBe('child')
  })
})

describe('search components', () => {
  const render = () =>
    renderToString(
      createSSRApp(TreeSearchResults, {
        faviconService: {
          getFavicon: () => '/icon.svg',
        } as unknown as FaviconService,
      }),
    )

  it('draws a long result list in parts but counts all of it', async () => {
    resetForegroundTree([
      makeForegroundWindow(
        uid('window'),
        Array.from({ length: 250 }, (_, index) =>
          makeForegroundTab(uid(`dns-${index}`)),
        ),
      ),
    ])
    TreeSearchView.open = true
    updateTreeSearch({ text: 'dns' })
    const markup = await render()

    expect(markup.match(/data-search-result-uid/g)).toHaveLength(
      SEARCH_RESULTS_CHUNK,
    )
    expect(markup).toContain('250 results')
  })

  it('says when nothing matches', async () => {
    TreeSearchView.open = true
    updateTreeSearch({ text: 'nothing-like-this' })

    expect(await render()).toContain('No results')
  })

  it('offers to clear filters only when they hide every match', async () => {
    resetForegroundTree([
      makeForegroundWindow(uid('window'), [makeForegroundTab(uid('dns'))]),
    ])
    TreeSearchView.open = true
    updateTreeSearch({ text: 'dns', type: 'notes' })
    expect(await render()).toContain('Clear filters')

    updateTreeSearch({ text: '' })
    expect(await render()).toContain('Clear filters')

    updateTreeSearch({ text: 'nothing-like-this' })
    const markup = await render()
    expect(markup).toContain('No results')
    expect(markup).not.toContain('Clear filters')
  })

  it('shows the matches of each type on the type filters', async () => {
    resetForegroundTree([
      makeForegroundWindow(
        uid('window'),
        [makeForegroundTab(uid('dns-1')), makeForegroundTab(uid('dns-2'))],
        { title: 'DNS' },
      ),
    ])
    TreeSearchView.open = true
    updateTreeSearch({ text: 'dns', type: 'tabs' })
    const text = (await renderToString(createSSRApp(TreeSearch)))
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')

    expect(text).toContain('All 3 Tabs 2 Windows 1 Notes 0')
  })
})

describe('search filters', () => {
  it('starts a changed filter at the top and resets it on close', () => {
    openTreeSearch()
    updateTreeSearch({ text: 'dns' })
    TreeSearchView.scrollTop = 500
    updateTreeSearch({ type: 'tabs', state: 'open' })
    expect(TreeSearchView.scrollTop).toBe(0)
    expect(TreeSearchView.text).toBe('dns')

    closeTreeSearch()
    expect(TreeSearchView.type).toBe('all')
    expect(TreeSearchView.state).toBe('any')
  })

  it('shows results for a filter without search text', () => {
    openTreeSearch()
    expect(treeSearchVisible.value).toBe(false)
    updateTreeSearch({ type: 'notes' })
    expect(treeSearchVisible.value).toBe(true)
  })
})
