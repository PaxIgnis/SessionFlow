import { getTreeItem } from '@/services/drop-target'
import { CUSTOM_LABEL_SEPARATOR } from '@/services/external-drop'
import { i18n } from '@/services/i18n'
import { showNotification } from '@/services/notification-state'
import { Settings } from '@/services/settings'
import type { Settings as SettingsShape } from '@/types/settings'
import { TreeItemType, type TreeItem } from '@/types/session-tree'

/*
 * Tree items as text for other apps. URL and Title and URL are plain link
 * lists of the tabs. Markdown and HTML also show windows and notes, and can
 * indent each row under its parent.
 */

export type SystemClipboardFormat = SettingsShape['systemClipboardFormat']

export interface SystemClipboardText {
  text: string
  html?: string
}

interface Row {
  item: TreeItem
  depth: number
}

/**
 * Formats tree items for the system clipboard.
 *
 * @param {TreeItem[]} items - Items in tree order, children included.
 * @param {SystemClipboardFormat} format - The text format.
 * @param {boolean} keepHierarchy - Indent rows under their parents; Markdown
 *   and HTML only.
 * @returns {SystemClipboardText | undefined} The text, or undefined when the
 *   items have nothing to show in this format.
 */
export function formatTreeItems(
  items: readonly TreeItem[],
  format: SystemClipboardFormat,
  keepHierarchy: boolean,
): SystemClipboardText | undefined {
  if (format === 'url' || format === 'title-url') {
    const tabs = items.filter((item) => item.type === TreeItemType.TAB)
    if (tabs.length === 0) return undefined
    return {
      text:
        format === 'url'
          ? tabs.map((tab) => tab.url).join('\n')
          : tabs.map((tab) => `${rowLabel(tab)}\n${tab.url}`).join('\n\n'),
    }
  }

  const rows = outlineRows(items, keepHierarchy)
  if (rows.length === 0) return undefined
  const text = markdownList(rows)
  // Markdown is the plain text alternative to HTML: it keeps notes and the
  // hierarchy for apps without rich text.
  return format === 'markdown' ? { text } : { text, html: htmlList(rows) }
}

/**
 * Writes tree items to the system clipboard in the format from the settings.
 * HTML goes on with its Markdown as plain text, for apps without rich text.
 *
 * @param {TreeItem[]} items - Items in tree order, children included.
 * @returns {Promise<boolean>} Whether anything was written.
 */
export async function writeTreeItemsToSystemClipboard(
  items: readonly TreeItem[],
): Promise<boolean> {
  const formatted = formatTreeItems(
    items,
    Settings.values.systemClipboardFormat,
    Settings.values.systemClipboardKeepHierarchy,
  )
  if (!formatted) return false
  if (formatted.html === undefined) {
    await navigator.clipboard.writeText(formatted.text)
  } else {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([formatted.html], { type: 'text/html' }),
        'text/plain': new Blob([formatted.text], { type: 'text/plain' }),
      }),
    ])
  }
  return true
}

/**
 * Copies cut or copied items to the system clipboard too, and says so when
 * that fails. The tree clipboard keeps them either way.
 *
 * @param {TreeItem[]} items - Items in tree order, children included.
 */
export async function mirrorToSystemClipboard(
  items: readonly TreeItem[],
): Promise<void> {
  try {
    await writeTreeItemsToSystemClipboard(items)
  } catch (error) {
    console.error('Failed to write to the system clipboard:', error)
    showNotification(i18n.t('couldNotCopyToTheSystemClipboard'))
  }
}

/**
 * The system clipboard text just after the last cut or copy in the tree, once
 * any write to it has finished. A different text later means something newer
 * was copied elsewhere. Undefined when it is not known.
 */
let textAfterTreeCopy: Promise<string | undefined> = Promise.resolve(undefined)

/**
 * Notes what the system clipboard holds once a cut or copy has finished
 * writing to it, to tell later whether something newer was copied elsewhere.
 *
 * @param {Promise<void>} written - Settles when the write, if any, is done.
 */
export function recordSystemClipboardAfterTreeCopy(
  written: Promise<void>,
): void {
  textAfterTreeCopy = written.then(readSystemClipboardText)
}

/**
 * The system clipboard text when it is newer than the last cut or copy in the
 * tree: it changed since then, or nothing was cut or copied in the tree.
 *
 * @param {boolean} treeHasItems - Whether the tree clipboard holds items.
 * @returns {Promise<string | undefined>} The newer text, or undefined when
 *   the tree clipboard is newer or the system clipboard cannot be read.
 */
export async function newerSystemClipboardText(
  treeHasItems: boolean,
): Promise<string | undefined> {
  // Read only after the record: a write still on its way is not newer.
  const afterTreeCopy = await textAfterTreeCopy
  const current = await readSystemClipboardText()
  if (current === undefined || current === afterTreeCopy) return undefined
  // Without a record to compare with, items in the tree clipboard win.
  if (afterTreeCopy === undefined && treeHasItems) return undefined
  return current
}

async function readSystemClipboardText(): Promise<string | undefined> {
  try {
    return await navigator.clipboard.readText()
  } catch (error) {
    console.error('Failed to read the system clipboard:', error)
    return undefined
  }
}

/** Rows that show in an outline: separators are left out. */
function outlineRows(
  items: readonly TreeItem[],
  keepHierarchy: boolean,
): Row[] {
  const shown = items.filter((item) => item.type !== TreeItemType.SEPARATOR)
  const uids = new Set(shown.map((item) => item.uid))
  return shown.map((item) => ({
    item,
    depth: keepHierarchy ? ancestorsAmong(item, uids) : 0,
  }))
}

/** How many of the item's ancestors are among the given rows. */
function ancestorsAmong(item: TreeItem, uids: ReadonlySet<UID>): number {
  let depth = 0
  let parentUid = parentOf(item)
  const seen = new Set<UID>()
  while (parentUid && !seen.has(parentUid)) {
    seen.add(parentUid)
    if (uids.has(parentUid)) depth++
    const parent = getTreeItem(parentUid)
    parentUid = parent ? parentOf(parent) : undefined
  }
  return depth
}

/** A row's parent: its parent item, or for a top-level row its window. */
function parentOf(item: TreeItem): UID | undefined {
  if (item.parentUid) return item.parentUid
  return item.type === TreeItemType.WINDOW ? undefined : item.windowUid
}

function rowLabel(item: TreeItem): string {
  if (item.type === TreeItemType.WINDOW)
    return item.title?.trim() || i18n.t('window')
  if (item.type === TreeItemType.TAB) {
    // As the row shows it: the user's label, then the page title.
    const title = item.title || item.url
    return item.customLabel
      ? `${item.customLabel}${CUSTOM_LABEL_SEPARATOR}${title}`
      : title
  }
  if (item.type === TreeItemType.NOTE) return item.text
  return ''
}

function markdownList(rows: readonly Row[]): string {
  return rows
    .map(({ item, depth }) => {
      const label = rowLabel(item).replace(/\s*\n\s*/g, ' ')
      const line =
        item.type === TreeItemType.TAB
          ? `[${escapeMarkdownLabel(label)}](${escapeMarkdownUrl(item.url)})`
          : item.type === TreeItemType.WINDOW
            ? `**${escapeMarkdownText(label)}**`
            : escapeMarkdownText(label)
      return `${'  '.repeat(depth)}- ${line}`
    })
    .join('\n')
}

function htmlList(rows: readonly Row[]): string {
  let html = ''
  let depth = -1
  for (const row of rows) {
    // A row one level deeper opens a list inside the previous item; a row
    // further out closes the lists in between. Depth never skips a level.
    const target = Math.min(row.depth, depth + 1)
    html +=
      target > depth ? '<ul>' : '</li>' + '</ul></li>'.repeat(depth - target)
    depth = target
    const label = escapeHtml(rowLabel(row.item)).replace(/\n/g, '<br>')
    html += `<li>${
      row.item.type === TreeItemType.TAB
        ? `<a href="${escapeHtml(row.item.url)}">${label}</a>`
        : row.item.type === TreeItemType.WINDOW
          ? `<strong>${label}</strong>`
          : label
    }`
  }
  return `${html}</li>${'</ul></li>'.repeat(depth)}</ul>`
}

function escapeMarkdownLabel(text: string): string {
  return text.replace(/([\\[\]])/g, '\\$1')
}

function escapeMarkdownText(text: string): string {
  return text.replace(/([\\*_[\]`])/g, '\\$1')
}

function escapeMarkdownUrl(url: string): string {
  // encodeURIComponent leaves parentheses alone, and ")" would end the link.
  return url.replace(/[()\s]/g, (char) =>
    char === '(' ? '%28' : char === ')' ? '%29' : encodeURIComponent(char),
  )
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
