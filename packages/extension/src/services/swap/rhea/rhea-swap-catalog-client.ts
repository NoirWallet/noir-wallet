import type { OneClickOrder } from '@/core/transactions/one-click-order'
import type { RheaAccessTokens } from '@/config/intents'
import { rheaFeePurpose, type RheaSwapQuoteScope } from '@/services/swap/rhea/rhea-swap-model'
import { RheaSwapApi } from '@/services/swap/rhea-swap-api'
import {
  normalizeCrossChainToTokenList,
  normalizeFromTokenList
} from '@/services/swap/rhea-swap-token-catalog'
import { RheaSwapHttpError } from '@/services/swap/rhea/rhea-swap-error'
import {
  createSwapBuildRequest,
  isOneClickConfidentialRoute,
  normalizeBuild,
  normalizeQuote,
  serializeQuoteRequest,
  type ConfidentialOneClickViewerChoice,
  type Quote,
  type QuoteRequest,
  type SwapBuild,
  type SwapBuildDataRaw,
  type SwapOrderStatusDataRaw,
  type SwapOrderSubmitDataRaw,
  type SwapReportRequestRaw,
  type SwapQuoteDataRaw,
  type SwapTokenListItem
} from '@/services/swap/rhea/rhea-swap-protocol'

interface PublicConfidentialStatusScope {
  readonly walletId: string
  readonly accountId: string
}

export type PublicConfidentialBuildScope = RheaSwapQuoteScope

export type LoadConfidentialViewerChoice = (input: {
  readonly walletId: string
  readonly accountId: string
  readonly nearAccountId: string | null
}) => Promise<ConfidentialOneClickViewerChoice>

interface RheaSwapClientConfig {
  loadViewerChoice?: LoadConfidentialViewerChoice
  baseUrl: string
  accessTokens: RheaAccessTokens
  timeoutMs?: number
  now?: () => number
  fetch?: typeof fetch
  retry?: { maxRetries?: number; baseDelayMs?: number; maxDelayMs?: number; jitter?: boolean }
  publicConfidentialTransfer?: {
    quote(
      request: QuoteRequest,
      signal?: AbortSignal,
      scope?: PublicConfidentialBuildScope
    ): Promise<SwapQuoteDataRaw>
    build(
      quote: Quote,
      signal?: AbortSignal,
      scope?: PublicConfidentialBuildScope
    ): Promise<SwapBuildDataRaw>
    getStatus(
      order: OneClickOrder,
      scope: PublicConfidentialStatusScope,
      signal?: AbortSignal
    ): Promise<SwapOrderStatusDataRaw | null>
  }
}

interface TokenListRequest {
  chainId: number
}

const MAXIMUM_BUILD_QUOTE_AGE_MS = 30_000
interface ApiRequestOptions {
  signal?: AbortSignal
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export class RheaSwapCatalogClient {
  private readonly api: RheaSwapApi
  private readonly sendApi: RheaSwapApi | undefined
  private readonly loadViewerChoice: LoadConfidentialViewerChoice | undefined
  private readonly now: () => number
  private readonly publicConfidentialTransfer: RheaSwapClientConfig['publicConfidentialTransfer']

  constructor(config: RheaSwapClientConfig) {
    const { accessTokens, loadViewerChoice, ...apiConfig } = config
    this.api = new RheaSwapApi({ ...apiConfig, apiKey: accessTokens.swap })
    if (accessTokens.send) {
      this.sendApi = new RheaSwapApi({ ...apiConfig, apiKey: accessTokens.send })
    }
    this.loadViewerChoice = loadViewerChoice
    this.now = config.now ?? Date.now
    this.publicConfidentialTransfer = config.publicConfidentialTransfer
  }

  private pricingApi(scope?: PublicConfidentialBuildScope): RheaSwapApi {
    if (rheaFeePurpose(scope?.purpose) === 'swap') return this.api
    if (!this.sendApi) throw new Error('RHEA Send is unavailable')
    return this.sendApi
  }

  async quote(
    request: QuoteRequest,
    options: ApiRequestOptions & { scope?: PublicConfidentialBuildScope } = {}
  ): Promise<Quote> {
    const raw = this.usesNearIntentsQuote(request)
      ? await this.requirePublicConfidentialTransfer().quote(request, options.signal, options.scope)
      : await this.pricingApi(options.scope).quote(serializeQuoteRequest(request), options.signal)
    return normalizeQuote(request, raw, this.now())
  }

  async buildSwap(input: {
    quote: Quote
    signal?: AbortSignal
    scope?: PublicConfidentialBuildScope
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
    const raw = this.usesNearIntentsQuote(request)
      ? await this.requirePublicConfidentialTransfer().build(input.quote, input.signal, input.scope)
      : await this.pricingApi(input.scope).build(request, input.signal)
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
    return this.requirePublicConfidentialTransfer().getStatus(order, scope, signal)
  }

  finalizeOmniTrade(body: Parameters<RheaSwapApi['finalizeOmniTrade']>[0], signal?: AbortSignal) {
    return this.api.finalizeOmniTrade(body, signal)
  }

  private usesNearIntentsQuote(request: {
    readonly confidentiality?: 'basic'
    readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  }): boolean {
    return request.confidentiality === 'basic' || request.swapType === 'EXACT_OUTPUT'
  }

  private requirePublicConfidentialTransfer() {
    if (!this.publicConfidentialTransfer) throw new Error('Confidential transfer is unavailable')
    return this.publicConfidentialTransfer
  }

  async submitOrderRaw(
    request: { router: string; quoteId: string; signature: string; signingScheme?: string },
    options: ApiRequestOptions & { scope?: PublicConfidentialBuildScope } = {}
  ): Promise<SwapOrderSubmitDataRaw> {
    const raw = await this.pricingApi(options.scope).submitOrder(request, options.signal)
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
    options: ApiRequestOptions & { scope?: PublicConfidentialBuildScope } = {}
  ): Promise<{ id?: number | string; from_hash?: string }> {
    const { confidentiality: _legacyConfidentiality, ...report } = body
    const raw = await this.pricingApi(options.scope).report(report, options.signal)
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
    const raw = await this.api.orderStatus(params, options.signal)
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
        ? await this.api.fromTokens(request.chainId, options.signal)
        : await this.api.crossChainToTokens(request.chainId, options.signal)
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
