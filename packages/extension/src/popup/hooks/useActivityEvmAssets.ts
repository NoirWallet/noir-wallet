import { useEffect, useState } from 'react'
import type { DetectedEvmAssetRecord, UserEvmAssetRecord } from '@/core/chains/user-assets'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { userEvmAssetsClient } from '@/popup/services/user-evm-assets-client'
import { swapTokenCatalogClient } from '@/popup/pages/swap/client/token-catalog-client'

const EMPTY_ACTIVITY_EVM_ASSETS = Object.freeze({
  userAssets: Object.freeze([]) as readonly UserEvmAssetRecord[],
  detectedAssets: Object.freeze([]) as readonly DetectedEvmAssetRecord[],
  catalogTokens: Object.freeze([]) as readonly NearIntentsToken[]
})

export function useActivityEvmAssets(): Readonly<{
  userAssets: readonly UserEvmAssetRecord[]
  detectedAssets: readonly DetectedEvmAssetRecord[]
  catalogTokens: readonly NearIntentsToken[]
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
  }, [])

  return assets
}
