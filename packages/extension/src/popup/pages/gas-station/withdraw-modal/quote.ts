import { getEvmNetworkConfigs } from '@/config/networks'
import { parseSolanaPublicKey } from '@/core/chains/solana'
import {
  isDeprecatedIntentsToken,
  resolveIntentsEvmChainId
} from '@/core/services/intents-evm-assets'
import type { QuoteParams, QuoteResult, SwapToken } from '@/core/services/intents-api'
import { parsePositiveDisplayUnitAmount } from '@/lib/number-format'
import type { GasStationDepositTarget } from '@/store/gas-station-store'
import type { Network } from '@/types'
import { fetchQuote } from '@/services/swap/one-click-swap-quote'
import type { ChainToken, GasStationChain } from '../api/endpoints'
import { gasStationWalletChainId } from '../supported-chains'
import { GAS_STATION_QUOTE_ENDPOINT } from '../deposit-modal/quote'
import { findGasStationWithdrawCatalogToken } from './assets'

export const WITHDRAW_USD_DECIMALS = 6

/** Convert a Gas Station USD amount into NEAR USDC base units. */
export function gasStationWithdrawAmountRaw(amount: string): string | null {
  return amount.endsWith('.') ? null : parsePositiveDisplayUnitAmount(amount, WITHDRAW_USD_DECIMALS)
}

function contractsMatch(family: string, left: string, right: string): boolean {
  if (family === 'evm') return left.toLowerCase() === right.toLowerCase()
  if (family === 'solana') {
    try {
      return parseSolanaPublicKey(left) === parseSolanaPublicKey(right)
    } catch {
      return false
    }
  }
  return left === right
}

function catalogTokenMatchesWithdrawDestination(
  token: SwapToken,
  chain: GasStationChain,
  gasToken: ChainToken,
  network: Network
): boolean {
  if (
    isDeprecatedIntentsToken(token) ||
    token.decimals !== gasToken.decimals ||
    !Number.isInteger(token.decimals) ||
    !token.contractAddress
  )
    return false
  const walletChainId = gasStationWalletChainId(chain, network)
  if (!walletChainId) return false
  if (chain.chain_family === 'evm') {
    return (
      resolveIntentsEvmChainId(token.blockchain, getEvmNetworkConfigs(network)) === walletChainId &&
      contractsMatch('evm', token.contractAddress, gasToken.contract)
    )
  }
  if (chain.chain_family === 'near') {
    return (
      token.blockchain.toLowerCase() === 'near' &&
      contractsMatch('near', token.contractAddress, gasToken.contract)
    )
  }
  if (chain.chain_family === 'solana') {
    return (
      token.blockchain.toLowerCase() === 'sol' &&
      contractsMatch('solana', token.contractAddress, gasToken.contract)
    )
  }
  return false
}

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
  if (
    !input.chain ||
    !input.token ||
    !input.chain.withdraw_enabled ||
    !['evm', 'solana', 'near'].includes(input.chain.chain_family)
  )
    return null
  const gasToken = input.chain.tokens.find(
    item => item.symbol === input.token && item.withdraw_enabled
  )
  if (!gasToken) return null
  const destinations = input.catalog.filter(token =>
    catalogTokenMatchesWithdrawDestination(token, input.chain!, gasToken, input.network)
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
    throw new Error('Gas Station withdrawal quote is unavailable for this asset or amount')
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
