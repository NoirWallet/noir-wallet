import { addressAdapters } from '@/core/chains/registry/addresses'
import {
  isGasStationBindFamily,
  normalizeGasStationBindingAddress,
  type GasStationBindFamily
} from '@/core/gas-station/supported-chains'
import type { AdditionalReceiveTargetsView } from '@/services/account/receive-targets-client'
import type { DepositAsset } from './deposit-assets'
import Big from '@/lib/big'
import { getEvmNetworkConfigs } from '@/config/networks'
import {
  getBitcoinChainId,
  getZcashChainId
} from '@/core/chains/registry/product-chain-definitions'
import { resolveIntentsEvmAssets } from '@/services/tokens/intents-evm-assets'
import { resolveIntentsEvmChainId, isDeprecatedIntentsToken } from '@/core/chains/intents-assets'
import { resolveIntentsWalletAsset } from '@/services/tokens/intents-wallet-assets'
import type {
  QuoteParams,
  QuoteResult
} from '@/services/clients/near-intents/one-click/intents-api'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { Network } from '@/types'
import type { GasStationDepositTarget } from '@/core/gas-station/deposit-target'
import type { AccountNetworksCatalogView } from '@/services/account/account-networks-client'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/core/gas-station/primary-account'
import { resolveProtocolAssetIdForWalletAsset } from '@/services/swap/portfolio-token-swap-icon'
import { fetchQuote } from '@/services/clients/near-intents/one-click/swap-quote'
import { getRheaAccessTokens, RHEA_API_URL } from '@/config/intents'

// Temporary Gas Station quote override for the private indexer.
const GAS_STATION_QUOTE_API_URL = RHEA_API_URL
const GAS_STATION_QUOTE_ACCESS_TOKEN = getRheaAccessTokens().swap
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
  // Bundled native assets (ZEC and EVM gas) have no contract address.
  const mappedId = resolveProtocolAssetIdForWalletAsset(walletAsset.asset.id)
  if (token.assetId !== mappedId || token.contractAddress) return false
  const chainId = walletAsset.asset.chainId
  return chainId === getZcashChainId('mainnet')
    ? ['zec', 'zcash'].includes(token.blockchain.toLowerCase())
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
  const walletAssets = input.portfolio.assets.filter(view => view.asset.id === input.assetId)
  if (walletAssets.length !== 1) return null
  if (walletAssets[0].asset.chainId === getBitcoinChainId('mainnet')) return null
  if (input.requireFresh !== false && walletAssets[0].freshness !== 'fresh') return null
  const origins = input.catalog.filter(token =>
    walletAssetMatchesIntentsToken(walletAssets[0], token, input.catalog)
  )
  return origins.length === 1 ? origins[0] : null
}

export function selectDefaultGasStationDepositAsset(
  assets: readonly DepositAsset[],
  network: Network,
  portfolio: PortfolioReadModel | null,
  catalog: readonly SwapToken[]
): DepositAsset | null {
  if (!portfolio || !catalog.length) return null
  return (
    assets.find(
      asset =>
        asset.available !== '0' &&
        asset.chainId !== getZcashChainId(network) &&
        resolveGasStationDepositOrigin({
          assetId: asset.assetId,
          network,
          portfolio,
          catalog,
          requireFresh: false
        })
    ) ?? null
  )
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

/** Gas credit belongs to the Gas Station signing wallet's index-zero account. */
export function resolveGasStationDepositCreditAccount(
  catalog: AccountNetworksCatalogView | null,
  chainFamily: GasStationBindFamily,
  sourceChainId: string
): { chainFamily: GasStationBindFamily; address: string } | null {
  if (!isGasStationBindFamily(chainFamily)) return null
  const primary = resolveGasStationPrimaryAccountFromCatalog(catalog)
  const mainAccounts =
    catalog?.accounts.filter(
      account => account.walletId === primary?.walletId && account.accountIndex === 0
    ) ?? []
  if (!primary || mainAccounts.length !== 1) return null
  const networks = mainAccounts[0].networks.filter(
    network =>
      network.chain.family === chainFamily &&
      network.chain.id === sourceChainId &&
      network.chain.network.kind === 'mainnet'
  )
  if (networks.length !== 1) return null
  const preferred = networks[0].addresses.filter(
    address => address.preferredForReceive && address.privacy === 'transparent'
  )
  if (preferred.length !== 1) return null
  const { value, scheme } = preferred[0]
  if (scheme !== chainFamily) return null
  try {
    const address = addressAdapters[chainFamily].validateAddress(value, networks[0].chain, scheme)
    return { chainFamily, address: normalizeGasStationBindingAddress(chainFamily, address) }
  } catch {
    return null
  }
}

export function resolveGasStationDepositAccounts(
  chainId: string | undefined,
  targets: AdditionalReceiveTargetsView | null,
  catalog: AccountNetworksCatalogView | null
) {
  const target = targets?.targets.find(item => item.chain.id === chainId)
  if (
    !target?.address ||
    target.kind !== target.chain.family ||
    !isGasStationBindFamily(target.kind)
  )
    return null
  const creditAccount = resolveGasStationDepositCreditAccount(catalog, target.kind, target.chain.id)
  if (!creditAccount) return null
  const refundTo = normalizeGasStationBindingAddress(target.kind, target.address)
  return {
    refundTo,
    creditAccount,
    viewer: { chainFamily: target.kind, walletAddress: refundTo, signingMode: 'public' as const }
  }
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
  readonly creditAccount: {
    readonly chainFamily: GasStationBindFamily
    readonly address: string
  }
  readonly accountCatalog: AccountNetworksCatalogView | null
  readonly signal?: AbortSignal
}): Promise<QuoteResult> {
  const pair = resolveGasStationDepositPair(input)
  const asset = input.portfolio.assets.find(view => view.asset.id === input.assetId)
  const creditAccount =
    asset && input.viewer && isGasStationBindFamily(input.viewer.chainFamily)
      ? resolveGasStationDepositCreditAccount(
          input.accountCatalog,
          input.viewer.chainFamily,
          asset.asset.chainId
        )
      : null
  if (
    !pair ||
    !asset ||
    !/^[1-9]\d*$/.test(input.amount) ||
    !/^\d+$/.test(asset.balance.availableRaw) ||
    new Big(input.amount).gt(asset.balance.availableRaw) ||
    !input.refundTo ||
    !input.viewer ||
    !input.creditAccount?.address ||
    !creditAccount ||
    creditAccount.chainFamily !== input.creditAccount.chainFamily ||
    creditAccount.address !==
      normalizeGasStationBindingAddress(creditAccount.chainFamily, input.creditAccount.address) ||
    input.creditAccount.chainFamily !== input.viewer.chainFamily ||
    normalizeGasStationBindingAddress(creditAccount.chainFamily, input.viewer.walletAddress) !==
      normalizeGasStationBindingAddress(creditAccount.chainFamily, input.refundTo) ||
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
      gasDepositsChainFamily: creditAccount.chainFamily,
      gasDepositsAddress: creditAccount.address,
      viewer: input.viewer,
      validateQuoteRequest: true,
      signal: input.signal
    },
    GAS_STATION_QUOTE_ENDPOINT
  )
}
