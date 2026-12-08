export interface TokenCatalogRequestOptions {
  readonly fetcher?: typeof fetch
  readonly timeoutMs?: number
  readonly maxBytes?: number
}

export interface TokenCatalogResponse {
  readonly value: unknown
  readonly byteLength: number
}
