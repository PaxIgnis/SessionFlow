import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { getLogicalTreeOrder } from '@/services/selection-actions'
import { Settings } from '@/services/settings'
import {
  formatTreeItems,
  writeTreeItemsToSystemClipboard,
} from '@/services/system-clipboard'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  makeForegroundNote,
  makeForegroundSeparator,
  makeForegroundTab,
  makeForegroundWindow,
  resetForegroundTree,
} from '../../helpers/foreground-tree-fixtures'

/**
 * A titled window holding a parent tab with a child, a note and a separator.
 */
function outline() {
  resetForegroundTree([
    makeForegroundWindow(
      'window' as UID,
      [
        makeForegroundTab('parent' as UID, {
          title: 'Parent [docs]',
          url: 'https://example.test/a (b)',
          isParent: true,
        }),
        makeForegroundTab('child' as UID, {
          title: 'Child <b>',
          url: 'https://example.test/c?x=1&y=2',
          parentUid: 'parent' as UID,
          indentLevel: 2,
        }),
        makeForegroundNote('note' as UID, { text: 'Read *later*\nmaybe' }),
        makeForegroundSeparator('separator' as UID),
      ],
      { title: 'Research' },
    ),
  ])
  return getLogicalTreeOrder()
}

describe('system clipboard formats', () => {
  beforeEach(() => {
    resetForegroundTree()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
  })

  it('lists only tab URLs, one per line', () => {
    expect(formatTreeItems(outline(), 'url', true)).toEqual({
      text: 'https://example.test/a (b)\nhttps://example.test/c?x=1&y=2',
    })
  })

  it('lists tab titles over their URLs', () => {
    expect(formatTreeItems(outline(), 'title-url', true)?.text).toBe(
      'Parent [docs]\nhttps://example.test/a (b)\n\n' +
        'Child <b>\nhttps://example.test/c?x=1&y=2',
    )
  })

  it('writes an indented Markdown list with windows and notes, without separators', () => {
    expect(formatTreeItems(outline(), 'markdown', true)?.text).toBe(
      [
        '- **Research**',
        '  - [Parent \\[docs\\]](https://example.test/a%20%28b%29)',
        '    - [Child <b>](https://example.test/c?x=1&y=2)',
        '  - Read \\*later\\* maybe',
      ].join('\n'),
    )
  })

  it('writes a flat Markdown list without the hierarchy', () => {
    expect(formatTreeItems(outline(), 'markdown', false)?.text).toBe(
      [
        '- **Research**',
        '- [Parent \\[docs\\]](https://example.test/a%20%28b%29)',
        '- [Child <b>](https://example.test/c?x=1&y=2)',
        '- Read \\*later\\* maybe',
      ].join('\n'),
    )
  })

  it('nests HTML lists and escapes text and links', () => {
    const formatted = formatTreeItems(outline(), 'html', true)

    expect(formatted?.html).toBe(
      '<ul><li><strong>Research</strong><ul>' +
        '<li><a href="https://example.test/a (b)">Parent [docs]</a><ul>' +
        '<li><a href="https://example.test/c?x=1&amp;y=2">Child &lt;b&gt;</a></li>' +
        '</ul></li>' +
        '<li>Read *later*<br>maybe</li>' +
        '</ul></li></ul>',
    )
    expect(formatted?.text).toBe(
      formatTreeItems(outline(), 'markdown', true)?.text,
    )
  })

  it('writes a flat HTML list without the hierarchy', () => {
    expect(formatTreeItems(outline(), 'html', false)?.html).toBe(
      '<ul><li><strong>Research</strong></li>' +
        '<li><a href="https://example.test/a (b)">Parent [docs]</a></li>' +
        '<li><a href="https://example.test/c?x=1&amp;y=2">Child &lt;b&gt;</a></li>' +
        '<li>Read *later*<br>maybe</li></ul>',
    )
  })

  it('puts a custom label before the page title, as the row shows it', () => {
    resetForegroundTree([
      makeForegroundWindow('window' as UID, [
        makeForegroundTab('labelled' as UID, {
          title: 'Page',
          url: 'https://example.test/',
          customLabel: 'Mine',
        }),
      ]),
    ])
    const tab = getLogicalTreeOrder().filter((item) => item.uid === 'labelled')

    expect(formatTreeItems(tab, 'title-url', true)?.text).toBe(
      'Mine ~ Page\nhttps://example.test/',
    )
    expect(formatTreeItems(tab, 'markdown', true)?.text).toBe(
      '- [Mine ~ Page](https://example.test/)',
    )
    expect(formatTreeItems(tab, 'html', true)?.html).toBe(
      '<ul><li><a href="https://example.test/">Mine ~ Page</a></li></ul>',
    )
  })

  it('starts the outline at the shallowest copied row', () => {
    const child = outline().filter((item) => item.uid === 'child')

    expect(formatTreeItems(child, 'markdown', true)?.text).toBe(
      '- [Child <b>](https://example.test/c?x=1&y=2)',
    )
  })

  it('has nothing to write for rows a format leaves out', () => {
    const items = outline()
    const note = items.filter((item) => item.uid === 'note')
    const separator = items.filter((item) => item.uid === 'separator')

    expect(formatTreeItems(note, 'url', true)).toBeUndefined()
    expect(formatTreeItems(separator, 'markdown', true)).toBeUndefined()
  })
})

describe('writing to the system clipboard', () => {
  beforeEach(() => {
    resetForegroundTree()
    Object.assign(Settings.values, structuredClone(DEFAULT_SETTINGS))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('writes HTML with a plain text alternative', async () => {
    const write = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { clipboard: { write } })
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(readonly items: Record<string, Blob>) {}
      },
    )
    Settings.values.systemClipboardFormat = 'html'

    expect(await writeTreeItemsToSystemClipboard(outline())).toBe(true)
    const [[item]] = write.mock.calls[0] as unknown as [
      [{ items: Record<string, Blob> }],
    ]
    expect(Object.keys(item.items)).toEqual(['text/html', 'text/plain'])
    expect(await item.items['text/plain'].text()).toContain(
      '[Parent \\[docs\\]]',
    )
  })

  it('writes nothing when the format has nothing to show', async () => {
    const writeText = vi.fn()
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const note = outline().filter((item) => item.uid === 'note')

    expect(await writeTreeItemsToSystemClipboard(note)).toBe(false)
    expect(writeText).not.toHaveBeenCalled()
  })
})
