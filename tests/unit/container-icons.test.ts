import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FIREFOX_CONTAINER_ICON_IDS } from '@/defaults/container-icons'
import de from '@/locales/de.json'
import en from '@/locales/en.json'
import fr from '@/locales/fr.json'

const sprite = readFileSync(
  resolve(__dirname, '../../public/icons/usercontext.svg'),
  'utf8',
)
const spriteIds = [...sprite.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id)

describe('Firefox container icon set', () => {
  it('has sprite artwork for exactly the known icon ids', () => {
    expect([...spriteIds].sort()).toEqual(
      [...FIREFOX_CONTAINER_ICON_IDS].sort(),
    )
  })

  it.each(Object.entries({ de, en, fr }))(
    'labels every known icon in %s',
    (_, messages) => {
      for (const icon of FIREFOX_CONTAINER_ICON_IDS) {
        const key = `containerIcon${icon[0].toUpperCase()}${icon.slice(1)}`
        expect(messages, key).toHaveProperty(key)
      }
    },
  )
})
