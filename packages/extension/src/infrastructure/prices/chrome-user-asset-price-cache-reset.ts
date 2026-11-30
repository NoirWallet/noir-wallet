import {
  getAssetPriceCacheStorageKey,
  resetAssetPriceCacheStorage
} from './chrome-asset-price-cache-scope'
import { DEFI_LLAMA_MARKET_CACHE_STORAGE_KEY } from './chrome-defi-llama-market-cache'
import {
  FOUR_MEME_PRICE_CACHE_STORAGE_KEY,
  FOUR_MEME_QUOTE_PRICE_CACHE_STORAGE_KEY
} from './chrome-four-meme-price-cache'
import { USER_ASSET_MARKET_CACHE_STORAGE_KEY } from './chrome-user-asset-market-cache'
import { USER_ASSET_ONE_CLICK_PRICE_CACHE_STORAGE_KEY } from './chrome-user-asset-one-click-price-cache'
import { USER_ASSET_DEX_POOL_CACHE_STORAGE_KEY } from './chrome-user-asset-pool-cache'

export function clearUserAssetPriceCaches(): Promise<void> {
  const keys = [
    USER_ASSET_DEX_POOL_CACHE_STORAGE_KEY,
    USER_ASSET_MARKET_CACHE_STORAGE_KEY,
    USER_ASSET_ONE_CLICK_PRICE_CACHE_STORAGE_KEY,
    FOUR_MEME_PRICE_CACHE_STORAGE_KEY,
    FOUR_MEME_QUOTE_PRICE_CACHE_STORAGE_KEY,
    DEFI_LLAMA_MARKET_CACHE_STORAGE_KEY
  ]
  return resetAssetPriceCacheStorage(
    keys.flatMap(key => [
      key,
      getAssetPriceCacheStorageKey('mainnet', key),
      getAssetPriceCacheStorageKey('testnet', key)
    ])
  )
}
