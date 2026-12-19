export interface ExternalDropItem {
  url: string
  title?: string
  /** The user's own label for the tab, shown before its title. */
  customLabel?: string
}

export interface ExternalDropPayload {
  items: ExternalDropItem[]
  firefoxTabIds: number[]
}
