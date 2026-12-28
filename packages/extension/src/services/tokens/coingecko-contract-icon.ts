import { COIN_GECKO_ASSET_PLATFORMS_URL } from '@/core/prices/coingecko-platform-catalog'
import { PUBLIC_ASSET_OPTIONS, request } from '@/lib/fetch'

export function fetchCoinGeckoAssetPlatforms(): Promise<unknown> {
  return request(COIN_GECKO_ASSET_PLATFORMS_URL, {
    ...PUBLIC_ASSET_OPTIONS,
    timeoutMs: 8_000,
    maxBytes: 1024 * 1024
  })
}

export function fetchCoinGeckoContractData(platform: string, address: string): Promise<unknown> {
  return request(`https://api.coingecko.com/api/v3/coins/${platform}/contract/${address}`, {
    ...PUBLIC_ASSET_OPTIONS,
    timeoutMs: 8_000,
    maxBytes: 256 * 1_024
  })
}
