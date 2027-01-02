import { SwapTokenCatalog } from '@/services/swap/swap-token-catalog'

export const backgroundSwapTokenCatalog = new SwapTokenCatalog(() => {
  void chrome.runtime?.sendMessage({ type: 'SWAP_TOKEN_CATALOG_ICONS_UPDATED' }).catch(() => {})
})
