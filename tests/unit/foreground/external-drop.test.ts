import { describe, expect, it } from 'vitest'
import {
  FIREFOX_TAB_DROP_TYPE,
  hasSupportedExternalDropType,
  normalizeExternalDropItems,
  parseClipboardLinks,
  parseExternalDrop,
  SESSION_FLOW_DROP_TYPE,
} from '@/services/external-drop'

function makeDataTransfer(options: {
  data?: Record<string, string>
  types?: string[]
  mozItems?: unknown[]
  throwOnGetData?: boolean
}): DataTransfer {
  const data = options.data ?? {}
  return {
    types: options.types ?? Object.keys(data),
    getData: (type: string) => {
      if (options.throwOnGetData) throw new DOMException('Protected drag data')
      return data[type] ?? ''
    },
    mozItemCount: options.mozItems?.length ?? 0,
    mozGetDataAt: (_type: string, index: number) => options.mozItems?.[index],
  } as unknown as DataTransfer
}

describe('external drop parsing', () => {
  it('prefers Firefox URL/title pairs over fallback formats', () => {
    const payload = parseExternalDrop(
      makeDataTransfer({
        data: {
          'text/x-moz-url':
            'https://one.example\r\nOne\r\nhttps://two.example/path\r\nTwo',
          'text/uri-list': 'https://fallback.example',
          'text/plain': 'https://plain.example',
        },
      }),
    )

    expect(payload.items).toEqual([
      { url: 'https://one.example/', title: 'One' },
      { url: 'https://two.example/path', title: 'Two' },
    ])
  })

  it('keeps URL/title pairs aligned when a Firefox title is empty', () => {
    const payload = parseExternalDrop(
      makeDataTransfer({
        data: {
          'text/x-moz-url':
            'https://one.example\r\n\r\nhttps://two.example\r\nTwo',
        },
      }),
    )

    expect(payload.items).toEqual([
      { url: 'https://one.example/' },
      { url: 'https://two.example/', title: 'Two' },
    ])
  })

  it('parses multiple URI-list links and comments in either title position', () => {
    const payload = parseExternalDrop(
      makeDataTransfer({
        data: {
          'text/uri-list': [
            '# First title',
            'https://one.example',
            'https://two.example/path',
            '# Second title',
            'javascript:alert(1)',
            'not a URL',
          ].join('\r\n'),
        },
      }),
    )

    expect(payload.items).toEqual([
      { url: 'https://one.example/', title: 'First title' },
      { url: 'https://two.example/path', title: 'Second title' },
    ])
  })

  it('accepts only web URLs from plain-text fallback data', () => {
    const payload = parseExternalDrop(
      makeDataTransfer({
        data: {
          'text/plain': [
            'https://one.example',
            'http://two.example/path',
            'file:///tmp/private.html',
            'about:config',
            'data:text/plain,unsafe',
            'search words',
          ].join('\n'),
        },
      }),
    )

    expect(payload.items).toEqual([
      { url: 'https://one.example/' },
      { url: 'http://two.example/path' },
    ])
  })

  it('extracts only the first safe anchor from a parsed HTML payload', () => {
    const originalDomParser = globalThis.DOMParser
    Object.defineProperty(globalThis, 'DOMParser', {
      configurable: true,
      value: class {
        parseFromString() {
          return {
            querySelector: () => ({
              getAttribute: () => 'https://example.test/path',
              textContent: ' Example title ',
            }),
          }
        }
      },
    })

    try {
      const payload = parseExternalDrop(
        makeDataTransfer({
          data: {
            'text/html': [
              '<div onclick="alert(1)">',
              '<a href="https://example.test/path"> Example title </a>',
              '<a href="https://ignored.test">Ignored</a>',
              '</div>',
            ].join(''),
          },
        }),
      )

      expect(
        hasSupportedExternalDropType(
          makeDataTransfer({
            data: { 'text/html': '<a href="https://example.test">Example</a>' },
          }),
        ),
      ).toBe(true)
      expect(payload.items).toEqual([
        { url: 'https://example.test/path', title: 'Example title' },
      ])
    } finally {
      Object.defineProperty(globalThis, 'DOMParser', {
        configurable: true,
        value: originalDomParser,
      })
    }
  })

  it('fails closed when DOMParser is unavailable', () => {
    const originalDomParser = globalThis.DOMParser
    Object.defineProperty(globalThis, 'DOMParser', {
      configurable: true,
      value: undefined,
    })
    try {
      expect(
        parseExternalDrop(
          makeDataTransfer({
            data: {
              'text/html': '<a href="https://example.test">Example</a>',
            },
          }),
        ).items,
      ).toEqual([])
    } finally {
      Object.defineProperty(globalThis, 'DOMParser', {
        configurable: true,
        value: originalDomParser,
      })
    }
  })

  it.each([
    '<div>https://example.test is not an anchor</div>',
    '<script>location="https://example.test"</script>',
  ])('rejects anchorless HTML without DOM parsing: %s', (html) => {
    expect(
      parseExternalDrop(makeDataTransfer({ data: { 'text/html': html } }))
        .items,
    ).toEqual([])
  })

  it('falls back when a preferred advertised format has no valid URL', () => {
    const payload = parseExternalDrop(
      makeDataTransfer({
        data: {
          'text/x-moz-url': 'not a URL\r\nInvalid',
          'text/uri-list': 'https://fallback.example',
        },
      }),
    )

    expect(payload.items).toEqual([{ url: 'https://fallback.example/' }])
  })

  it('accepts file and supported Firefox URLs from URL-specific data', () => {
    const payload = parseExternalDrop(
      makeDataTransfer({
        data: {
          'text/uri-list': [
            'file:///tmp/example.html',
            'about:config',
            'chrome://browser/content/browser.xhtml',
            'moz-extension://5b1c7e2a/options.html',
            'view-source:https://example.test/',
            'blob:https://example.test/id',
          ].join('\n'),
        },
      }),
    )

    expect(payload.items).toEqual([
      { url: 'file:///tmp/example.html' },
      { url: 'about:config' },
      { url: 'chrome://browser/content/browser.xhtml' },
      { url: 'moz-extension://5b1c7e2a/options.html' },
      { url: 'view-source:https://example.test/' },
    ])
  })

  it('extracts only unique numeric IDs exposed by native Firefox tabs', () => {
    const payload = parseExternalDrop(
      makeDataTransfer({
        types: [FIREFOX_TAB_DROP_TYPE, 'text/x-moz-text-internal'],
        data: { 'text/x-moz-text-internal': 'https://example.test' },
        mozItems: [
          { tabId: 42 },
          { id: 43 },
          { id: 'not-numeric' },
          { id: 42 },
        ],
      }),
    )

    expect(payload.firefoxTabIds).toEqual([42, 43])
    expect(payload.items).toEqual([{ url: 'https://example.test/' }])
  })

  it('recognizes protected native payloads without requiring readable data', () => {
    const dataTransfer = makeDataTransfer({
      types: [FIREFOX_TAB_DROP_TYPE],
      throwOnGetData: true,
    })

    expect(hasSupportedExternalDropType(dataTransfer)).toBe(true)
    expect(parseExternalDrop(dataTransfer)).toEqual({
      items: [],
      firefoxTabIds: [],
    })
  })

  it('does not reinterpret Session Flow payloads as external URL copies', () => {
    const dataTransfer = makeDataTransfer({
      data: {
        [SESSION_FLOW_DROP_TYPE]: '{"items":[]}',
        'text/uri-list': 'https://example.test',
      },
    })

    expect(hasSupportedExternalDropType(dataTransfer)).toBe(false)
    expect(parseExternalDrop(dataTransfer).items).toEqual([])
  })

  it('trims custom labels and drops empty ones in the background', () => {
    expect(
      normalizeExternalDropItems([
        { url: 'https://a.test/', title: 'A', customLabel: ' Mine ' },
        { url: 'https://b.test/', title: 'B', customLabel: '   ' },
        { url: 'https://c.test/', customLabel: 7 } as unknown as {
          url: string
          customLabel?: string
        },
      ]),
    ).toEqual([
      { url: 'https://a.test/', title: 'A', customLabel: 'Mine' },
      { url: 'https://b.test/', title: 'B' },
      { url: 'https://c.test/' },
    ])
  })

  it('revalidates and normalizes background items without removing duplicates', () => {
    expect(
      normalizeExternalDropItems([
        { url: ' https://example.test ', title: ' First ' },
        { url: 'https://example.test/', title: 'Duplicate' },
        { url: 'file:///tmp/example.html' },
        { url: 'moz-extension://5b1c7e2a/options.html' },
        { url: 'javascript:alert(1)' },
        { url: 'not a URL' },
        { url: 42, title: null } as unknown as {
          url: string
          title?: string
        },
      ]),
    ).toEqual([
      { url: 'https://example.test/', title: 'First' },
      { url: 'https://example.test/', title: 'Duplicate' },
      { url: 'file:///tmp/example.html' },
      { url: 'moz-extension://5b1c7e2a/options.html' },
    ])
  })

  it('rejects unsafe URL forms while retaining valid lines from a mixed payload (PD-ED-05)', () => {
    const payload = parseExternalDrop(
      makeDataTransfer({
        data: {
          'text/uri-list': [
            'https://valid.example/path',
            'https://user:password@credential.example/private',
            'https://escape.example/%ZZ',
            'javascript:alert(1)',
            'data:text/html,unsafe',
            `https://control.example/${String.fromCharCode(1)}`,
          ].join('\r\n'),
        },
      }),
    )

    expect(payload.items).toEqual([{ url: 'https://valid.example/path' }])
    expect(
      normalizeExternalDropItems([
        { url: 'https://valid.example/path' },
        { url: 'https://user:password@credential.example/private' },
        { url: 'https://escape.example/%ZZ' },
      ]),
    ).toEqual([{ url: 'https://valid.example/path' }])
  })
})

describe('links in system clipboard text', () => {
  it('reads one URL per line', () => {
    expect(
      parseClipboardLinks('https://a.test/\r\n\nhttps://b.test/path\n'),
    ).toEqual([{ url: 'https://a.test/' }, { url: 'https://b.test/path' }])
  })

  it('takes the line before a URL as its title', () => {
    expect(
      parseClipboardLinks(
        'Mine ~ Page A\nhttps://a.test/\n\nPage B\nhttps://b.test/',
      ),
    ).toEqual([
      { url: 'https://a.test/', title: 'Page A', customLabel: 'Mine' },
      { url: 'https://b.test/', title: 'Page B' },
    ])
  })

  it('gives back the custom label a copy writes before the title', () => {
    expect(
      parseClipboardLinks(
        [
          'this is a tab ~ cool',
          'about:about',
          '- [Mine ~ Page \\[x\\] ~ more](https://a.test/)',
        ].join('\n'),
      ),
    ).toEqual([
      { url: 'about:about', title: 'cool', customLabel: 'this is a tab' },
      { url: 'https://a.test/', title: 'Page [x] ~ more', customLabel: 'Mine' },
    ])
  })

  it('keeps a title whole when one side of the label separator is empty', () => {
    expect(
      parseClipboardLinks(
        [
          '~ Page',
          'https://a.test/',
          'Page ~',
          'https://b.test/',
          'a~b',
          'https://c.test/',
        ].join('\n'),
      ),
    ).toEqual([
      { url: 'https://a.test/', title: '~ Page' },
      { url: 'https://b.test/', title: 'Page ~' },
      { url: 'https://c.test/', title: 'a~b' },
    ])
  })

  it('reads Markdown links, with their escapes, and skips other rows', () => {
    expect(
      parseClipboardLinks(
        [
          '- **Research**',
          '  - [Parent \\[docs\\]](https://a.test/x%20%28b%29)',
          '    - [Child](https://b.test/) and [Other](https://c.test/)',
          '  - Read \\*later\\*',
        ].join('\n'),
      ),
    ).toEqual([
      { url: 'https://a.test/x%20%28b%29', title: 'Parent [docs]' },
      { url: 'https://b.test/', title: 'Child' },
      { url: 'https://c.test/', title: 'Other' },
    ])
  })

  it('drops the list bullet from a title line', () => {
    expect(parseClipboardLinks('- Page\n- https://a.test/')).toEqual([
      { url: 'https://a.test/', title: 'Page' },
    ])
  })

  it('reads bare URLs in a list', () => {
    expect(
      parseClipboardLinks('- https://a.test/\n1. https://b.test/'),
    ).toEqual([{ url: 'https://a.test/' }, { url: 'https://b.test/' }])
  })

  it('reads extension and view-source URLs', () => {
    expect(
      parseClipboardLinks(
        [
          'Options',
          'moz-extension://5b1c7e2a/options.html',
          '- [Source](view-source:https://a.test/)',
        ].join('\n'),
      ),
    ).toEqual([
      { url: 'moz-extension://5b1c7e2a/options.html', title: 'Options' },
      { url: 'view-source:https://a.test/', title: 'Source' },
    ])
  })

  it('ignores prose, script URLs and URLs with credentials', () => {
    expect(
      parseClipboardLinks(
        [
          'See https://a.test/ for more',
          'javascript:alert(1)',
          'https://user:secret@b.test/',
          '[click](javascript:alert(1))',
        ].join('\n'),
      ),
    ).toEqual([])
  })
})
