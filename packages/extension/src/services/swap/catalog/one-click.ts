import { fetchTokenCatalog } from '@/services/clients/near-intents/api'
import type { OneClickCatalogRequestOptions, OneClickCatalogResponse } from '@/services/swap/types'

export const ONE_CLICK_TOKEN_REFRESH_INTERVAL_MS = 60_000

export function fetchOneClickTokenCatalog(
  options: OneClickCatalogRequestOptions = {}
): Promise<OneClickCatalogResponse> {
  return fetchTokenCatalog(options)
}
