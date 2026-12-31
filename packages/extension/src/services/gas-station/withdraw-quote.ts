import { GasStationError } from './errors'
import { gasStationWithdrawAmountRaw } from '@/core/gas-station/withdrawal-amount'
import { isDeprecatedIntentsToken } from '@/core/chains/intents-assets'
import type {
  QuoteParams,
  QuoteResult
} from '@/services/clients/near-intents/one-click/intents-api'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { GasStationDepositTarget } from '@/core/gas-station/deposit-target'
import type { Network } from '@/types'
import { fetchQuote } from '@/services/clients/near-intents/one-click/swap-quote'
import type { GasStationChain } from '@/core/gas-station/catalog-types'
import { GAS_STATION_QUOTE_ENDPOINT } from './deposit-quote'
import {
  catalogTokenMatchesStablecoin,
  findGasStationWithdrawCatalogToken
} from './withdraw-assets'

function resolveWithdrawOrigin(
  catalog: readonly SwapToken[],
  origin: GasStationDepositTarget
): SwapToken | null {
  const origins = catalog.filter(
    token =>
      token.assetId === origin.protocolId &&
      token.blockchain.toLowerCase() === 'near' &&
      token.contractAddress === origin.protocolId.slice('nep141:'.length) &&
      token.decimals === 6 &&
      !isDeprecatedIntentsToken(token)
  )
  return origins.length === 1 ? origins[0] : null
}

/** Quote NEAR USDC into the exact Gas Station destination asset the user selected. */
export function resolveGasStationWithdrawPair(input: {
  readonly network: Network
  readonly catalog: readonly SwapToken[]
  readonly origin: GasStationDepositTarget | null
  readonly chain?: GasStationChain
  readonly token?: 'USDC' | 'USDT' | null
  readonly assetId?: string | null
  readonly recipient: string
}): { origin: SwapToken; destination: SwapToken; refundTo: string; recipient: string } | null {
  if (input.network !== 'mainnet' || !input.origin || !input.recipient) return null
  const origin = resolveWithdrawOrigin(input.catalog, input.origin)
  if (!origin) return null
  if (input.assetId) {
    if (input.chain || input.token) return null
    const destination = findGasStationWithdrawCatalogToken(
      input.catalog,
      input.assetId,
      input.network
    )
    if (!destination) return null
    return {
      origin,
      destination,
      refundTo: input.origin.recipient,
      recipient: input.recipient
    }
  }
  if (!input.chain || !input.token || !input.chain.withdraw_enabled) return null
  const gasToken = input.chain.tokens.find(
    item => item.symbol === input.token && item.withdraw_enabled
  )
  if (!gasToken) return null
  const destinations = input.catalog.filter(token =>
    catalogTokenMatchesStablecoin(token, input.chain!, gasToken, input.network)
  )
  if (destinations.length !== 1) return null
  return {
    origin,
    destination: destinations[0],
    refundTo: input.origin.recipient,
    recipient: input.recipient
  }
}

/** Estimate the destination amount for a Gas Station withdrawal. */
export async function fetchGasStationWithdrawQuote(input: {
  readonly network: Network
  readonly catalog: readonly SwapToken[]
  readonly origin: GasStationDepositTarget | null
  readonly chain?: GasStationChain
  readonly token?: 'USDC' | 'USDT' | null
  readonly assetId?: string | null
  readonly recipient: string
  readonly amount: string
  readonly signal?: AbortSignal
}): Promise<QuoteResult> {
  const pair = resolveGasStationWithdrawPair(input)
  const amount = gasStationWithdrawAmountRaw(input.amount)
  if (!pair || !amount || input.signal?.aborted) {
    throw new GasStationError('gasStation.withdrawalQuoteAssetUnavailable')
  }
  const viewer: QuoteParams['viewer'] = {
    chainFamily: 'near',
    walletAddress: pair.refundTo,
    signingMode: 'public'
  }
  return fetchQuote(
    {
      originAsset: pair.origin.assetId,
      destinationAsset: pair.destination.assetId,
      amount,
      refundTo: pair.refundTo,
      recipient: pair.recipient,
      viewer,
      validateQuoteRequest: true,
      signal: input.signal
    },
    GAS_STATION_QUOTE_ENDPOINT
  )
}
