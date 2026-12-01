import type { ChromeSwapTokenCatalogCacheRepository } from '@/infrastructure/persistence/chrome-swap-token-catalog-cache'

const RETIRED_CACHE_STORAGE_NAMES = [
  'noir-public-rhea-token-catalog-v1',
  'noir-public-rhea-token-catalog-v2'
] as const

/**
 * Store persistence for prices, balances, and Swap catalogs.
 * - Price quotes, market history, and DEX pool mappings persist in chrome.storage.local.
 * - Chain balance snapshots use the IndexedDB portfolio cache. NEAR Confidential
 *   keeps its scoped balance snapshot in chrome.storage.local.
 * - R2 catalogs and icons live in background memory. Their response bytes use
 *   the browser HTTP cache. OneClick and CoinGecko data persist in chrome.storage.local.
 *
 * Startup cleanup targets retired cache entries by exact name. Account removal
 * and wallet reset use their existing scoped cleanup paths.
 */
export async function cleanRetiredStoreCaches(swapCache: ChromeSwapTokenCatalogCacheRepository) {
  const [snapshot] = await Promise.all([
    swapCache.readAndCompactRetiredRheaIcons(),
    Promise.allSettled(RETIRED_CACHE_STORAGE_NAMES.map(name => globalThis.caches?.delete(name)))
  ])
  return snapshot
}
