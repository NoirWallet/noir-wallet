import type { Network } from '@/types'
import { normalizePriceAssetId, type AssetPriceReadModel } from './asset-price'

export const ASSET_PRICE_PORT = 'noir:asset-prices'
export const ASSET_PRICE_ALARM = 'noir:asset-prices:refresh'
export const ASSET_PRICE_CHECK_MS = 60_000
export const MAXIMUM_PICKER_PRICE_ITEMS = 50

export type AssetPriceDemand =
  | { readonly kind: 'assets' }
  | { readonly kind: 'swap'; readonly assetIds: readonly [string | undefined, string | undefined] }

export type AssetPricePortMessage = { readonly network: Network } & (
  | {
      readonly kind: 'demand'
      readonly visible: boolean
      readonly assets: boolean
      readonly swapAssetIds: readonly string[]
    }
  | { readonly kind: 'picker'; readonly assetIds: readonly string[] }
)

function readAssetIds(value: unknown, limit: number): string[] | null {
  if (!Array.isArray(value) || value.length > limit) return null
  const ids = new Set<string>()
  for (const id of value) {
    if (typeof id !== 'string' || id.length > 800) return null
    try {
      ids.add(normalizePriceAssetId(id))
    } catch {
      return null
    }
  }
  return [...ids]
}

export function parseAssetPricePortMessage(value: unknown): AssetPricePortMessage | null {
  if (!value || typeof value !== 'object' || !('network' in value) || !('kind' in value))
    return null
  const { network, kind } = value
  if (network !== 'mainnet' && network !== 'testnet') return null
  if (
    kind === 'demand' &&
    'visible' in value &&
    typeof value.visible === 'boolean' &&
    'assets' in value &&
    typeof value.assets === 'boolean' &&
    'swapAssetIds' in value
  ) {
    const swapAssetIds = readAssetIds(value.swapAssetIds, 2)
    return (
      swapAssetIds && { kind, network, visible: value.visible, assets: value.assets, swapAssetIds }
    )
  }
  if (kind === 'picker' && 'assetIds' in value) {
    const assetIds = readAssetIds(value.assetIds, MAXIMUM_PICKER_PRICE_ITEMS)
    return assetIds && { kind, network, assetIds }
  }
  return null
}

export interface AssetPriceSnapshot {
  readonly network: Network
  readonly revision: number
  readonly prices: AssetPriceReadModel | null
}
