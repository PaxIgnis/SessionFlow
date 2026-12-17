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
})
