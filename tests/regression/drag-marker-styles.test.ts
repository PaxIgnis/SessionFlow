import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/*
 * The drag markers used to add and remove ::before/::after lines. Firefox has
 * to build or drop those boxes and reflow the whole list each time, and it
 * flushes layout before every drag event, so on a 10k-item tree a fast mouse
 * outran it and the markers trailed the pointer for seconds. The lines now
 * always exist and a marker only recolours them, which needs a repaint only.
 */
const STYLE_SOURCES = [
  'src/styles/tree-item.css',
  'src/entrypoints/sessiontree/SessionTree.vue',
]

// Properties a marker may change without a reflow. The tree-end line also
// moves to the destination's indent; it is shown once per hover, not per move.
const PAINT_ONLY = new Set(['background', 'background-color'])
const TREE_END_EXTRA = new Set(['left'])

function dragMarkerRules(): Array<{ selector: string; properties: string[] }> {
  const rules: Array<{ selector: string; properties: string[] }> = []
  for (const file of STYLE_SOURCES) {
    const css = readFileSync(resolve(process.cwd(), file), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    )
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1].trim()
      if (!selector.includes('drag-over-')) continue
      const properties = match[2]
        .split(';')
        .map((declaration) => declaration.split(':')[0].trim())
        .filter(Boolean)
      rules.push({ selector, properties })
    }
  }
  return rules
}

describe('drag marker styles', () => {
  it('only recolour boxes that always exist', () => {
    const rules = dragMarkerRules()
    expect(rules.length).toBeGreaterThan(0)

    for (const { selector, properties } of rules) {
      const allowed = selector.includes('drag-over-tree-end')
        ? new Set([...PAINT_ONLY, ...TREE_END_EXTRA])
        : PAINT_ONLY
      expect(
        properties.filter((property) => !allowed.has(property)),
        selector,
      ).toEqual([])
    }
  })
})
