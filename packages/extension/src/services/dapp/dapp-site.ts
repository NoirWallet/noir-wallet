import { parseDappSiteKey } from '@/core/dapp/site-scope'
import type { Translator } from '@/i18n/translator'

export interface DAppSite {
  readonly origin: string
  readonly domain: string
  readonly embeddingHost?: string
  readonly pageUrl: string
  readonly favicon?: string
}

function presentFavicon(data: unknown): string | undefined {
  if (!data || typeof data !== 'object' || !('favicon' in data)) return undefined
  if (typeof data.favicon !== 'string' || data.favicon.length === 0) return undefined
  const favicon = data.favicon
  if (favicon.startsWith('data:image/')) return favicon
  try {
    const parsed = new URL(favicon)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return favicon
  } catch {
    return undefined
  }
  return undefined
}

function faviconPageUrl(origin: string, data: unknown): string {
  if (!data || typeof data !== 'object' || !('faviconPageUrl' in data)) return origin
  if (typeof data.faviconPageUrl !== 'string') return origin
  try {
    const page = new URL(data.faviconPageUrl)
    if (page.origin !== origin || page.username || page.password || page.protocol === 'blob:') {
      return origin
    }
    page.search = ''
    page.hash = ''
    return page.href
  } catch {
    return origin
  }
}

export function presentDAppSite(key: unknown, data?: unknown): DAppSite | null {
  if (typeof key !== 'string') return null
  try {
    const { origin, topOrigin } = parseDappSiteKey(key)
    const host = new URL(origin).host
    const embeddingHost = topOrigin === origin ? undefined : new URL(topOrigin).host
    const favicon = presentFavicon(data)
    return {
      origin,
      domain: host === embeddingHost ? origin : host,
      embeddingHost: host === embeddingHost ? topOrigin : embeddingHost,
      pageUrl: faviconPageUrl(origin, data),
      ...(favicon ? { favicon } : {})
    }
  } catch {
    return null
  }
}

export function dappSiteLabel(site: DAppSite, t: Translator): string {
  return site.embeddingHost
    ? `${site.domain} · ${t('dapp.embeddedBy', { host: site.embeddingHost })}`
    : site.domain
}
