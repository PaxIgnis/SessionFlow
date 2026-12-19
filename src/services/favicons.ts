import { FAVICON_CACHE_STORAGE_KEY } from '@/defaults/constants'
import { DEFAULT_FAVICON_URL } from '@/defaults/favicons'
import { Settings } from '@/services/settings'
import { coalesceWhileRunning, isChromiumNewTabUrl } from '@/services/utils'
import {
  FaviconCacheEntry,
  FaviconCacheEnvelope,
  FaviconReference,
  FaviconStorageConfig,
} from '@/types/favicons'
import { shallowReactive, toRaw } from 'vue'

type FaviconTabSource = Pick<browser.tabs.Tab, 'url' | 'favIconUrl'> & {
  id?: number
  incognito?: boolean
}

interface FaviconImageFetchResult {
  dataUrl?: string
  allowFallback: boolean
}

const FAVICON_PERMISSION_ORIGINS = ['http://*/*', 'https://*/*']
const FAVICON_FETCH_TIMEOUT_MS = 10_000
const MAX_FAVICON_BYTES = 1024 * 1024
export const FAVICON_FETCH_CONCURRENCY = 6
const PRIVATE_BROWSING_ICON = '/icons/private-browsing.svg'
const FIREFOX_INTERNAL_PAGE_ICON_PREFIX = '/icons/firefox/'

/**
 * Icons for Firefox's own pages.
 *
 * Firefox reports a favIconUrl for most about: pages as a privileged URL.
 * Extension pages cannot load every one of those URLs, so the tree uses
 * bundled Firefox artwork. This also gives saved and closed tabs the
 * same icon as currently open tabs.
 */
export const PRIVILEGED_PAGE_ICONS: ReadonlyArray<
  readonly [prefix: string, iconUrl: string]
> = [
  ['chrome://browser/content/blanktab.html', '/icons/firefox/firefox.svg'],
  ['about:blank', '/icons/firefox/firefox.svg'],
  ['about:addons', '/icons/firefox/addons.svg'],
  ['about:debugging', '/icons/firefox/developer.svg'],
  ['about:preferences', '/icons/firefox/settings.svg'],
  ['about:config', '/icons/firefox/settings.svg'],
  ['about:processes', '/icons/firefox/performance.svg'],
  ['about:protections', '/icons/firefox/dashboard.svg'],
  ['about:sessionrestore', '/icons/firefox/info.svg'],
  ['about:logins', '/icons/firefox/firefox.svg'],
  ['about:profiles', '/icons/firefox/firefox.svg'],
  ['about:support', '/icons/firefox/firefox.svg'],
  ['about:newtab', '/icons/firefox/firefox.svg'],
  ['about:home', '/icons/firefox/firefox.svg'],
  ['about:about', '/icons/firefox/firefox.svg'],
  ['about:studies', '/icons/firefox/firefox.svg'],
  ['about:keyboard', '/icons/firefox/keyboard.svg'],
  ['about:profiling', '/icons/firefox/profiler.svg'],
  // Firefox's icon here is full colour, so it is not drawn as a mask.
  ['about:privatebrowsing', PRIVATE_BROWSING_ICON],
]

/** Resolves the Firefox-supplied icon for a privileged page, if there is one. */
export function privilegedPageIcon(url: string): string | undefined {
  // Opens as a Firefox new tab, so show the new-tab icon.
  if (isChromiumNewTabUrl(url)) return '/icons/firefox/firefox.svg'
  const internalPage = url.startsWith('about:') || url.startsWith('chrome:')
  if (!internalPage) return undefined
  return (
    PRIVILEGED_PAGE_ICONS.find(([prefix]) => url.startsWith(prefix))?.[1] ??
    DEFAULT_FAVICON_URL
  )
}

export function isFirefoxInternalPageIcon(url: string): boolean {
  return url.startsWith(FIREFOX_INTERNAL_PAGE_ICON_PREFIX)
}

export function firefoxInternalPageIconStyle(
  url: string,
): Record<string, string> {
  return {
    '--firefox-internal-page-icon-mask': `url("${url}")`,
  }
}

/** How many of a set of page URLs' domains have a cached favicon. */
export interface FaviconDomainSummary {
  /** Distinct web domains among the URLs. */
  domains: number
  /** Domains among them with no cached favicon. */
  missing: number
}

/**
 * Lets at most `limit` tasks run at once, across every caller. Tasks start
 * synchronously while a slot is free; the rest wait their turn.
 */
class ConcurrencyLimit {
  private active = 0
  private readonly waiting: Array<() => void> = []

  constructor(private readonly limit: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    while (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiting.push(resolve))
    }
    this.active += 1
    try {
      return await task()
    } finally {
      this.active -= 1
      this.waiting.shift()?.()
    }
  }
}

/**
 * Replaces a broken favicon without retaining state from the URL that failed.
 */
export function onFaviconError(event: Event): void {
  const image = event.currentTarget as HTMLImageElement
  if (image.getAttribute('src') === DEFAULT_FAVICON_URL) return
  image.src = DEFAULT_FAVICON_URL
}

export class FaviconService {
  private static readonly DEFAULT_CONFIG: FaviconStorageConfig = {
    expiryDays: 7,
    storageKey: FAVICON_CACHE_STORAGE_KEY,
  }

  private cache: Map<string, FaviconCacheEntry>
  private faviconlessPages = new Set<string>()
  private config: FaviconStorageConfig
  private initialized = false
  private initPromise: Promise<void> | undefined
  private readonly inFlightImageFetches = new Map<
    string,
    Promise<FaviconImageFetchResult>
  >()
  private readonly domainGenerations = new Map<string, number>()
  // Shared by every bulk fetch, so a startup refresh and snapshot fetches
  // running together still stay within the cap.
  private readonly bulkFetchLimit = new ConcurrencyLimit(
    FAVICON_FETCH_CONCURRENCY,
  )
  /*
   * Change counters per domain and per faviconless page. getFavicon reads the
   * entry for its own key, so a row re-renders only when its icon changes.
   */
  private readonly domainVersions = shallowReactive(new Map<string, number>())
  private readonly pageVersions = shallowReactive(new Map<string, number>())
  private readonly coalescedReload = coalesceWhileRunning(async () => {
    await this.loadCacheFromStorage()
    this.initialized = true
  })

  constructor(
    config?: FaviconStorageConfig,
    cache?: Map<string, FaviconCacheEntry>,
  ) {
    this.config = { ...FaviconService.DEFAULT_CONFIG, ...config }
    this.cache = cache ? cache : new Map()
  }

  /**
   * Initializes the service by loading persisted cache.
   *
   * @returns {Promise<void>} - A promise that resolves when initialization is complete
   */
  public async init(): Promise<void> {
    if (this.initialized) return
    if (!this.initPromise) {
      this.initPromise = this.loadCacheFromStorage()
    }
    try {
      await this.initPromise
      this.initialized = true
    } finally {
      this.initPromise = undefined
    }
  }

  /**
   * Reloads the persisted cache, replacing any in-memory entries.
   * This is used by extension views after the background refreshes favicons.
   * Requests that arrive during a reload share one follow-up read.
   */
  public reloadCacheFromStorage(): Promise<void> {
    return this.coalescedReload()
  }

  public async hasFetchPermissions(): Promise<boolean> {
    try {
      return await browser.permissions.contains({
        origins: FAVICON_PERMISSION_ORIGINS,
      })
    } catch (error) {
      console.error('Failed to check favicon host permissions', error)
      return false
    }
  }

  public async requestFetchPermissions(): Promise<boolean> {
    try {
      return await browser.permissions.request({
        origins: FAVICON_PERMISSION_ORIGINS,
      })
    } catch (error) {
      console.error('Failed to request favicon host permissions', error)
      return false
    }
  }

  /**
   * Loads the favicon cache from the browser storage
   *
   * @returns {Promise<void>} - A promise that resolves when the cache has been loaded
   */
  private async loadCacheFromStorage() {
    try {
      const cached = await browser.storage.local.get(this.config.storageKey)
      if (!cached?.[this.config.storageKey]) return
      const parsedCache = JSON.parse(cached[this.config.storageKey]) as unknown
      const entries = this.readPersistedEntries(parsedCache)
      if (!entries) return

      const previous = new Map(this.cache)
      this.cache.clear()
      entries.forEach((entry) => this.cache.set(entry.url, entry))
      for (const [domain, entry] of this.cache) {
        if (previous.get(domain)?.dataUrl !== entry.dataUrl)
          this.touchDomain(domain)
      }
      for (const domain of previous.keys()) {
        if (!this.cache.has(domain)) this.touchDomain(domain)
      }
    } catch (error) {
      console.error('Failed to load favicon cache from storage', error)
    }
  }

  private readPersistedEntries(
    value: unknown,
  ): FaviconCacheEntry[] | undefined {
    let entries: unknown[]
    if (Array.isArray(value)) {
      entries = value
    } else if (
      typeof value === 'object' &&
      value !== null &&
      (value as { version?: unknown }).version === 1 &&
      Array.isArray((value as { entries?: unknown }).entries)
    ) {
      entries = (value as FaviconCacheEnvelope).entries
    } else {
      return undefined
    }

    return entries.filter((entry): entry is FaviconCacheEntry =>
      this.isValidCacheEntry(entry),
    )
  }

  private isValidCacheEntry(value: unknown): value is FaviconCacheEntry {
    if (typeof value !== 'object' || value === null) return false
    const entry = value as Partial<FaviconCacheEntry>
    return (
      typeof entry.url === 'string' &&
      this.isDomain(entry.url) &&
      typeof entry.dataUrl === 'string' &&
      /^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,.+$/i.test(entry.dataUrl) &&
      typeof entry.timestamp === 'number' &&
      Number.isFinite(entry.timestamp) &&
      entry.timestamp >= 0
    )
  }

  private isDomain(value: string): boolean {
    if (value === '' || value.includes('/') || value.includes(':')) return false
    try {
      return new URL(`https://${value}`).hostname === value
    } catch {
      return false
    }
  }

  /**
   * Updates the favicon cache to include all favicons from open tabs
   *
   */
  public warmCacheFromTabs(tabs: Iterable<FaviconTabSource>) {
    Array.from(tabs).forEach((tab) => {
      if (!tab.url || !tab.favIconUrl) return
      if (tab.incognito && !Settings.values.cachePrivateTabFavicons) return
      if (!this.isWebUrl(tab.url)) return
      const domain = this.getDomainFromUrl(tab.url)
      // If the tab has a favicon and the tab's domain is not already in the cache, add it
      if (domain && !this.cache.has(domain)) {
        void this.updateFavicon(tab.favIconUrl, tab as browser.tabs.Tab)
      }
    })
  }

  /**
   * Saves the favicon cache to the browser storage
   *
   * @returns {Promise<void>} - A promise that resolves when the cache has been saved
   */
  public async saveCacheToStorage() {
    console.log('Saving favicon cache to storage')
    try {
      await browser.storage.local.set({
        [this.config.storageKey]: JSON.stringify({
          version: 1,
          entries: Array.from(this.cache.values()).filter((entry) =>
            this.isValidCacheEntry(entry),
          ),
        } satisfies FaviconCacheEnvelope),
      })
    } catch (error) {
      console.error('Failed to save favicon cache to storage', error)
    }
  }

  /** Returns a copy of every valid cache entry, for backups. */
  public async exportCacheEntries(): Promise<FaviconCacheEntry[]> {
    await this.init()
    return Array.from(this.cache.values())
      .filter((entry) => this.isValidCacheEntry(entry))
      .map((entry) => ({ ...entry }))
  }

  /**
   * Adds entries from a backup. An entry replaces a cached one for the same
   * domain only when it is newer, so restoring never rolls an icon back.
   *
   * @returns the number of entries added or replaced
   */
  public async mergeCacheEntries(
    entries: readonly FaviconCacheEntry[],
  ): Promise<number> {
    await this.init()
    let merged = 0
    for (const entry of entries) {
      if (!this.isValidCacheEntry(entry)) continue
      const current = this.cache.get(entry.url)
      if (current && current.timestamp >= entry.timestamp) continue
      this.cache.set(entry.url, {
        url: entry.url,
        dataUrl: entry.dataUrl,
        timestamp: entry.timestamp,
      })
      this.touchDomain(entry.url)
      merged += 1
    }
    if (merged > 0) await this.saveCacheToStorage()
    return merged
  }

  /**
   * Fetches and stores the favicon for a given URL
   *
   * @param url - The URL to fetch the favicon for
   */
  public async fetchAndStoreFavicon(url: string): Promise<void> {
    try {
      if (!this.isWebUrl(url)) {
        return
      }

      const domain = this.getDomainFromUrl(url)
      if (!domain) {
        return
      }

      const parsedUrl = new URL(url)
      const faviconUrl = `${parsedUrl.protocol}//${domain}/favicon.ico`
      await this.updateFavicon(faviconUrl, { url } as browser.tabs.Tab)
    } catch (error) {
      console.error('Failed to fetch favicon for URL', error, url)
    }
  }

  /**
   * Gets the favicon data URL for a given URL (domain) from the cache.
   *
   * @param {string} url - The URL to get the favicon for
   * @returns {Promise<string>} - A promise that resolves with the favicon data URL
   */
  public getFavicon(url: string, privateTab: boolean = false): string {
    if (privateTab && !Settings.values.cachePrivateTabFavicons) {
      return PRIVATE_BROWSING_ICON
    }
    // Firefox's own pages carry an icon the domain cache cannot hold, so they
    // resolve from the static table before anything else.
    const privilegedIcon = privilegedPageIcon(url)
    if (privilegedIcon) return privilegedIcon
    // Track this page and its domain, so only rows showing them re-render.
    void this.pageVersions.get(url)
    if (this.faviconlessPages.has(url)) return DEFAULT_FAVICON_URL
    const domain = this.getDomainFromUrl(url)
    if (!domain) return DEFAULT_FAVICON_URL
    void this.domainVersions.get(domain)
    const entry = this.cache.get(domain)
    if (entry && entry.dataUrl && entry.dataUrl !== '') {
      return entry.dataUrl
    }
    return DEFAULT_FAVICON_URL
  }

  /** Removes cached domains referenced by private items but no normal items. */
  public removePrivateOnlyEntries(
    references: Iterable<FaviconReference>,
  ): string[] {
    const privateDomains = new Set<string>()
    const normalDomains = new Set<string>()
    for (const reference of references) {
      const domain = this.getDomainFromUrl(reference.url)
      if (!domain) continue
      ;(reference.incognito ? privateDomains : normalDomains).add(domain)
    }

    const removed: string[] = []
    for (const domain of privateDomains) {
      if (!normalDomains.has(domain) && this.cache.delete(domain)) {
        this.touchDomain(domain)
        removed.push(domain)
      }
    }
    return removed
  }

  /** Removes one affected domain after its final tree reference disappears. */
  public removeDomainIfUnreferenced(
    pageUrl: string,
    references: Iterable<FaviconReference>,
  ): boolean {
    const domain = this.getDomainFromUrl(pageUrl)
    if (!domain) return false
    for (const reference of references) {
      if (this.getDomainFromUrl(reference.url) === domain) return false
    }
    if (!this.cache.delete(domain)) return false
    this.touchDomain(domain)
    return true
  }

  /**
   * Prevents a domain-level cached favicon from being shown for a specific page
   * that Firefox has authoritatively reported as faviconless.
   */
  public markPageWithoutFavicon(url: string): void {
    if (!this.isWebUrl(url) || this.faviconlessPages.has(url)) return
    this.faviconlessPages.add(url)
    this.touchPage(url)
  }

  /**
   * Fetches favicons for URL domains that are not already in the cache.
   *
   * @param urls - Iterable of web page URLs
   */
  public async fetchMissingFavicons(urls: Iterable<string>): Promise<void> {
    // create list of domains from URL list, remove duplicates and domains that are already in the cache
    const firstUrlByDomain = new Map<string, string>()
    Array.from(urls).forEach((url) => {
      if (!url) return
      if (!this.isWebUrl(url)) return
      const domain = this.getDomainFromUrl(url)
      if (domain && !this.cache.has(domain) && !firstUrlByDomain.has(domain)) {
        firstUrlByDomain.set(domain, url)
      }
    })

    await Promise.allSettled(
      Array.from(firstUrlByDomain.values()).map((url) =>
        this.bulkFetchLimit.run(() => this.fetchAndStoreFavicon(url)),
      ),
    )
    await this.saveCacheToStorage()
  }

  /**
   * Counts the web domains among the URLs and how many have no cached icon.
   * Reactive: a computed that calls it updates when one of those domains is
   * cached or removed.
   */
  public summarizeFaviconDomains(urls: Iterable<string>): FaviconDomainSummary {
    const domains = this.getFirstWebUrlByDomain(urls)
    let missing = 0
    for (const domain of domains.keys()) {
      void this.domainVersions.get(domain)
      if (!this.cache.get(domain)?.dataUrl) missing += 1
    }
    return { domains: domains.size, missing }
  }

  /**
   * Refreshes each missing or expired favicon represented by the supplied URLs.
   * Open-tab favicon URLs are preferred because they reflect the icon Firefox is
   * currently displaying. Saved tabs fall back to fetching from their page.
   *
   * @param urls - Page URLs represented in the session tree
   * @param maxAgeMs - Maximum cache-entry age before it is considered expired
   * @param openTabs - Current browser tabs whose favicon URLs may be reused
   * @param now - Current time, injectable for deterministic scheduling/tests
   * @returns Cache entries that were successfully added or replaced
   */
  public async refreshFavicons(
    urls: Iterable<string>,
    maxAgeMs: number,
    openTabs: Iterable<FaviconTabSource> = [],
    now: number = Date.now(),
  ): Promise<FaviconCacheEntry[]> {
    const firstUrlByDomain = this.getFirstWebUrlByDomain(urls)
    const dueDomains = new Set<string>()

    firstUrlByDomain.forEach((_url, domain) => {
      const entry = this.cache.get(domain)
      if (
        !entry ||
        !Number.isFinite(entry.timestamp) ||
        now - entry.timestamp >= maxAgeMs
      ) {
        dueDomains.add(domain)
      }
    })

    if (dueDomains.size === 0) return []

    const liveTabByDomain = new Map<string, FaviconTabSource>()
    Array.from(openTabs)
      .map((tab, order) => ({ tab, order }))
      .sort(
        (left, right) =>
          (left.tab.id ?? Number.MAX_SAFE_INTEGER) -
            (right.tab.id ?? Number.MAX_SAFE_INTEGER) ||
          left.order - right.order,
      )
      .forEach(({ tab }) => {
        if (!tab.url || !tab.favIconUrl || !this.isWebUrl(tab.url)) return
        if (!this.canUseFaviconUrl(tab.favIconUrl)) return
        const domain = this.getDomainFromUrl(tab.url)
        if (domain && dueDomains.has(domain) && !liveTabByDomain.has(domain)) {
          liveTabByDomain.set(domain, tab)
        }
      })

    const previousEntries = new Map<string, FaviconCacheEntry | undefined>()
    dueDomains.forEach((domain) =>
      previousEntries.set(domain, this.cache.get(domain)),
    )

    await Promise.allSettled(
      Array.from(dueDomains).map((domain) =>
        this.bulkFetchLimit.run(() => {
          const liveTab = liveTabByDomain.get(domain)
          if (liveTab?.favIconUrl) {
            return this.updateFavicon(
              liveTab.favIconUrl,
              liveTab as browser.tabs.Tab,
            )
          }
          return this.fetchAndStoreFavicon(firstUrlByDomain.get(domain)!)
        }),
      ),
    )
    await this.saveCacheToStorage()

    return Array.from(dueDomains).flatMap((domain) => {
      const entry = this.cache.get(domain)
      return entry && entry !== previousEntries.get(domain) ? [entry] : []
    })
  }

  /**
   * Finds the next time a favicon represented by the supplied URLs expires.
   * Already-due or missing entries are retried after one full interval so a
   * failed network request cannot create a tight alarm loop.
   */
  public getNextRefreshAt(
    urls: Iterable<string>,
    maxAgeMs: number,
    now: number = Date.now(),
  ): number | undefined {
    if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return undefined

    const firstUrlByDomain = this.getFirstWebUrlByDomain(urls)
    let nextRefreshAt: number | undefined
    let hasDueEntry = false

    firstUrlByDomain.forEach((_url, domain) => {
      const entry = this.cache.get(domain)
      if (!entry || !Number.isFinite(entry.timestamp)) {
        hasDueEntry = true
        return
      }

      const expiresAt = entry.timestamp + maxAgeMs
      if (expiresAt <= now) {
        hasDueEntry = true
        return
      }

      nextRefreshAt = Math.min(nextRefreshAt ?? expiresAt, expiresAt)
    })

    if (hasDueEntry) {
      nextRefreshAt = Math.min(nextRefreshAt ?? now + maxAgeMs, now + maxAgeMs)
    }

    return nextRefreshAt
  }

  /**
   * Updates the favicon in the cache for the given tab
   *
   * @param {string} favIconUrl - The data URL of the favicon
   * @param {browser.tabs.Tab} tab - The tab to update the favicon for
   * @param {string} url - The URL of the tab to update the favicon for (used if tab.url is undefined)
   * @returns {Promise<void>} - A promise that resolves when the favicon has been updated
   */
  public async updateFavicon(
    favIconUrl: string,
    tab?: browser.tabs.Tab,
    url?: string,
  ): Promise<void> {
    try {
      if (tab?.incognito && !Settings.values.cachePrivateTabFavicons) return
      const pageUrl = tab?.url || url
      if (pageUrl && this.faviconlessPages.delete(pageUrl))
        this.touchPage(pageUrl)
      // extract the domain from the URL
      const domain = this.getDomainFromUrl(pageUrl!)
      if (!domain) return
      const generation = (this.domainGenerations.get(domain) ?? 0) + 1
      this.domainGenerations.set(domain, generation)

      // If the favicon URL is a data URL, store it directly
      if (favIconUrl.startsWith('data:')) {
        if (!this.isValidDataImageUrl(favIconUrl)) return
        const faviconData: FaviconCacheEntry = {
          dataUrl: favIconUrl,
          timestamp: Date.now(),
          url: domain,
        }
        if (this.domainGenerations.get(domain) === generation) {
          this.cache.set(domain, faviconData)
          this.touchDomain(domain)
        }
        return
      }

      if (!this.isSupportedFaviconSource(favIconUrl)) {
        return
      }
      if (this.isWebUrl(favIconUrl) && !(await this.hasFetchPermissions())) {
        return
      }

      await this.fetchAndCacheFavicon(
        domain,
        favIconUrl,
        tab?.url || url,
        generation,
      )
    } catch (error) {
      console.error('Failed to update favicon', error, favIconUrl)
    }
  }

  private async fetchAndCacheFavicon(
    domain: string,
    favIconUrl: string,
    pageUrl?: string,
    generation?: number,
  ): Promise<void> {
    try {
      const imageResult = await this.fetchImageAsDataUrl(favIconUrl)
      const dataUrl = imageResult.dataUrl
      if (!dataUrl || dataUrl === '') {
        if (!imageResult.allowFallback) return
        if (
          generation !== undefined &&
          this.domainGenerations.get(domain) !== generation
        ) {
          return
        }
        const fallbackDataUrl = await this.fetchFaviconFromHtmlFallback(
          domain,
          pageUrl,
        )
        if (!fallbackDataUrl || fallbackDataUrl === '') {
          return
        }

        const faviconData: FaviconCacheEntry = {
          dataUrl: fallbackDataUrl,
          timestamp: Date.now(),
          url: domain,
        }
        if (
          generation === undefined ||
          this.domainGenerations.get(domain) === generation
        ) {
          this.cache.set(domain, faviconData)
          this.touchDomain(domain)
        }
        return
      }

      const faviconData: FaviconCacheEntry = {
        dataUrl,
        timestamp: Date.now(),
        url: domain,
      }
      if (
        generation === undefined ||
        this.domainGenerations.get(domain) === generation
      ) {
        this.cache.set(domain, faviconData)
        this.touchDomain(domain)
      }
    } catch (error) {
      console.error('Failed to update favicon', error, favIconUrl)
    }
  }

  private async fetchImageAsDataUrl(
    url: string,
  ): Promise<FaviconImageFetchResult> {
    const existing = this.inFlightImageFetches.get(url)
    if (existing) return existing

    const request = this.performImageFetch(url)
    this.inFlightImageFetches.set(url, request)
    try {
      return await request
    } finally {
      if (this.inFlightImageFetches.get(url) === request) {
        this.inFlightImageFetches.delete(url)
      }
    }
  }

  private async performImageFetch(
    url: string,
  ): Promise<FaviconImageFetchResult> {
    const controller = new AbortController()
    const timeout = setTimeout(
      () => controller.abort(),
      FAVICON_FETCH_TIMEOUT_MS,
    )
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        cache: 'no-store',
        credentials: 'omit',
      })
      if (!response.ok) {
        return { allowFallback: true }
      }

      const sourceProtocol = new URL(url).protocol
      const finalUrl = response.url || url
      const finalProtocol = new URL(finalUrl).protocol
      if (
        sourceProtocol !== 'blob:' &&
        finalProtocol !== 'http:' &&
        finalProtocol !== 'https:'
      ) {
        return { allowFallback: true }
      }

      const contentLength = Number(response.headers?.get('content-length'))
      if (Number.isFinite(contentLength) && contentLength > MAX_FAVICON_BYTES) {
        return { allowFallback: true }
      }

      const blob = await response.blob()
      if (blob.size === 0 || blob.size > MAX_FAVICON_BYTES) {
        return { allowFallback: true }
      }
      const responseMime =
        response.headers?.get('content-type')?.split(';', 1)[0].trim() ||
        blob.type
      if (!responseMime?.toLowerCase().startsWith('image/')) {
        return { allowFallback: true }
      }
      if (!(await this.hasValidImagePayload(blob, responseMime))) {
        return { allowFallback: true }
      }

      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onloadend = () => resolve(reader.result as string)
        reader.onerror = reject
        reader.readAsDataURL(blob)
      })
      return { dataUrl, allowFallback: true }
    } catch {
      return { allowFallback: !controller.signal.aborted }
    } finally {
      clearTimeout(timeout)
    }
  }

  private async hasValidImagePayload(
    blob: Blob,
    mimeType: string,
  ): Promise<boolean> {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const normalizedMime = mimeType.toLowerCase()
    if (normalizedMime === 'image/svg+xml') {
      const text = new TextDecoder().decode(bytes.slice(0, 4096))
      return /(?:<\?xml[^>]*>\s*)?(?:<!--[^]*?-->\s*)*<svg(?:\s|>)/i.test(
        text.trimStart(),
      )
    }
    if (normalizedMime === 'image/png') {
      const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
      return signature.every((byte, index) => bytes[index] === byte)
    }
    if (normalizedMime === 'image/jpeg') {
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    }
    if (normalizedMime === 'image/gif') {
      return new TextDecoder().decode(bytes.slice(0, 4)) === 'GIF8'
    }
    if (normalizedMime === 'image/webp') {
      return (
        new TextDecoder().decode(bytes.slice(0, 4)) === 'RIFF' &&
        new TextDecoder().decode(bytes.slice(8, 12)) === 'WEBP'
      )
    }
    if (
      normalizedMime === 'image/x-icon' ||
      normalizedMime === 'image/vnd.microsoft.icon'
    ) {
      return (
        bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0
      )
    }
    return bytes.length > 0
  }

  private isValidDataImageUrl(url: string): boolean {
    const match = url.match(/^data:(image\/[a-z0-9.+-]+)(;base64)?,(.*)$/is)
    if (!match) return false
    try {
      const payload = match[3]
      const byteLength = match[2]
        ? atob(payload.replace(/\s/g, '')).length
        : new TextEncoder().encode(decodeURIComponent(payload)).length
      return byteLength > 0 && byteLength <= MAX_FAVICON_BYTES
    } catch {
      return false
    }
  }

  private async fetchFaviconFromHtmlFallback(
    domain: string,
    pageUrl?: string,
  ): Promise<string | undefined> {
    try {
      const candidatePageUrl =
        pageUrl && this.isWebUrl(pageUrl) ? pageUrl : `https://${domain}`

      const page = await this.fetchHtmlPage(candidatePageUrl)
      if (!page) return undefined
      const iconUrl = this.extractFaviconUrlFromHtml(
        page.html,
        page.responseUrl,
      )
      if (!iconUrl) return undefined

      return (await this.fetchImageAsDataUrl(iconUrl)).dataUrl
    } catch {
      return undefined
    }
  }

  private async fetchHtmlPage(
    url: string,
  ): Promise<{ html: string; responseUrl: string } | undefined> {
    const controller = new AbortController()
    const timeout = setTimeout(
      () => controller.abort(),
      FAVICON_FETCH_TIMEOUT_MS,
    )
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        cache: 'no-store',
        credentials: 'omit',
      })
      if (!response.ok) return undefined
      const responseUrl = response.url || url
      if (!this.isWebUrl(responseUrl)) return undefined

      const contentLength = Number(response.headers?.get('content-length'))
      if (Number.isFinite(contentLength) && contentLength > MAX_FAVICON_BYTES) {
        return undefined
      }
      const html = await response.text()
      if (new TextEncoder().encode(html).length > MAX_FAVICON_BYTES) {
        return undefined
      }
      return { html, responseUrl }
    } catch {
      return undefined
    } finally {
      clearTimeout(timeout)
    }
  }

  private extractFaviconUrlFromHtml(
    html: string,
    pageUrl: string,
  ): string | undefined {
    const document = new DOMParser().parseFromString(html, 'text/html')
    const baseHref = document.querySelector('base[href]')?.getAttribute('href')
    const baseUrl = baseHref ? new URL(baseHref, pageUrl).toString() : pageUrl
    const candidates = Array.from(document.querySelectorAll('link[rel]'))
      .map((link, order) => {
        const relTokens = (link.getAttribute('rel') ?? '')
          .toLowerCase()
          .split(/\s+/)
          .filter(Boolean)
        const href = link.getAttribute('href')
        if (
          !href ||
          !relTokens.some(
            (token) => token === 'icon' || token.endsWith('-icon'),
          )
        ) {
          return undefined
        }
        const sizes = (link.getAttribute('sizes') ?? '').toLowerCase()
        const score = sizes.split(/\s+/).reduce((largest, size) => {
          if (size === 'any') return Number.POSITIVE_INFINITY
          const match = size.match(/^(\d+)x(\d+)$/)
          if (!match) return largest
          return Math.max(largest, Number(match[1]) * Number(match[2]))
        }, 0)
        return { href, order, score }
      })
      .filter(
        (
          candidate,
        ): candidate is { href: string; order: number; score: number } =>
          candidate !== undefined,
      )
      .sort(
        (left, right) => right.score - left.score || left.order - right.order,
      )

    for (const candidate of candidates) {
      try {
        const iconUrl = new URL(candidate.href, baseUrl).toString()
        if (
          this.isValidDataImageUrl(iconUrl) ||
          this.isSupportedFaviconSource(iconUrl)
        ) {
          return iconUrl
        }
      } catch {
        // Try the next declared icon.
      }
    }
    return undefined
  }

  private getFirstWebUrlByDomain(urls: Iterable<string>): Map<string, string> {
    const firstUrlByDomain = new Map<string, string>()
    Array.from(urls).forEach((url) => {
      if (!url || !this.isWebUrl(url)) return
      const domain = this.getDomainFromUrl(url)
      if (domain && !firstUrlByDomain.has(domain)) {
        firstUrlByDomain.set(domain, url)
      }
    })
    return firstUrlByDomain
  }

  private canUseFaviconUrl(url: string): boolean {
    return this.isValidDataImageUrl(url) || this.isSupportedFaviconSource(url)
  }

  private isSupportedFaviconSource(url: string): boolean {
    try {
      const protocol = new URL(url).protocol
      return (
        protocol === 'http:' || protocol === 'https:' || protocol === 'blob:'
      )
    } catch {
      return false
    }
  }

  /**
   * Extracts the domain from a URL
   *
   * @param {string} url - The URL to extract the domain from
   * @returns {string} - The domain extracted from the URL
   */
  private touchDomain(domain: string): void {
    this.domainVersions.set(
      domain,
      (toRaw(this.domainVersions).get(domain) ?? 0) + 1,
    )
  }

  private touchPage(url: string): void {
    this.pageVersions.set(url, (toRaw(this.pageVersions).get(url) ?? 0) + 1)
  }

  private getDomainFromUrl(url: string): string {
    if (!url.trim()) return ''
    try {
      return new URL(url).hostname
    } catch {
      // Imported and saved tabs can have incomplete URLs. They have no domain
      // favicon, so use the normal fallback without logging on every render.
      return ''
    }
  }

  private isWebUrl(url: string): boolean {
    try {
      const protocol = new URL(url).protocol
      return protocol === 'http:' || protocol === 'https:'
    } catch {
      return false
    }
  }
}

export const Favicons = new FaviconService()
