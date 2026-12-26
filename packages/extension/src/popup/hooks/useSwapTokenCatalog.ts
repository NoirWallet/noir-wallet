import { useEffect, useState } from 'react'
import type { SwapToken } from '@/services/swap/intents/intents-api'
import { swapTokenCatalogClient } from '@/services/swap/swap-token-catalog-client'

export function useSwapTokenCatalog(enabled = true): readonly SwapToken[] | null {
  const [tokens, setTokens] = useState<readonly SwapToken[] | null>(null)

  useEffect(() => {
    if (!enabled) return
    let active = true
    let refreshed = false
    void swapTokenCatalogClient
      .readCached()
      .then(cached => {
        if (active && !refreshed && cached.length > 0) setTokens(cached)
      })
      .catch(console.error)
    void swapTokenCatalogClient
      .refresh()
      .then(current => {
        refreshed = true
        if (active) setTokens(current)
      })
      .catch(console.error)
    return () => {
      active = false
    }
  }, [enabled])

  return tokens
}
