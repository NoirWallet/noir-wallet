import type { RheaAccessTokens } from '@/config/intents'
import { RheaSwapApi } from '@/services/clients/crosschain-dex/api'
import { rheaFeePurpose, type RheaSwapQuoteScope } from '../../rhea/rhea-swap-model'
import {
  serializeQuoteRequest,
  type QuoteRequest
} from '@/services/clients/crosschain-dex/protocol'
import type { SwapBuildInput, SwapPricingProvider } from '../../quote-routing'

export class CrosschainDexProvider implements SwapPricingProvider {
  readonly swap: RheaSwapApi
  private readonly send?: RheaSwapApi

  constructor(
    accessTokens: RheaAccessTokens,
    config: Omit<ConstructorParameters<typeof RheaSwapApi>[0], 'apiKey'>
  ) {
    this.swap = new RheaSwapApi({ ...config, apiKey: accessTokens.swap })
    if (accessTokens.send) this.send = new RheaSwapApi({ ...config, apiKey: accessTokens.send })
  }

  pricingApi(scope?: RheaSwapQuoteScope): RheaSwapApi {
    if (rheaFeePurpose(scope?.purpose) === 'swap') return this.swap
    if (!this.send) throw new Error('RHEA Send is unavailable')
    return this.send
  }

  quote(request: QuoteRequest, signal?: AbortSignal, scope?: RheaSwapQuoteScope) {
    return this.pricingApi(scope).quote(serializeQuoteRequest(request), signal)
  }

  build({ request, scope, signal }: SwapBuildInput) {
    return this.pricingApi(scope).build(request, signal)
  }
}
