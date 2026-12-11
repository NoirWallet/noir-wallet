import { useEffect, useState } from 'react'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { swapTokenCatalogClient } from '@/popup/pages/swap/client/token-catalog-client'

export function useSwapTokenCatalog(enabled = true): readonly NearIntentsToken[] | null {
  const [tokens, setTokens] = useState<readonly NearIntentsToken[] | null>(null)

  useEffect(() => {
    if (!enabled) return
    let active = true
    let refreshed = false
    void swapTokenCatalogClient
      .readCached()
      .then(cached => {
        if (active && !refreshed && cached.length > 0) setTokens(cached)
      })
      .catch(() => {})
    void swapTokenCatalogClient
      .refresh()
      .then(current => {
        refreshed = true
        if (active) setTokens(current)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [enabled])

  return tokens
}
