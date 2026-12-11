import {
  RHEA_SWAP_CHAIN_CATALOG,
  type RheaSwapCatalogResult
} from '@/services/swap/providers/rhea/model'
import { parseRheaSwapCatalogResult } from '@/services/swap/providers/rhea/runtime'
import { withNearNativeCatalogToken } from '@/services/swap/providers/rhea/near-wrap'
import { unwrap, type RuntimeMessenger } from './transport'

const MAXIMUM_TOKEN_CATALOG_ENTRIES = RHEA_SWAP_CHAIN_CATALOG.length * 2
const MAXIMUM_CONCURRENT_TOKEN_CATALOG_REQUESTS = 4
const RHEA_SWAP_TOKEN_CATALOG_TTL_MS = 60 * 60 * 1_000

type CatalogRequest = {
  readonly direction: 'from' | 'cross-chain-to'
  readonly tokenListChainIds: readonly number[]
}

function tokenCatalogKey(input: CatalogRequest): string {
  return JSON.stringify([
    input.direction,
    [...input.tokenListChainIds].sort((left, right) => left - right)
  ])
}

function presentFromCatalog(
  direction: 'from' | 'cross-chain-to',
  result: RheaSwapCatalogResult
): RheaSwapCatalogResult {
  if (direction !== 'from') return result
  const tokens = withNearNativeCatalogToken(result.tokens)
  if (tokens === result.tokens) return result
  return Object.freeze({
    tokens: Object.freeze(tokens),
    failedChainIds: result.failedChainIds
  })
}

export function createCatalogClient(send: RuntimeMessenger) {
  const tokenCatalog = new Map<
    string,
    Readonly<{ value: RheaSwapCatalogResult; expiresAt: number }>
  >()
  const tokenCatalogRequests = new Map<string, Promise<RheaSwapCatalogResult>>()
  const readCachedTokens = (input: CatalogRequest): RheaSwapCatalogResult | null => {
    if (input.tokenListChainIds.length > 1) {
      const catalogs = [...input.tokenListChainIds]
        .sort((left, right) => left - right)
        .map(chainId =>
          readCachedTokens({ direction: input.direction, tokenListChainIds: [chainId] })
        )
      if (catalogs.some(catalog => !catalog)) return null
      return Object.freeze({
        tokens: Object.freeze(catalogs.flatMap(catalog => catalog?.tokens ?? [])),
        failedChainIds: Object.freeze([])
      })
    }
    const key = tokenCatalogKey(input)
    const cached = tokenCatalog.get(key)
    if (!cached || cached.expiresAt <= Date.now()) {
      tokenCatalog.delete(key)
      return null
    }
    return presentFromCatalog(input.direction, cached.value)
  }
  const listTokens = async (
    input: CatalogRequest,
    refresh?: boolean
  ): Promise<RheaSwapCatalogResult> => {
    const key = tokenCatalogKey(input)
    const request = unwrap(
      await send({
        type: 'swap/rhea-tokens',
        direction: input.direction,
        tokenListChainIds: [...input.tokenListChainIds],
        ...(refresh ? { refresh: true } : {})
      }),
      parseRheaSwapCatalogResult
    )
    if (request.tokens.length > 0 && request.failedChainIds.length === 0) {
      tokenCatalog.delete(key)
      tokenCatalog.set(
        key,
        Object.freeze({ value: request, expiresAt: Date.now() + RHEA_SWAP_TOKEN_CATALOG_TTL_MS })
      )
      while (tokenCatalog.size > MAXIMUM_TOKEN_CATALOG_ENTRIES) {
        const oldest = tokenCatalog.keys().next().value
        if (oldest === undefined) break
        tokenCatalog.delete(oldest)
      }
    }
    return presentFromCatalog(input.direction, request)
  }

  const getTokens = (
    input: CatalogRequest,
    options: { readonly refresh?: boolean } = {}
  ): Promise<RheaSwapCatalogResult> => {
    if (input.tokenListChainIds.length > 1) {
      const chainIds = [...input.tokenListChainIds].sort((left, right) => left - right)
      const results: RheaSwapCatalogResult[] = new Array(chainIds.length)
      let cursor = 0
      const worker = async () => {
        while (cursor < chainIds.length) {
          const index = cursor++
          const chainId = chainIds[index]
          try {
            results[index] = await getTokens(
              { direction: input.direction, tokenListChainIds: [chainId] },
              options
            )
          } catch {
            results[index] = { tokens: [], failedChainIds: [chainId] }
          }
        }
      }
      return Promise.all(
        Array.from(
          { length: Math.min(MAXIMUM_CONCURRENT_TOKEN_CATALOG_REQUESTS, chainIds.length) },
          worker
        )
      ).then(() =>
        Object.freeze({
          tokens: Object.freeze(results.flatMap(result => result.tokens)),
          failedChainIds: Object.freeze(results.flatMap(result => result.failedChainIds))
        })
      )
    }
    const key = tokenCatalogKey(input)
    const existing = tokenCatalogRequests.get(key)
    if (existing) return existing
    const cached = options.refresh ? null : readCachedTokens(input)
    if (cached) return Promise.resolve(cached)
    const request = listTokens(input, options.refresh).finally(() =>
      tokenCatalogRequests.delete(key)
    )
    tokenCatalogRequests.set(key, request)
    return request
  }

  return Object.freeze({
    readCachedTokens,
    listTokens: (
      input: CatalogRequest,
      options?: { readonly refresh?: boolean }
    ): Promise<RheaSwapCatalogResult> => getTokens(input, options)
  })
}
