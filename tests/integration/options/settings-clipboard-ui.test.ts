import { readFileSync } from 'node:fs'
import { DEFAULT_SETTINGS } from '@/defaults/settings'
import { OPTIONS, SETTINGS_TYPES } from '@/types/settings'
import { describe, expect, it } from 'vitest'

function source(path: string): string {
  return readFileSync(new URL(`../../../src/${path}`, import.meta.url), 'utf8')
}

describe('clipboard settings UI', () => {
  it('lists the Clipboard section after Drag and Drop', () => {
    const options = source('entrypoints/options/options.vue')

    expect(options).toContain(
      "{ id: 'settings_clipboard', level: 0, label: i18n.t('clipboard') }",
    )
    expect(options.indexOf('<SettingsClipboard />')).toBeGreaterThan(
      options.indexOf('<SettingsDragAndDrop />'),
    )
  })

  it.each([
    'clipboardIncludeChildren',
    'pastedCopyState',
    'pasteTabsIntoWindowPosition',
    'systemClipboardFormat',
  ] as const)('binds %s to its options', (key) => {
    const section = source(
      'entrypoints/options/components/settings.clipboard.vue',
    )

    expect(section).toContain(`v-model="Settings.values.${key}"`)
    expect(section).toContain(`:options="OPTIONS.${key}"`)
    expect(OPTIONS[key].map((option) => option.value)).toEqual(
      SETTINGS_TYPES[key],
    )
    expect(SETTINGS_TYPES[key]).toContain(DEFAULT_SETTINGS[key])
  })

  it('defaults to collapsed children, saved copies and the window bottom', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      clipboardIncludeChildren: 'collapsed',
      pastedCopyState: 'saved',
      pasteTabsIntoWindowPosition: 'bottom',
    })
  })

  it('leaves the system clipboard off until turned on, which asks for access first', () => {
    const section = source(
      'entrypoints/options/components/settings.clipboard.vue',
    )

    expect(DEFAULT_SETTINGS).toMatchObject({
      copyToSystemClipboard: false,
      systemClipboardFormat: 'url',
      systemClipboardKeepHierarchy: true,
    })
    expect(section).toContain('@update="onCopyToSystemClipboardUpdate"')
    // The request must be the first thing awaited, inside the click.
    expect(section).toMatch(
      /if \(value === true\) \{\s*(?:\/\/[^\n]*\s*)*const granted = await browser\.permissions\.request\(\{\s*permissions: \['clipboardWrite'\],/,
    )
  })

  it('offers indentation only for Markdown and HTML', () => {
    const section = source(
      'entrypoints/options/components/settings.clipboard.vue',
    )

    expect(section).toContain(
      "['markdown', 'html'].includes(Settings.values.systemClipboardFormat)",
    )
    expect(section).toContain(':inert="!formatHasHierarchy"')
    expect(section).toContain(
      'v-model="Settings.values.systemClipboardKeepHierarchy"',
    )
  })
})
