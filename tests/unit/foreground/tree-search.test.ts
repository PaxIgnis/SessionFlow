import {
  createTreeSearchQuery,
  getTreeSearchHighlights,
  isTreeSearchActive,
  searchTree,
  type TreeSearchState,
  type TreeSearchType,
} from '@/services/tree-search'
import { State, type TreeItem } from '@/types/session-tree'
import { describe, expect, it } from 'vitest'
import {
  makeForegroundNote,
  makeForegroundSeparator,
  makeForegroundTab,
  makeForegroundWindow,
} from '../../helpers/foreground-tree-fixtures'

const uid = (value: string) => value as UID

function search(
  items: TreeItem[],
  text: string,
  filters: { type?: TreeSearchType; state?: TreeSearchState } = {},
) {
  return searchTree(items, createTreeSearchQuery(text, filters))
}

function foundUids(...args: Parameters<typeof search>) {
  return search(...args).matches.map((match) => match.item.uid)
}

describe('tree search text', () => {
  const tab = makeForegroundTab(uid('tab'), {
    title: 'Zone Records',
    url: 'https://dns.example/admin',
    customLabel: 'Router setup',
    tabGroup: {
      uid: uid('group'),
      id: -1,
      title: 'Homelab',
      color: 'blue',
      collapsed: false,
    },
    container: {
      cookieStoreId: 'firefox-container-1',
      name: 'Banking',
      color: 'green',
      colorCode: '#0f0',
      icon: 'dollar',
    },
  })
  const window = makeForegroundWindow(uid('window'), [tab], { title: 'Work' })
  const note = makeForegroundNote(uid('note'), {
    text: 'Buy milk\nCall Sam',
    indentLevel: 0,
  })
  const items = [window, note]

  it.each([
    ['title', 'zone', 'tab'],
    ['URL', 'dns.example', 'tab'],
    ['custom label', 'router', 'tab'],
    ['tab group name', 'homelab', 'tab'],
    ['container name', 'banking', 'tab'],
    ['window name', 'work', 'window'],
    ['later lines of a note', 'sam', 'note'],
  ])('matches the %s', (_field, text, expected) => {
    expect(foundUids(items, text)).toEqual([expected])
  })

  it('ignores case and surrounding whitespace', () => {
    expect(foundUids(items, '  ZONE  ')).toEqual(['tab'])
  })

  it('needs every word, in any order and any field', () => {
    expect(foundUids(items, 'homelab zone')).toEqual(['tab'])
    expect(foundUids(items, 'zone milk')).toEqual([])
  })

  it('does not match one word across two fields', () => {
    expect(foundUids(items, 'setupzone')).toEqual([])
  })

  it('treats special characters literally', () => {
    expect(foundUids(items, '.*')).toEqual([])
  })

  it('does not match windows without a name', () => {
    expect(foundUids([makeForegroundWindow(uid('unnamed'))], 'window')).toEqual(
      [],
    )
  })
})

describe('tree search location', () => {
  it('finds items inside collapsed windows and branches, in tree order', () => {
    const items = [
      makeForegroundWindow(
        uid('window'),
        [
          makeForegroundTab(uid('dns-parent'), { collapsed: true }),
          makeForegroundTab(uid('dns-child'), {
            indentLevel: 2,
            parentUid: uid('dns-parent'),
            isVisible: false,
          }),
        ],
        { collapsed: true },
      ),
      makeForegroundNote(uid('dns-note'), { indentLevel: 0 }),
    ]

    expect(foundUids(items, 'dns')).toEqual([
      'dns-parent',
      'dns-child',
      'dns-note',
    ])
  })

  it('lists ancestors outermost first, through nested windows', () => {
    const items = [
      makeForegroundNote(uid('root-note'), { indentLevel: 0 }),
      makeForegroundWindow(
        uid('window'),
        [
          makeForegroundTab(uid('parent'), { indentLevel: 2 }),
          makeForegroundTab(uid('child'), {
            indentLevel: 3,
            parentUid: uid('parent'),
          }),
          makeForegroundTab(uid('sibling'), { indentLevel: 2 }),
        ],
        { indentLevel: 1, parentUid: uid('root-note') },
      ),
      makeForegroundNote(uid('last'), { indentLevel: 0 }),
    ]
    const ancestorsOf = (text: string) =>
      search(items, text).matches[0].ancestors.map((item) => item.uid)

    expect(ancestorsOf('child')).toEqual(['root-note', 'window', 'parent'])
    expect(ancestorsOf('sibling')).toEqual(['root-note', 'window'])
    expect(ancestorsOf('last')).toEqual([])
  })
})

describe('tree search filters', () => {
  const items = [
    makeForegroundWindow(
      uid('open-window'),
      [
        makeForegroundTab(uid('open-tab'), { state: State.OPEN }),
        makeForegroundTab(uid('unloaded-tab'), { state: State.DISCARDED }),
        makeForegroundTab(uid('saved-tab')),
        makeForegroundSeparator(uid('separator')),
        makeForegroundNote(uid('note')),
      ],
      { state: State.OPEN, title: 'Open window' },
    ),
  ]

  it('returns nothing when there is no text or filter', () => {
    const results = search(items, '   ')

    expect(isTreeSearchActive(createTreeSearchQuery('   '))).toBe(false)
    expect(results.matches).toEqual([])
    expect(results.counts.all).toBe(0)
  })

  it('lists all items of a type without search text', () => {
    expect(foundUids(items, '', { type: 'notes' })).toEqual(['note'])
    expect(foundUids(items, '', { type: 'windows' })).toEqual(['open-window'])
  })

  it('counts unloaded tabs as open and leaves notes out of states', () => {
    expect(foundUids(items, '', { state: 'open' })).toEqual([
      'open-window',
      'open-tab',
      'unloaded-tab',
    ])
    expect(foundUids(items, '', { state: 'saved' })).toEqual(['saved-tab'])
  })

  it('combines text with both filters', () => {
    expect(foundUids(items, 'open', { type: 'tabs', state: 'open' })).toEqual([
      'open-tab',
    ])
  })

  it('counts every type for the current text and state', () => {
    expect(search(items, '', { type: 'notes' }).counts).toEqual({
      all: 5,
      tabs: 3,
      windows: 1,
      notes: 1,
    })
    expect(search(items, '', { type: 'tabs', state: 'open' }).counts).toEqual({
      all: 3,
      tabs: 2,
      windows: 1,
      notes: 0,
    })
  })
})

describe('tree search highlights', () => {
  function highlightedText(title: string, text: string) {
    const tab = makeForegroundTab(uid('tab'), { title, url: '' })
    return getTreeSearchHighlights(tab, createTreeSearchQuery(text)).flatMap(
      (highlight) =>
        highlight.ranges.map(({ start, end }) =>
          highlight.text.slice(start, end),
        ),
    )
  }

  it('reports only the fields that matched', () => {
    const tab = makeForegroundTab(uid('tab'), {
      title: 'Records',
      url: 'https://dns.example/',
    })

    expect(getTreeSearchHighlights(tab, createTreeSearchQuery('DNS'))).toEqual([
      {
        field: 'url',
        text: 'https://dns.example/',
        ranges: [{ start: 8, end: 11 }],
      },
    ])
  })

  it('finds every occurrence and merges overlapping words', () => {
    expect(highlightedText('DNS and dns', 'dns')).toEqual(['DNS', 'dns'])
    expect(highlightedText('banana', 'ana')).toEqual(['anana'])
    expect(highlightedText('projects', 'proj object')).toEqual(['proj'])
    expect(highlightedText('projects', 'proje jects')).toEqual(['projects'])
  })
})
