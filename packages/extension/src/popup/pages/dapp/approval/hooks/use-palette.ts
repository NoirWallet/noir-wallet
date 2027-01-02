import { useLayoutEffect } from 'react'

export function usePalette(approvalPalette: 'incognito' | 'public') {
  useLayoutEffect(() => {
    // Radix overlays in this window inherit the palette from the document.
    const root = document.documentElement
    root.dataset.walletPalette = approvalPalette
    return () => {
      delete root.dataset.walletPalette
    }
  }, [approvalPalette])
}
