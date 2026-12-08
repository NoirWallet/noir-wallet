import { useCallback, useLayoutEffect } from 'react'
import { assetPriceClient } from '@/store/price'

export function useFastSwapAssetPrices(
  sourceAssetId: string | undefined,
  destinationAssetId: string | undefined,
  enabled = true
) {
  useLayoutEffect(() => {
    if (!enabled) return
    return assetPriceClient.registerFastAssets(
      [sourceAssetId, destinationAssetId].filter((assetId): assetId is string =>
        Boolean(assetId && !assetId.startsWith('catalog:'))
      )
    )
  }, [enabled, sourceAssetId, destinationAssetId])
}

export function useVisibleAssetPriceRow(assetIds: readonly string[], enabled: boolean) {
  const assetKey = enabled ? assetIds.join('\n') : ''
  return useCallback(
    (row: HTMLElement | null) => {
      if (!row || !assetKey) return
      let observing = true
      let unregister: (() => void) | undefined
      const observer = new IntersectionObserver(entries => {
        const entry = entries.at(-1)
        if (!observing || !entry) return
        if (entry.isIntersecting) {
          unregister ??= assetPriceClient.registerFastAssets(assetKey.split('\n'))
        } else {
          unregister?.()
          unregister = undefined
        }
      })
      observer.observe(row)
      return () => {
        observing = false
        observer.disconnect()
        unregister?.()
      }
    },
    [assetKey]
  )
}
