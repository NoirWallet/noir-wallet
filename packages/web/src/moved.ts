/**
 * Addresses that moved within the site. Old links (posts, the wallet) still open the page, and the
 * address bar switches to the new address without a reload (App.tsx).
 */
const MOVED_PATHS: Readonly<Record<string, string>> = {
  '/shield-and-win': '/campaign',
  '/feedback-rewards': '/feedback',
  // The BN254 monitor's preview address
  '/privacy': '/BN254Monitor'
}

/** Paths with capitals, by how they come out when typed in lower case */
const CAPITALS: Readonly<Record<string, string>> = {
  '/bn254monitor': '/BN254Monitor',
  '/pqai': '/PQAI'
}

export interface Address {
  readonly path: string
  readonly search: string
  readonly hash: string
}

/** Where an address leads now; a trailing slash is left out */
export function currentAddress({
  pathname,
  search,
  hash
}: Pick<URL, 'pathname' | 'search' | 'hash'>): Address {
  const asked = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
  const path = MOVED_PATHS[asked] ?? CAPITALS[asked.toLowerCase()] ?? asked
  if (path !== '/BN254Monitor') return { path, search, hash }
  // The quantum tracker was a tab of the BN254 monitor at first: ?view=pq, #post-quantum, or
  // #chain-zcash for a chain's panel, which keeps its hash
  const query = new URLSearchParams(search)
  const chain = hash.startsWith('#chain-')
  if (query.get('view') !== 'pq' && hash !== '#post-quantum' && !chain) {
    return { path, search, hash }
  }
  query.delete('view')
  const rest = query.toString()
  return {
    path: '/PQAI',
    search: rest ? `?${rest}` : '',
    hash: hash === '#post-quantum' ? '' : hash
  }
}
