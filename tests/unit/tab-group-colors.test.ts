import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isTabGroupColor,
  TAB_GROUP_COLOR_CODES,
  TAB_GROUP_COLORS,
} from '@/defaults/tab-group-colors'

const css = readFileSync(
  resolve(__dirname, '../../src/styles/variables.css'),
  'utf8',
)
const cssColorCodes = Object.fromEntries(
  [...css.matchAll(/--tab-group-color-([a-z]+):\s*(#[\da-f]{6});/gi)].map(
    ([, color, code]) => [color, code.toLowerCase()],
  ),
)

describe('tab group colors', () => {
  it('match the tree indicator CSS variables', () => {
    expect(TAB_GROUP_COLOR_CODES).toEqual(cssColorCodes)
    expect([...TAB_GROUP_COLORS].sort()).toEqual(
      Object.keys(TAB_GROUP_COLOR_CODES).sort(),
    )
  })

  it('recognizes only Firefox tab group colors', () => {
    expect(TAB_GROUP_COLORS.every(isTabGroupColor)).toBe(true)
    expect(isTabGroupColor('gray')).toBe(false)
    expect(isTabGroupColor('turquoise')).toBe(false)
    expect(isTabGroupColor(undefined)).toBe(false)
  })
})
