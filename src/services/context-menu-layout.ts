import { CONTEXT_MENU_DEFAULTS } from '@/defaults/context-menu'
import {
  ContextMenuItemType,
  type ContextMenuConfig,
  type ContextMenuKind,
  type ContextMenuLayout,
} from '@/types/context-menu'

const DIVIDER_PREFIX = 'divider-'
const DIVIDER_ID = /^divider-\d{1,9}$/

/** Whether a layout entry is a divider the user added, not an action. */
export function isContextMenuDivider(id: string): boolean {
  return DIVIDER_ID.test(id)
}

function isLayoutEntry(
  value: unknown,
): value is { id: string; visible: boolean } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { id?: unknown }).id === 'string' &&
    typeof (value as { visible?: unknown }).visible === 'boolean'
  )
}

/**
 * Returns a stored layout as a complete one for the menu: entries it cannot
 * read, unknown actions and repeats are dropped, dividers stay where the user
 * put them, and each action the menu has but the layout lacks, such as one
 * added in an update, is shown again after the action it follows by default.
 *
 * @throws when the stored value is not a list at all
 */
export function normalizeContextMenuLayout(
  kind: ContextMenuKind,
  value: unknown,
): ContextMenuLayout {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid context menu layout for ${kind}`)
  }
  const defaultIds = CONTEXT_MENU_DEFAULTS[kind].map(({ id }) => id)
  const known = new Set(defaultIds)
  const layout: ContextMenuLayout = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!isLayoutEntry(entry) || seen.has(entry.id)) continue
    const divider = isContextMenuDivider(entry.id)
    if (!divider && !known.has(entry.id)) continue
    seen.add(entry.id)
    // A divider is removed rather than hidden.
    layout.push({ id: entry.id, visible: divider || entry.visible })
  }
  defaultIds.forEach((id, defaultIndex) => {
    if (seen.has(id)) return
    const previousId = defaultIds
      .slice(0, defaultIndex)
      .reverse()
      .find((candidate) => seen.has(candidate))
    const index =
      previousId === undefined
        ? 0
        : layout.findIndex((entry) => entry.id === previousId) + 1
    layout.splice(index, 0, { id, visible: true })
    seen.add(id)
  })
  return layout
}

/**
 * The actions and dividers a layout shows, in its order, as a menu
 * configuration.
 */
export function contextMenuConfigFromLayout(
  layout: ContextMenuLayout,
): ContextMenuConfig {
  return layout
    .filter((entry) => entry.visible)
    .map((entry) => ({
      type: isContextMenuDivider(entry.id)
        ? ContextMenuItemType.Separator
        : ContextMenuItemType.Action,
      id: entry.id,
    }))
}

/**
 * Adds a divider at the end of a layout. These helpers return a new list and
 * leave `layout` alone; the entries they keep are shared with it.
 */
export function addContextMenuDivider(
  layout: ContextMenuLayout,
): ContextMenuLayout {
  const used = layout
    .filter((entry) => isContextMenuDivider(entry.id))
    .map((entry) => Number(entry.id.slice(DIVIDER_PREFIX.length)))
  const next = Math.max(0, ...used) + 1
  return [...layout, { id: `${DIVIDER_PREFIX}${next}`, visible: true }]
}

/** Removes the entry at `index`. */
export function removeContextMenuLayoutEntry(
  layout: ContextMenuLayout,
  index: number,
): ContextMenuLayout {
  return layout.filter((_, i) => i !== index)
}

/** Moves the entry at `from` so it ends up at `to`. */
export function moveContextMenuLayoutEntry(
  layout: ContextMenuLayout,
  from: number,
  to: number,
): ContextMenuLayout {
  const next = [...layout]
  if (from < 0 || from >= next.length) return next
  const target = Math.min(Math.max(to, 0), next.length - 1)
  const [entry] = next.splice(from, 1)
  next.splice(target, 0, entry)
  return next
}

export function isDefaultContextMenuLayout(
  kind: ContextMenuKind,
  layout: ContextMenuLayout,
): boolean {
  const defaults = CONTEXT_MENU_DEFAULTS[kind]
  return (
    layout.length === defaults.length &&
    layout.every(
      (entry, index) => entry.visible && entry.id === defaults[index].id,
    )
  )
}
