import type { TabGroupColor } from '@/types/session-tree'

/** Firefox's tab group colors, in the order its own group editor lists them. */
export const TAB_GROUP_COLORS: readonly TabGroupColor[] = [
  'blue',
  'purple',
  'cyan',
  'orange',
  'yellow',
  'pink',
  'green',
  'grey',
  'red',
]

/**
 * Copies the `--tab-group-color-*` variables in src/styles/variables.css,
 * which the tree indicator uses. CSS variables cannot be read where menu
 * icons are built, so keep both in step.
 */
export const TAB_GROUP_COLOR_CODES: Readonly<Record<TabGroupColor, string>> = {
  blue: '#b5d3ff',
  cyan: '#aaf2ff',
  grey: '#99a6b4',
  green: '#b3ffe3',
  orange: '#ffd5b2',
  pink: '#ffdef0',
  purple: '#e7dfff',
  red: '#ffbdc5',
  yellow: '#ffea80',
}

export function isTabGroupColor(value: unknown): value is TabGroupColor {
  return (
    typeof value === 'string' &&
    (TAB_GROUP_COLORS as readonly string[]).includes(value)
  )
}
