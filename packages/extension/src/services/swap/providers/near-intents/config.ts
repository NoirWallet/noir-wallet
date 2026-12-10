import { ZEC_DECIMALS } from '@/config/wallet'
import type { SwapProviderDefinition } from '../../definition'
import type {
  SwapQuoteAsset,
  SwapQuoteRequest,
  SwapZcashFundingSource
} from '@/services/swap/types'

const SHIELDED_ZCASH_SENDER = /^(?:u1|zs1)/

export function isNativeZecSwapAsset(asset: SwapQuoteAsset): boolean {
  return asset.chain === 'zcash' && asset.decimals === ZEC_DECIMALS
}

function zcashSenderFundingSource(sender: string): SwapZcashFundingSource {
  return SHIELDED_ZCASH_SENDER.test(sender) ? 'shielded' : 'transparent'
}

/**
 * Native ZEC Near Intents deposits can only be executed from a shielded Mainnet
 * source to a different public destination asset; transparent public
 * deposits and ZEC-to-ZEC routes have no execution path.
 */
export function isNearIntentsZecSwapSupported(request: SwapQuoteRequest): boolean {
  return (
    request.network === 'mainnet' &&
    isNativeZecSwapAsset(request.tokenIn) &&
    !isNativeZecSwapAsset(request.tokenOut) &&
    request.zcashFundingSource === 'shielded' &&
    zcashSenderFundingSource(request.sender) === 'shielded' &&
    request.recipient.length > 0
  )
}

/** A RHEA Zcash quote must be funded from the address type it was requested for. */
export function isRheaZecSwapSupported(request: SwapQuoteRequest): boolean {
  if (request.tokenIn.chain !== 'zcash') return true
  return (
    request.zcashFundingSource === undefined ||
    request.zcashFundingSource === zcashSenderFundingSource(request.sender)
  )
}

/** Direct Near Intents deposits are a shielded native ZEC Mainnet route. */
export const nearIntentsSwapProvider: SwapProviderDefinition<'near-intents'> = Object.freeze({
  id: 'near-intents',
  order: 1,
  availability: Object.freeze({ networks: Object.freeze(['mainnet'] as const) }),
  supports: isNearIntentsZecSwapSupported
})
