import Big from '@/lib/big'
import { getEvmNetworkConfigs } from '@/config/networks'
import {
  getBitcoinChainId,
  getZcashChainId
} from '@/core/chains/registry/product-chain-definitions'
import {
  resolveIntentsEvmAssets,
  resolveIntentsEvmChainId,
  isDeprecatedIntentsToken
} from '@/core/services/intents-evm-assets'
import { resolveIntentsWalletAsset } from '@/core/services/intents-wallet-assets'
import type { QuoteParams, QuoteResult, SwapToken } from '@/core/services/intents-api'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { Network } from '@/types'
import type { GasStationDepositTarget } from '@/store/gas-station-store'
import { resolveProtocolAssetIdForWalletAsset } from '@/popup/services/portfolio-token-swap-icon'
import { fetchQuote } from '@/services/swap/one-click-swap-quote'

// Temporary Gas Station quote override for the private indexer.
const GAS_STATION_QUOTE_API_URL = 'https://privateindexer.refburrow.top'
const GAS_STATION_QUOTE_ACCESS_TOKEN =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJha18zMzE1NWM2ZmU0Yzc0ZWJjIiwiaWF0IjoxNzkwNjY5NDkxLCJqdGkiOiI1NDQwYjQ3ZGQxMjBlYzg1NTQ4OWZlMzMwMzYwOTdiMSJ9.GGGMPYKOia5znNnbWOYeJg8jf7B7CFklSVopxKslc6o'
export const GAS_STATION_QUOTE_ENDPOINT = Object.freeze({
  apiUrl: GAS_STATION_QUOTE_API_URL,
  accessToken: GAS_STATION_QUOTE_ACCESS_TOKEN
})

function walletAssetMatchesIntentsToken(
  walletAsset: PortfolioReadModel['assets'][number],
  token: SwapToken,
  catalog: readonly SwapToken[]
): boolean {
  if (
    isDeprecatedIntentsToken(token) ||
    token.decimals !== walletAsset.metadata.decimals ||
    !Number.isInteger(token.decimals)
  )
    return false
  const direct = resolveIntentsWalletAsset(token, 'mainnet')
  if (direct) return direct.assetId === walletAsset.asset.id
  if (walletAsset.asset.kind === 'token') {
    return resolveIntentsEvmAssets(catalog, getEvmNetworkConfigs('mainnet')).some(
      entry => entry.protocolAssetId === token.assetId && entry.assetId === walletAsset.asset.id
    )
  }
  if (walletAsset.asset.kind !== 'native' || walletAsset.asset.namespace !== 'slip44') return false
  // Bundled native assets (ZEC, BTC and EVM gas) have no contract address.
  const mappedId = resolveProtocolAssetIdForWalletAsset(walletAsset.asset.id)
  if (token.assetId !== mappedId || token.contractAddress) return false
  const chainId = walletAsset.asset.chainId
  return chainId === getZcashChainId('mainnet')
    ? ['zec', 'zcash'].includes(token.blockchain.toLowerCase())
    : chainId === getBitcoinChainId('mainnet')
      ? token.blockchain.toLowerCase() === 'btc'
      : resolveIntentsEvmChainId(token.blockchain, getEvmNetworkConfigs('mainnet')) === chainId
}

/** Match routes by wallet asset identity, never by symbol or a token's display label. */
export function resolveGasStationDepositOrigin(input: {
  readonly assetId: string
  readonly network: Network
  readonly portfolio: PortfolioReadModel
  readonly catalog: readonly SwapToken[]
  readonly requireFresh?: boolean
}): SwapToken | null {
  if (input.network !== 'mainnet') return null
  if (input.assetId.startsWith(`${getBitcoinChainId('mainnet')}/`)) return null
  const walletAssets = input.portfolio.assets.filter(view => view.asset.id === input.assetId)
  if (walletAssets.length !== 1) return null
  if (input.requireFresh !== false && walletAssets[0].freshness !== 'fresh') return null
  const origins = input.catalog.filter(token =>
    walletAssetMatchesIntentsToken(walletAssets[0], token, input.catalog)
  )
  return origins.length === 1 ? origins[0] : null
}

/** Match routes by wallet asset identity, never by symbol or a token's display label. */
export function resolveGasStationDepositPair(input: {
  readonly assetId: string
  readonly network: Network
  readonly portfolio: PortfolioReadModel
  readonly catalog: readonly SwapToken[]
  readonly target: GasStationDepositTarget | null
  readonly requireFresh?: boolean
}): { origin: SwapToken; destination: SwapToken; recipient: string } | null {
  // Quote and send still settle through EVM, Solana, or NEAR; keep ZEC listed separately.
  if (input.assetId.startsWith(`${getZcashChainId('mainnet')}/`)) return null
  const origin = resolveGasStationDepositOrigin(input)
  const target = input.target
  if (!origin || !target) return null
  const destinations = input.catalog.filter(
    token =>
      token.assetId === target.protocolId &&
      token.blockchain.toLowerCase() === 'near' &&
      token.contractAddress === target.protocolId.slice('nep141:'.length) &&
      token.decimals === 6 &&
      !isDeprecatedIntentsToken(token)
  )
  if (destinations.length !== 1) return null
  return { origin, destination: destinations[0], recipient: target.recipient }
}

/** Quote only the exact held asset and the advertised NEAR USDC deposit route. */
export async function fetchGasStationDepositQuote(input: {
  readonly assetId: string
  readonly network: Network
  readonly portfolio: PortfolioReadModel
  readonly catalog: readonly SwapToken[]
  readonly target: GasStationDepositTarget | null
  readonly amount: string // base units
  readonly refundTo: string
  readonly viewer: QuoteParams['viewer']
  readonly signal?: AbortSignal
}): Promise<QuoteResult> {
  const pair = resolveGasStationDepositPair(input)
  const asset = input.portfolio.assets.find(view => view.asset.id === input.assetId)
  if (
    !pair ||
    !asset ||
    !/^[1-9]\d*$/.test(input.amount) ||
    !/^\d+$/.test(asset.balance.availableRaw) ||
    new Big(input.amount).gt(asset.balance.availableRaw) ||
    !input.refundTo ||
    !input.viewer ||
    input.viewer.walletAddress.toLowerCase() !== input.refundTo.toLowerCase() ||
    !['evm', 'near', 'solana'].includes(input.viewer.chainFamily) ||
    input.signal?.aborted
  ) {
    throw new Error('Gas Station deposit quote is unavailable for this asset or amount')
  }
  return fetchQuote(
    {
      originAsset: pair.origin.assetId,
      destinationAsset: pair.destination.assetId,
      amount: input.amount,
      refundTo: input.refundTo,
      recipient: pair.recipient,
      gasDepositsChainFamily: input.viewer.chainFamily as 'evm' | 'solana' | 'near',
      gasDepositsAddress: input.refundTo,
      viewer: input.viewer,
      validateQuoteRequest: true,
      signal: input.signal
    },
    GAS_STATION_QUOTE_ENDPOINT
  )
}
