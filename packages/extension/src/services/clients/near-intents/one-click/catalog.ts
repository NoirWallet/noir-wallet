import { ONE_CLICK_TOKEN_CATALOG_URL } from '@/config/intents'
import { fetchArrayBufferWithTimeout } from '@/lib/fetch-utils'
import { TOKEN_CATALOG_MAX_BYTES } from '../constants'
import type { TokenCatalogRequestOptions, TokenCatalogResponse } from '../types'

export const ONE_CLICK_TOKEN_REFRESH_INTERVAL_MS = 60_000

export async function fetchOneClickTokenCatalog(
  options: TokenCatalogRequestOptions = {}
): Promise<TokenCatalogResponse> {
  const bytes = await fetchArrayBufferWithTimeout(ONE_CLICK_TOKEN_CATALOG_URL, {
    method: 'GET',
    fetcher: options.fetcher,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes ?? TOKEN_CATALOG_MAX_BYTES,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer'
  })
  return { value: JSON.parse(new TextDecoder().decode(bytes)), byteLength: bytes.byteLength }
}
