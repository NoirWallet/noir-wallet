import { isDeprecatedIntentsToken } from '@/config/intents-asset-policy'
import {
  RHEA_SWAP_CHAIN_CATALOG,
  type RheaSwapToken,
  type RheaSwapCatalogResult
} from '@/core/transactions/rhea-swap/rhea-swap-model'
import type { RheaSwapCatalogClient } from './providers/crosschain-dex/client'
import { toRheaSwapToken } from './providers/crosschain-dex/adapter'

function mergeCatalogTokens(tokens: readonly RheaSwapToken[]): readonly RheaSwapToken[] {
  const unique = new Map<string, RheaSwapToken>()
  for (const token of tokens) {
    if (isDeprecatedIntentsToken(token)) continue
    const key = token.isNative
      ? `${token.rheaChainId}:native:${token.assetId}`
      : `${token.rheaChainId}:${token.rheaAddress}`
    const previous = unique.get(key)
    unique.set(
      key,
      previous
        ? Object.freeze({
            ...previous,
            sources: Object.freeze([...new Set([...previous.sources, ...token.sources])])
          })
        : token
    )
  }
  return Object.freeze([...unique.values()])
}

export class RheaSwapTokenCatalog {
  private readonly catalogs = new Map<string, RheaSwapCatalogResult>()
  private readonly catalogRequests = new Map<string, Promise<RheaSwapCatalogResult>>()
  private portfolioTokens: readonly RheaSwapToken[] = Object.freeze([])

  constructor(
    private readonly client: Pick<RheaSwapCatalogClient, 'getFromTokens' | 'getCrossChainToTokens'>
  ) {}

  async listTokens(input: {
    readonly direction: 'from' | 'cross-chain-to'
    readonly tokenListChainIds: readonly number[]
    readonly signal?: AbortSignal
    readonly refresh?: boolean
  }): Promise<RheaSwapCatalogResult> {
    const chainIds = this.parseTokenListChainIds(input.tokenListChainIds)
    const tokens: RheaSwapToken[] = []
    const failedChainIds: number[] = []
    let cursor = 0
    const worker = async () => {
      while (cursor < chainIds.length) {
        const chainId = chainIds[cursor++]
        try {
          const result = await this.readChainCatalog(input.direction, chainId, input)
          for (const token of result.tokens) tokens.push(token)
          if (result.failedChainIds.length > 0) failedChainIds.push(chainId)
        } catch {
          failedChainIds.push(chainId)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, chainIds.length) }, worker))
    return Object.freeze({
      tokens: mergeCatalogTokens(tokens),
      failedChainIds: Object.freeze(failedChainIds.sort((left, right) => left - right))
    })
  }

  getCachedSourceTokens(): readonly RheaSwapToken[] {
    return this.portfolioTokens
  }

  private readChainCatalog(
    direction: 'from' | 'cross-chain-to',
    chainId: number,
    options: { readonly signal?: AbortSignal; readonly refresh?: boolean }
  ): Promise<RheaSwapCatalogResult> {
    const { signal, refresh } = options
    signal?.throwIfAborted()
    const key = `${direction}:${chainId}`
    const cached = this.catalogs.get(key)
    if (!refresh && cached) return Promise.resolve(cached)

    const load = async () => {
      const rows = await (direction === 'from'
        ? this.client.getFromTokens({ chainId }, { signal })
        : this.client.getCrossChainToTokens({ chainId }, { signal }))
      const tokens: RheaSwapToken[] = []
      let malformed = false
      for (const item of rows) {
        try {
          tokens.push(toRheaSwapToken(item))
        } catch {
          malformed = true
        }
      }
      return Object.freeze({
        tokens: Object.freeze(tokens),
        failedChainIds: Object.freeze(malformed ? [chainId] : [])
      })
    }

    if (signal) return load()
    const pending = this.catalogRequests.get(key)
    if (pending) return pending
    const request = load()
      .then(result => {
        if (
          result.failedChainIds.length === 0 &&
          result.tokens.length > 0 &&
          result.tokens.every(token => token.sources.length > 0 && !token.isDisplaySeed)
        ) {
          this.catalogs.set(key, result)
          if (direction === 'from') {
            this.portfolioTokens = Object.freeze([
              ...this.portfolioTokens.filter(token => token.tokenListChainId !== chainId),
              ...mergeCatalogTokens(result.tokens).map(token =>
                token.isNative
                  ? token
                  : Object.freeze({
                      ...token,
                      contractAddress: token.contractAddress ?? token.rheaAddress
                    })
              )
            ])
          }
        }
        return result
      })
      .finally(() => this.catalogRequests.delete(key))
    this.catalogRequests.set(key, request)
    return request
  }

  private parseTokenListChainIds(value: readonly number[]): readonly number[] {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.length > RHEA_SWAP_CHAIN_CATALOG.length
    ) {
      throw new Error('Invalid RHEA Swap chain list')
    }
    const supported = new Set(RHEA_SWAP_CHAIN_CATALOG.map(chain => chain.tokenListChainId))
    if (
      value.some(chainId => !Number.isSafeInteger(chainId) || !supported.has(chainId)) ||
      new Set(value).size !== value.length
    ) {
      throw new Error('Invalid RHEA Swap chain list')
    }
    return Object.freeze([...value])
  }
}
