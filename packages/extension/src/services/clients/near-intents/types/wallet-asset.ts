import type { AssetDefinitionInput } from '@/core/chains/registry'
import type { MarketAssetId } from '@/core/prices'

export interface IntentsWalletAssetDescriptor {
  readonly assetId: string
  readonly chainId: string
  readonly namespace: 'slip44' | 'token' | 'nep141'
  readonly reference: string
  readonly kind: 'native' | 'token'
}

export interface IntentsProtocolAssetPreference {
  readonly assetId: string
  readonly visibleByDefault: boolean
}

export interface IntentsProtocolAssetPriceMapping {
  readonly assetId: string
  readonly marketAssetId: MarketAssetId
  readonly sourceAssetId: string
}

export interface IntentsWalletAssetCatalogEntry extends IntentsWalletAssetDescriptor {
  readonly protocolAssetId: string
  readonly blockchain: string
  readonly symbol: string
  readonly decimals: number
  readonly iconUrl?: string
  readonly visibleByDefault: boolean
}

export interface IntentsWalletAssetCatalog {
  readonly entries: readonly IntentsWalletAssetCatalogEntry[]
  readonly definitions: readonly AssetDefinitionInput[]
  readonly preferences: readonly IntentsProtocolAssetPreference[]
  readonly priceMappings: readonly IntentsProtocolAssetPriceMapping[]
}
