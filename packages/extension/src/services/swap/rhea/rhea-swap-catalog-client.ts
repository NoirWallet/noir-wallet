import { isRecord } from '@/lib/record'
import type { OneClickOrder } from '@/core/transactions/one-click-order'
import type { OneClickSwapProvider } from '@/services/swap/providers/one-click/provider'
import type { RheaAccessTokens } from '@/config/intents'
import { CrosschainDexProvider } from '../providers/crosschain-dex/provider'
import { createSwapPricingRouter, type SwapPricingRoute } from '../quote-routing'
import type { RheaSwapQuoteScope } from '@/services/swap/rhea/rhea-swap-model'
import type { RheaSwapApi } from '@/services/clients/crosschain-dex/api'
import {
  normalizeCrossChainToTokenList,
  normalizeFromTokenList
} from '@/services/clients/crosschain-dex/token-catalog'
import { RheaSwapHttpError } from '@/services/clients/crosschain-dex/error'
import {
  createSwapBuildRequest,
  isOneClickConfidentialRoute,
  normalizeBuild,
  normalizeQuote,
  type LoadConfidentialViewerChoice,
  type Quote,
  type QuoteRequest,
  type SwapBuild,
  type SwapOrderStatusDataRaw,
  type SwapOrderSubmitDataRaw,
  type SwapReportRequestRaw,
  type SwapTokenListItem
} from '@/services/clients/crosschain-dex/protocol'

interface PublicConfidentialStatusScope {
  readonly walletId: string
  readonly accountId: string
}

interface RheaSwapClientConfig {
  loadViewerChoice?: LoadConfidentialViewerChoice
  baseUrl: string
  accessTokens: RheaAccessTokens
  timeoutMs?: number
  now?: () => number
  fetch?: typeof fetch
  retry?: { maxRetries?: number; baseDelayMs?: number; maxDelayMs?: number; jitter?: boolean }
  oneClick?: Pick<OneClickSwapProvider, 'quote' | 'build' | 'getStatus'>
  pricingRoutes?: readonly SwapPricingRoute[]
}

interface TokenListRequest {
  chainId: number
}

const MAXIMUM_BUILD_QUOTE_AGE_MS = 30_000
interface ApiRequestOptions {
  signal?: AbortSignal
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export class RheaSwapCatalogClient {
  private readonly dex: CrosschainDexProvider
  private readonly oneClick: RheaSwapClientConfig['oneClick']
  private readonly pricing: ReturnType<typeof createSwapPricingRouter>
  private readonly loadViewerChoice: LoadConfidentialViewerChoice | undefined
  private readonly now: () => number

  constructor(config: RheaSwapClientConfig) {
    const { accessTokens, oneClick, pricingRoutes, loadViewerChoice, now, ...apiConfig } = config
    this.dex = new CrosschainDexProvider(accessTokens, apiConfig)
    this.oneClick = oneClick
    this.pricing = createSwapPricingRouter(this.dex, oneClick, pricingRoutes)
    this.loadViewerChoice = loadViewerChoice
    this.now = now ?? Date.now
  }

  async quote(
    request: QuoteRequest,
    options: ApiRequestOptions & { scope?: RheaSwapQuoteScope } = {}
  ): Promise<Quote> {
    const { id, provider } = this.pricing.quote(request, options.scope)
    const raw = await provider.quote(request, options.signal, options.scope)
    const quote = normalizeQuote(request, raw, this.now())
    return { ...quote, raw: { ...quote.raw, noirPricingProvider: id } }
  }

  async buildSwap(input: {
    quote: Quote
    signal?: AbortSignal
    scope?: RheaSwapQuoteScope
  }): Promise<SwapBuild> {
    if (this.now() - input.quote.receivedAt > MAXIMUM_BUILD_QUOTE_AGE_MS) {
      throw new RheaSwapHttpError('QUOTE_EXPIRED', 'build', 'Quote expired. Get a new quote.')
    }
    const request = createSwapBuildRequest(input.quote)
    if (
      request.confidentiality === 'basic' &&
      !isOneClickConfidentialRoute(request.confidentiality, request.referral, request.bridge)
    ) {
      throw new RheaSwapHttpError(
        'QUOTE_EXPIRED',
        'build',
        'Confidential route changed. Get a new quote.'
      )
    }
    const provider = this.pricing.build(request, input.quote, input.scope)
    const raw = await provider.build({ ...input, request, loadViewerChoice: this.loadViewerChoice })
    const choice = input.scope
      ? ((await this.loadViewerChoice?.({
          walletId: input.scope.walletId,
          accountId: input.scope.accountId,
          nearAccountId: null
        }).catch(() => null)) ?? null)
      : null
    return normalizeBuild(raw, crypto.randomUUID(), request, choice)
  }

  getPublicConfidentialTransferStatus(
    order: OneClickOrder,
    scope: PublicConfidentialStatusScope,
    signal?: AbortSignal
  ): Promise<SwapOrderStatusDataRaw | null> {
    if (!this.oneClick) throw new Error('Confidential transfer is unavailable')
    return this.oneClick.getStatus(order, scope, signal)
  }

  finalizeOmniTrade(body: Parameters<RheaSwapApi['finalizeOmniTrade']>[0], signal?: AbortSignal) {
    return this.dex.swap.finalizeOmniTrade(body, signal)
  }

  async submitOrderRaw(
    request: { router: string; quoteId: string; signature: string; signingScheme?: string },
    options: ApiRequestOptions & { scope?: RheaSwapQuoteScope } = {}
  ): Promise<SwapOrderSubmitDataRaw> {
    const raw = await this.dex.pricingApi(options.scope).submitOrder(request, options.signal)
    if (!isRecord(raw) || !readString(raw.router) || !readString(raw.orderId)) {
      throw new RheaSwapHttpError(
        'INVALID_API_RESPONSE',
        'submit',
        'RHEA Swap order response is invalid'
      )
    }
    return raw as unknown as SwapOrderSubmitDataRaw
  }

  async reportRaw(
    body: SwapReportRequestRaw,
    options: ApiRequestOptions & { scope?: RheaSwapQuoteScope } = {}
  ): Promise<{ id?: number | string; from_hash?: string }> {
    const { confidentiality: _legacyConfidentiality, ...report } = body
    const raw = await this.dex.pricingApi(options.scope).report(report, options.signal)
    if (
      !isRecord(raw) ||
      (raw.id !== undefined && typeof raw.id !== 'number' && typeof raw.id !== 'string') ||
      (raw.from_hash !== undefined && typeof raw.from_hash !== 'string')
    ) {
      throw new RheaSwapHttpError(
        'INVALID_API_RESPONSE',
        'report',
        'RHEA Swap report response is invalid'
      )
    }
    return raw as { id?: number | string; from_hash?: string }
  }

  async getOrderStatusRaw(
    params: { recordId: string } | { orderId: string; router: string; chainId?: string },
    options: ApiRequestOptions = {}
  ): Promise<SwapOrderStatusDataRaw> {
    const raw = await this.dex.swap.orderStatus(params, options.signal)
    if (!isRecord(raw)) {
      throw new RheaSwapHttpError(
        'INVALID_API_RESPONSE',
        'status',
        'RHEA Swap status response is invalid'
      )
    }
    return raw as SwapOrderStatusDataRaw
  }

  getFromTokens(
    request: TokenListRequest,
    options: ApiRequestOptions = {}
  ): Promise<SwapTokenListItem[]> {
    return this.getCatalog('from', request, options)
  }

  getCrossChainToTokens(
    request: TokenListRequest,
    options: ApiRequestOptions = {}
  ): Promise<SwapTokenListItem[]> {
    return this.getCatalog('cross-chain-to', request, options)
  }

  private async getCatalog(
    direction: 'from' | 'cross-chain-to',
    request: TokenListRequest,
    options: ApiRequestOptions
  ): Promise<SwapTokenListItem[]> {
    if (!Number.isSafeInteger(request.chainId) || request.chainId <= 0) {
      throw new RheaSwapHttpError('INVALID_REQUEST', 'tokens', 'Token catalog chain is invalid')
    }
    const raw =
      direction === 'from'
        ? await this.dex.swap.fromTokens(request.chainId, options.signal)
        : await this.dex.swap.crossChainToTokens(request.chainId, options.signal)
    const tokens =
      direction === 'from'
        ? normalizeFromTokenList(raw, request.chainId)
        : normalizeCrossChainToTokenList(raw, request.chainId)
    const rawCount =
      direction === 'from'
        ? Object.keys(raw as Record<string, unknown>).length
        : (raw as { tokens: unknown[] }).tokens.length
    if (tokens.length !== rawCount) {
      throw new RheaSwapHttpError(
        'INVALID_API_RESPONSE',
        'tokens',
        direction === 'from'
          ? 'RHEA source catalog is incomplete'
          : 'RHEA destination catalog is incomplete'
      )
    }
    return tokens
  }
}

export type RheaSwapProtocolClient = Pick<
  RheaSwapCatalogClient,
  | 'getFromTokens'
  | 'getCrossChainToTokens'
  | 'quote'
  | 'buildSwap'
  | 'finalizeOmniTrade'
  | 'submitOrderRaw'
  | 'reportRaw'
  | 'getOrderStatusRaw'
> &
  Partial<Pick<RheaSwapCatalogClient, 'getPublicConfidentialTransferStatus'>>
