const MAX_ORIGIN_LENGTH = 2_048
const MAX_SITE_KEY_LENGTH = 2 * MAX_ORIGIN_LENGTH + '["",""]'.length

export function isDappPageUrl(url: URL | null): url is URL {
  return url?.protocol === 'https:' || (url?.protocol === 'http:' && url.hostname === 'localhost')
}

function validateOrigin(value: string, crossSite: boolean): void {
  if (typeof value !== 'string' || value.length > MAX_ORIGIN_LENGTH) {
    throw new Error('Invalid dApp origin')
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Invalid dApp origin')
  }
  if (
    url.origin !== value ||
    (crossSite ? !isDappPageUrl(url) : url.protocol !== 'https:' && url.protocol !== 'http:')
  ) {
    throw new Error('Invalid dApp origin')
  }
}

export function dappSiteKey(origin: string, topOrigin: string): string {
  const crossSite = origin !== topOrigin
  validateOrigin(origin, crossSite)
  if (!crossSite) return origin
  validateOrigin(topOrigin, true)
  return JSON.stringify([topOrigin, origin])
}

export function parseDappSiteKey(key: string): { origin: string; topOrigin: string } {
  if (typeof key !== 'string' || key.length > MAX_SITE_KEY_LENGTH) {
    throw new Error('Invalid dApp origin key')
  }
  if (!key.startsWith('[')) {
    validateOrigin(key, false)
    return { origin: key, topOrigin: key }
  }
  let pair: unknown
  try {
    pair = JSON.parse(key)
  } catch {
    throw new Error('Invalid dApp origin key')
  }
  if (!Array.isArray(pair) || pair.length !== 2 || dappSiteKey(pair[1], pair[0]) !== key) {
    throw new Error('Invalid dApp origin key')
  }
  return { origin: pair[1], topOrigin: pair[0] }
}
