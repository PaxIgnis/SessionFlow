import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { PROJECT_LINKS } from '@/defaults/project-links'
import de from '@/locales/de.json'
import en from '@/locales/en.json'
import fr from '@/locales/fr.json'

const optionsSource = fs.readFileSync(
  path.join(process.cwd(), 'src/entrypoints/options/options.vue'),
  'utf8',
)

describe('settings page project links', () => {
  it('links to the GitHub repository and the locale-neutral AMO listing', () => {
    expect(PROJECT_LINKS.map((link) => [link.id, link.url])).toEqual([
      ['github', 'https://github.com/PaxIgnis/SessionFlow'],
      ['amo', 'https://addons.mozilla.org/firefox/addon/session-flow/'],
    ])
  })

  it.each(PROJECT_LINKS.map((link) => [link.id, link] as const))(
    'gives the %s link a translated label and an icon path',
    (_id, link) => {
      for (const catalog of [en, de, fr]) {
        expect(catalog[link.labelKey]).toEqual(expect.any(String))
      }
      expect(link.iconViewBox).toMatch(/^-?\d+ -?\d+ \d+ \d+$/)
      expect(link.iconPath).toMatch(/^M[\d.]/)
    },
  )

  it('renders each link as a labelled icon that opens in a new tab', () => {
    const nav = optionsSource.slice(
      optionsSource.indexOf('<nav class="nav-panel">'),
      optionsSource.indexOf('</nav>'),
    )

    expect(nav).toContain('v-for="link in PROJECT_LINKS"')
    expect(nav).toContain(':href="link.url"')
    expect(nav).toContain('target="_blank"')
    expect(nav).toContain('rel="noopener noreferrer"')
    expect(nav).toContain(':aria-label="i18n.t(link.labelKey)"')
    expect(nav).toContain(':title="i18n.t(link.labelKey)"')
    expect(nav).toContain(':viewBox="link.iconViewBox"')
    expect(nav).toContain('<path :d="link.iconPath" />')
    expect(nav.indexOf('class="nav-links"')).toBeGreaterThan(
      nav.indexOf('class="nav-list"'),
    )
  })
})
