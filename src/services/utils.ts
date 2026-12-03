import { PRIVILEGED_URLS } from '@/defaults/constants'
import type { WindowPosition } from '@/types/session-tree'

type IncognitoAccessApi = {
  isAllowedIncognitoAccess?: () => Promise<boolean>
}

/** Checks whether Firefox currently lets Session Flow access private windows. */
export async function isPrivateWindowAccessAllowed(): Promise<boolean> {
  const extensionApi = (
    browser as unknown as { extension?: IncognitoAccessApi }
  ).extension
  if (!extensionApi?.isAllowedIncognitoAccess) return false

  try {
    return await extensionApi.isAllowedIncognitoAccess()
  } catch (error) {
    console.error('Failed to check private-window access:', error)
    return false
  }
}

/**
 * Checks if a url can be discarded without error.
 *
 * @param {string} url - The URL to check
 * @returns {boolean} True if the URL can be discarded, false otherwise
 */
export function discardedUrlPrecheck(url: string): boolean {
  const about = url.startsWith('about:')
  const empty = url === ''
  return !(about || empty || isPrivilegedUrl(url))
}

/**
 * Builds the redirect URL for privileged Firefox URLs
 *
 * @param {string} targetUrl - The URL to redirect to
 * @param {string} targetTitle - The title of the target URL
 * @returns {string} The redirect URL
 */
export function getRedirectUrl(targetUrl: string, targetTitle: string): string {
  const redirectUrl =
    browser.runtime.getURL('/redirect.html') +
    `?targetUrl=${encodeURIComponent(targetUrl)}` +
    `&targetTitle=${encodeURIComponent(targetTitle)}`
  return redirectUrl
}

/**
 * Checks if a URL is a privileged URL for Firefox
 *
 * @param {string} url - The URL to check
 * @returns {boolean} True if the URL is a privileged URL, false otherwise
 */
export function isPrivilegedUrl(url: string): boolean {
  const isPrivilegedUrl = PRIVILEGED_URLS.some((privilegedUrl) =>
    url.startsWith(privilegedUrl),
  )
  const startsWithAbout =
    url.startsWith('about:') &&
    !url.startsWith('about:blank') &&
    !url.startsWith('about:newtab')
  return isPrivilegedUrl || startsWithAbout
}

/**
 * New-tab pages of Chromium browsers, as scheme, host and path. Sessions
 * imported from those browsers carry them, and Firefox cannot open any of
 * them; the Firefox equivalent is a new tab.
 */
const CHROMIUM_NEW_TAB_PAGES = new Set([
  'chrome://newtab',
  'chrome://new-tab-page',
  'chrome://new-tab-page-third-party',
  'chrome-search://local-ntp/local-ntp.html',
  'edge://newtab',
  'brave://newtab',
  'vivaldi://newtab',
  'vivaldi://startpage',
  'chrome://vivaldi-webui/startpage',
  'opera://startpage',
  'opera://newtab',
  'chrome://startpage',
])

/** Checks for a Chromium browser's new-tab page, ignoring query and hash. */
export function isChromiumNewTabUrl(url: string): boolean {
  const match = /^([a-z-]+:\/\/[^?#]*?)\/?(?:[?#].*)?$/i.exec(url)
  return match !== null && CHROMIUM_NEW_TAB_PAGES.has(match[1].toLowerCase())
}

export type RestorableUrl =
  | { kind: 'blank' }
  | { kind: 'url'; url: string; redirected: boolean }

export function prepareRestorableUrl(
  originalUrl: string,
  title: string,
): RestorableUrl {
  if (
    originalUrl === '' ||
    originalUrl === 'about:blank' ||
    originalUrl === 'about:newtab' ||
    originalUrl === 'chrome://browser/content/blanktab.html' ||
    isChromiumNewTabUrl(originalUrl)
  ) {
    return { kind: 'blank' }
  }

  if (isSessionFlowRedirectUrl(originalUrl)) {
    return { kind: 'url', url: originalUrl, redirected: false }
  }

  if (isPrivilegedUrl(originalUrl) || !isValidAbsoluteUrl(originalUrl)) {
    return {
      kind: 'url',
      url: getRedirectUrl(originalUrl, title),
      redirected: true,
    }
  }

  return { kind: 'url', url: originalUrl, redirected: false }
}

function isSessionFlowRedirectUrl(url: string): boolean {
  // Cheap reject first: this runs for every tab in the startup matching loop,
  // and resolving the extension URL is far more expensive than a prefix test.
  if (!url.startsWith('moz-extension://')) return false
  const redirectPageUrl = browser.runtime.getURL('/redirect.html')
  return url === redirectPageUrl || url.startsWith(`${redirectPageUrl}?`)
}

/**
 * Recovers the page a redirect tab stands in for.
 *
 * Firefox refuses to let an extension open a privileged URL, so restoring one
 * opens the redirect page instead. The tree should keep describing the page the
 * user saved rather than the stand-in, so browser state is unwrapped back to
 * the target before it is stored.
 *
 * @param {string | undefined} url - The live browser tab URL.
 * @returns {{ url: string; title?: string } | undefined} The original page, or
 *   undefined when the URL is not a Session Flow redirect.
 */
export function readRedirectTarget(
  url: string | undefined,
): { url: string; title?: string } | undefined {
  if (!url || !isSessionFlowRedirectUrl(url)) return undefined
  let params: URLSearchParams
  try {
    params = new URL(url).searchParams
  } catch {
    return undefined
  }
  const targetUrl = params.get('targetUrl')
  if (!targetUrl) return undefined
  return { url: targetUrl, title: params.get('targetTitle') || undefined }
}

/**
 * Resolves the url and title to store for a tab, unwrapping the redirect page
 * so a restored privileged tab keeps its own identity in the session tree.
 *
 * @param {string | undefined} url - The live browser tab URL.
 * @param {string | undefined} title - The live browser tab title.
 * @returns {{ url?: string; title?: string }} The identity to store.
 */
export function storedTabIdentity(
  url: string | undefined,
  title: string | undefined,
): { url?: string; title?: string } {
  const target = readRedirectTarget(url)
  if (!target) return { url, title }
  return { url: target.url, title: target.title ?? title }
}

function isValidAbsoluteUrl(value: string): boolean {
  try {
    new URL(value)
    return true
  } catch {
    return false
  }
}

export function restorableWindowBounds(
  position: WindowPosition | undefined,
): Pick<
  browser.windows._CreateCreateData,
  'left' | 'top' | 'width' | 'height'
> {
  const bounds: Pick<
    browser.windows._CreateCreateData,
    'left' | 'top' | 'width' | 'height'
  > = {}
  if (!position) return bounds

  if (Number.isFinite(position.left)) bounds.left = position.left
  if (Number.isFinite(position.top)) bounds.top = position.top
  if (Number.isFinite(position.width) && position.width > 0) {
    bounds.width = position.width
  }
  if (Number.isFinite(position.height) && position.height > 0) {
    bounds.height = position.height
  }
  return bounds
}

/**
 * Creates a new unique identifier (UUID), ensuring it does not exist in the provided set.
 * Additionally, the new UUID is added to the existing set.
 *
 */
export function createUid(existing: Set<string>): string {
  // Try built-in Web Crypto first
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    const c = crypto as Crypto & { randomUUID?: () => string }
    for (let i = 0; i < 3; i++) {
      const uuid = c.randomUUID ? c.randomUUID() : undefined
      if (uuid && !existing.has(uuid)) {
        existing.add(uuid)
        return uuid
      }
    }
  }

  // Fallback mechanism
  for (let i = 0; i < 3; i++) {
    const fallback =
      'uid-' +
      Date.now().toString(36) +
      '-' +
      Math.floor(Math.random() * 0xfffff).toString(36)
    existing.add(fallback)
    return fallback
  }

  // As a last resort, return a non-unique ID (should not happen)
  const nonUniqueId = 'uid-nonunique-' + Date.now().toString(36)
  existing.add(nonUniqueId)
  console.error(
    'Failed to generate unique UID, returning non-unique ID:',
    nonUniqueId,
  )
  return nonUniqueId
}

// Edit text normalization and truncation utilities

export type EditTextKind = 'window-title' | 'custom-label' | 'note'

export function truncateText(value: string, maxLength: number): string {
  return Array.from(value).slice(0, maxLength).join('')
}

export function normalizeEditTextValue(
  kind: EditTextKind,
  value: string,
): string | undefined {
  const maxLength = kind === 'note' ? 500 : 150
  if (kind === 'note') {
    return value.trim().length === 0 ? '' : truncateText(value, maxLength)
  }

  const normalized = truncateText(value.trim(), maxLength)
  return kind === 'custom-label' && normalized.length === 0
    ? undefined
    : normalized
}

/**
 * Wraps an async task so overlapping calls collapse. A call while the task is
 * idle starts it at once. Calls while it runs share one follow-up run that
 * starts after it, so a burst of N calls costs at most two runs and the last
 * caller still sees the latest state.
 */
export function coalesceWhileRunning(
  task: () => Promise<void>,
): () => Promise<void> {
  let running: Promise<void> | undefined
  let queued: Promise<void> | undefined

  const start = (): Promise<void> => {
    // Starting on a microtask means `run` is assigned before `finally` reads it.
    const run: Promise<void> = Promise.resolve()
      .then(task)
      .finally(() => {
        if (running === run) running = undefined
      })
    running = run
    return run
  }

  return () => {
    if (queued) return queued
    if (!running) return start()
    const follow = running
      .catch(() => undefined)
      .then(() => {
        queued = undefined
        return start()
      })
    queued = follow
    return follow
  }
}
