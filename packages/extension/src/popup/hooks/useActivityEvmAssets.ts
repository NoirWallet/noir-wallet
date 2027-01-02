import { useEffect, useState } from 'react'
import type { DetectedEvmAssetRecord, UserEvmAssetRecord } from '@/core/chains/user-assets'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import { userEvmAssetsClient } from '@/services/tokens/user-evm-assets-client'
import { swapTokenCatalogClient } from '@/services/tokens/swap-token-catalog-client'
import {
  ChromeDetectedNearAssetCatalogRepository,
  type DetectedNearAssetRecord
} from '@/infrastructure/chains/near/near-detected-asset-catalog'
import type { Network } from '@/types'

const EMPTY_ACTIVITY_EVM_ASSETS = Object.freeze({
  userAssets: Object.freeze([]) as readonly UserEvmAssetRecord[],
  detectedAssets: Object.freeze([]) as readonly DetectedEvmAssetRecord[],
  detectedNearAssets: Object.freeze([]) as readonly DetectedNearAssetRecord[],
  catalogTokens: Object.freeze([]) as readonly SwapToken[]
})

export function useActivityEvmAssets(network: Network): Readonly<{
  userAssets: readonly UserEvmAssetRecord[]
  detectedAssets: readonly DetectedEvmAssetRecord[]
  detectedNearAssets: readonly DetectedNearAssetRecord[]
  catalogTokens: readonly SwapToken[]
}> {
  const [assets, setAssets] = useState(EMPTY_ACTIVITY_EVM_ASSETS)

  useEffect(() => {
    let cancelled = false
    void userEvmAssetsClient
      .listManaged()
      .then(result => {
        if (!cancelled)
          setAssets(current => ({
            ...current,
            userAssets: result.userAssets,
            detectedAssets: result.detectedAssets
          }))
      })
      .catch(async () => {
        const userAssets = await userEvmAssetsClient.list().catch(() => [])
        if (!cancelled) setAssets(current => ({ ...current, userAssets, detectedAssets: [] }))
      })
    void new ChromeDetectedNearAssetCatalogRepository(network)
      .list()
      .then(detectedNearAssets => {
        if (!cancelled) setAssets(current => ({ ...current, detectedNearAssets }))
      })
      .catch(() => {
        if (!cancelled) setAssets(current => ({ ...current, detectedNearAssets: [] }))
      })
    void swapTokenCatalogClient
      .readCached()
      .then(async cached => (cached.length > 0 ? cached : swapTokenCatalogClient.refresh()))
      .then(catalogTokens => {
        if (!cancelled) setAssets(current => ({ ...current, catalogTokens }))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [network])

  return assets
}
