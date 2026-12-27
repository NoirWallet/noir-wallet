import type { Network } from '@/types'

export const PRICE_CACHE_KEYS = {
  userAssetDexPool: 'user_asset_dex_pool_cache_v1',
  asset: 'asset_price_cache_v1',
  batch: 'rhea_asset_price_cache_v1',
  marketChange: 'asset_market_change_cache_v1',
  defiLlama: 'defi_llama_market_change_cache_v1',
  userAssetMarket: 'user_asset_market_cache_v1',
  userAssetOneClick: 'user_asset_one_click_price_cache_v1'
} as const

let resetGeneration = 0
let resetInProgress = false
const pendingMutations = new Set<Promise<void>>()

export function getAssetPriceCacheStorageKey(network: Network, key: string): string {
  return `asset-prices:${network}:${key}`
}

export async function resetAssetPriceCacheStorage(keys: string[]): Promise<void> {
  resetInProgress = true
  resetGeneration += 1
  try {
    await Promise.allSettled(pendingMutations)
    await chrome.storage.local.remove(keys)
  } finally {
    resetInProgress = false
  }
}

export class ChromeAssetPriceCacheScope {
  private readonly generation = resetGeneration
  private readonly createdDuringReset = resetInProgress

  constructor(
    private readonly network: Network,
    private readonly isCurrent: () => boolean = () => true
  ) {}

  async read(key: string): Promise<unknown> {
    const scopedKey = getAssetPriceCacheStorageKey(this.network, key)
    return (await chrome.storage.local.get(scopedKey))[scopedKey]
  }

  async write(key: string, value: unknown): Promise<void> {
    await this.mutate(() =>
      chrome.storage.local.set({ [getAssetPriceCacheStorageKey(this.network, key)]: value })
    )
  }

  async remove(key: string): Promise<void> {
    await this.mutate(() =>
      chrome.storage.local.remove(getAssetPriceCacheStorageKey(this.network, key))
    )
  }

  repository<Snapshot>(key: string, parse: (value: unknown) => Snapshot | null) {
    return {
      get: async () => parse((await this.read(key)) ?? null),
      put: (snapshot: Snapshot) => this.write(key, snapshot)
    }
  }

  private async mutate(mutation: () => Promise<void>): Promise<void> {
    if (
      resetInProgress ||
      this.createdDuringReset ||
      this.generation !== resetGeneration ||
      !this.isCurrent()
    ) {
      return
    }
    const pending = mutation()
    pendingMutations.add(pending)
    try {
      await pending
    } finally {
      pendingMutations.delete(pending)
    }
  }
}

export function clearUserAssetPriceCaches(): Promise<void> {
  const keys = [
    PRICE_CACHE_KEYS.userAssetDexPool,
    PRICE_CACHE_KEYS.userAssetMarket,
    PRICE_CACHE_KEYS.userAssetOneClick,
    'four_meme_price_cache_v1',
    'four_meme_quote_price_cache_v1',
    PRICE_CACHE_KEYS.defiLlama,
    PRICE_CACHE_KEYS.batch
  ]
  return resetAssetPriceCacheStorage([
    'coin_gecko_market_change_cache_v1',
    ...keys.flatMap(key => [
      key,
      getAssetPriceCacheStorageKey('mainnet', key),
      getAssetPriceCacheStorageKey('testnet', key)
    ])
  ])
}
