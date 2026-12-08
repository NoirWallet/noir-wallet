import { fetchTokenCatalog } from '@/services/clients/near-intents/api'
import type {
  TokenCatalogRequestOptions,
  TokenCatalogResponse
} from '@/services/clients/near-intents/types'

export const ONE_CLICK_TOKEN_REFRESH_INTERVAL_MS = 60_000

export type OneClickCatalogRequestOptions = TokenCatalogRequestOptions
export type OneClickCatalogResponse = TokenCatalogResponse

export function fetchOneClickTokenCatalog(
  options: OneClickCatalogRequestOptions = {}
): Promise<OneClickCatalogResponse> {
  return fetchTokenCatalog(options)
}
