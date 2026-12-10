import { RheaSwapApi, type RheaSwapApiConfig } from '@/services/clients/crosschain-dex/api'
import { RheaSwapHttpError } from '@/services/clients/crosschain-dex/error'
import {
  serializeQuoteRequest,
  type Quote,
  type QuoteRequest,
  type SwapBuildDataRaw,
  type SwapOrderStatusDataRaw,
  type SwapQuoteDataRaw
} from '@/services/clients/crosschain-dex/protocol'
import type { OneClickOrder } from '@/core/transactions/domain/one-click-order'
import type { PrivateQuotePurpose } from '@/core/transactions/rhea-swap/rhea-swap-model'
import { normalizeBuild, type SwapBuild } from './build'
import { assertRheaSwapQuoteCanBuild, createSwapBuildRequest, normalizeQuote } from './quote'
import { isOneClickConfidentialRoute } from '../one-click/public-confidential-order'

interface PublicConfidentialStatusScope {
  readonly walletId: string
  readonly accountId: string
}

export interface PublicConfidentialBuildScope extends PublicConfidentialStatusScope {
  readonly purpose?: PrivateQuotePurpose
}

interface RheaSwapClientConfig extends RheaSwapApiConfig {
  now?: () => number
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

interface ApiRequestOptions {
  signal?: AbortSignal
}

export class RheaSwapCatalogClient {
  private readonly api: RheaSwapApi
  private readonly now: () => number
  private readonly publicConfidentialTransfer: RheaSwapClientConfig['publicConfidentialTransfer']

  readonly submitOrderRaw: RheaSwapApi['submitOrderRaw']
  readonly reportRaw: RheaSwapApi['reportRaw']
  readonly getOrderStatusRaw: RheaSwapApi['getOrderStatusRaw']
  readonly getFromTokens: RheaSwapApi['getFromTokens']
  readonly getCrossChainToTokens: RheaSwapApi['getCrossChainToTokens']

  constructor(config: RheaSwapClientConfig) {
    this.api = new RheaSwapApi(config)
    this.submitOrderRaw = this.api.submitOrderRaw
    this.reportRaw = this.api.reportRaw
    this.getOrderStatusRaw = this.api.getOrderStatusRaw
    this.getFromTokens = this.api.getFromTokens
    this.getCrossChainToTokens = this.api.getCrossChainToTokens
    this.now = config.now ?? Date.now
    this.publicConfidentialTransfer = config.publicConfidentialTransfer
  }

  async quote(
    request: QuoteRequest,
    options: ApiRequestOptions & { scope?: PublicConfidentialBuildScope } = {}
  ): Promise<Quote> {
    const raw =
      request.confidentiality === 'basic'
        ? await this.requirePublicConfidentialTransfer().quote(
            request,
            options.signal,
            options.scope
          )
        : await this.api.quote(serializeQuoteRequest(request), options.signal)
    return normalizeQuote(request, raw, this.now())
  }

  async buildSwap(input: {
    quote: Quote
    signal?: AbortSignal
    scope?: PublicConfidentialBuildScope
  }): Promise<SwapBuild> {
    assertRheaSwapQuoteCanBuild(input.quote, this.now())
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
    const raw =
      request.confidentiality === 'basic'
        ? await this.requirePublicConfidentialTransfer().build(
            input.quote,
            input.signal,
            input.scope
          )
        : await this.api.build(request, input.signal)
    return normalizeBuild(raw, crypto.randomUUID(), request)
  }

  getPublicConfidentialTransferStatus(
    order: OneClickOrder,
    scope: PublicConfidentialStatusScope,
    signal?: AbortSignal
  ): Promise<SwapOrderStatusDataRaw | null> {
    return this.requirePublicConfidentialTransfer().getStatus(order, scope, signal)
  }

  private requirePublicConfidentialTransfer() {
    if (!this.publicConfidentialTransfer) throw new Error('Confidential transfer is unavailable')
    return this.publicConfidentialTransfer
  }
}
