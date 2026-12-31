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
import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import type { FundingSource, Network } from '@/types'
import type { GasStationDepositTarget } from '@/store/gas-station-store'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'
import { parseNearAccountId } from '@/core/chains/near'
import { parseSolanaPublicKey } from '@/core/chains/solana'
import { parseZcashAddress } from '@/core/zcash/address'
import { resolveProtocolAssetIdForWalletAsset } from '@/popup/services/portfolio-token-swap-icon'
import { fetchQuote } from '@/services/swap/one-click-swap-quote'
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

export type GasStationDepositCatalogCreditFamily = 'evm' | 'solana' | 'near'
export type GasStationDepositCreditFamily = GasStationDepositCatalogCreditFamily | 'zec'

const GAS_STATION_ZEC_CREDIT_ADDRESS = /^[0-9a-f]{66}$/

function parseGasStationDepositCreditAddress(
  chainFamily: GasStationDepositCatalogCreditFamily,
  value: string,
  scheme: string
): string | null {
  if (scheme !== chainFamily) return null
  if (chainFamily === 'evm') return /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : null
  return chainFamily === 'solana' ? parseSolanaPublicKey(value) : parseNearAccountId(value)
}

export function parseGasStationDepositZecCreditAddress(value: string): string | null {
  const address = value.toLowerCase()
  return GAS_STATION_ZEC_CREDIT_ADDRESS.test(address) ? address : null
}

function isGasStationDepositCatalogCreditFamily(
  family: string
): family is GasStationDepositCatalogCreditFamily {
  return family === 'evm' || family === 'solana' || family === 'near'
}

function resolveCreditFromAccount(
  account: AccountNetworksView,
  chainFamily: GasStationDepositCatalogCreditFamily,
  sourceChainId: string
): { chainFamily: GasStationDepositCatalogCreditFamily; address: string } | null {
  const networks = account.networks.filter(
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
  try {
    const address = parseGasStationDepositCreditAddress(chainFamily, value, scheme)
    return address ? { chainFamily, address } : null
  } catch {
    return null
  }
}

function creditFamilyRank(family: string): number {
  return family === 'evm' ? 0 : family === 'solana' ? 1 : family === 'near' ? 2 : 3
}

function resolveAnyCreditFromAccount(
  account: AccountNetworksView
): { chainFamily: GasStationDepositCatalogCreditFamily; address: string } | null {
  const networks = [...account.networks]
    .filter(
      network =>
        isGasStationDepositCatalogCreditFamily(network.chain.family) &&
        network.chain.network.kind === 'mainnet'
    )
    .sort((left, right) => {
      const familyDelta = creditFamilyRank(left.chain.family) - creditFamilyRank(right.chain.family)
      if (familyDelta !== 0) return familyDelta
      if (left.chain.id === 'eip155:1') return -1
      if (right.chain.id === 'eip155:1') return 1
      return left.chain.id.localeCompare(right.chain.id)
    })
  for (const network of networks) {
    const credit = resolveCreditFromAccount(
      account,
      network.chain.family as GasStationDepositCatalogCreditFamily,
      network.chain.id
    )
    if (credit) return credit
  }
  return null
}

/** Catalog credit is an EVM, Solana, or NEAR receive address on the depositing account. */
export function resolveGasStationDepositGasCredit(
  account: AccountNetworksView | null,
  payerFamily: string,
  sourceChainId: string
): { chainFamily: GasStationDepositCatalogCreditFamily; address: string } | null {
  if (!account) return null
  if (isGasStationDepositCatalogCreditFamily(payerFamily)) {
    return resolveCreditFromAccount(account, payerFamily, sourceChainId)
  }
  if (payerFamily !== 'zcash') return null
  return resolveAnyCreditFromAccount(account)
}

export function gasStationAccountNeedsZecDepositCredit(
  account: AccountNetworksView | null,
  payerFamily: string,
  sourceChainId: string
): boolean {
  return Boolean(
    account &&
    account.networks.some(
      network => network.chain.family === 'zcash' && network.chain.network.kind === 'mainnet'
    ) &&
    !resolveGasStationDepositGasCredit(account, payerFamily, sourceChainId)
  )
}

function zcashViewerMatchesRefund(
  viewer: NonNullable<QuoteParams['viewer']>,
  refundTo: string
): boolean {
  try {
    const refund = parseZcashAddress(refundTo, 'mainnet')
    const owner = parseZcashAddress(viewer.walletAddress, 'mainnet')
    if (owner.scheme !== 'zcash-transparent-p2pkh') return false
    if (viewer.signingMode === 'transparent') {
      return refund.scheme === 'zcash-transparent-p2pkh' && owner.address === refund.address
    }
    return viewer.signingMode === 'derived' && refund.scheme === 'zcash-full-unified'
  } catch {
    return false
  }
}

/** Refunds return to the selected Legacy or Shield address on the funding account. */
export function resolveGasStationDepositZcashRefund(
  account: AccountNetworksView | null,
  network: Network,
  source: FundingSource | undefined
): string | null {
  if (!account || (source !== 'transparent' && source !== 'shielded')) return null
  const networks = account.networks.filter(
    item => item.chain.family === 'zcash' && item.chain.id === getZcashChainId(network)
  )
  if (networks.length !== 1) return null
  const scheme = source === 'transparent' ? 'zcash-transparent-p2pkh' : 'zcash-shielded-unified'
  const matches = networks[0].addresses.filter(address => address.scheme === scheme)
  const preferred = matches.filter(address => address.preferredForReceive)
  const chosen = preferred.length === 1 ? preferred[0] : matches.length === 1 ? matches[0] : null
  if (!chosen) return null
  try {
    return parseZcashAddress(chosen.value, network).address
  } catch {
    return null
  }
}

export interface GasStationZcashDepositSource {
  readonly family: 'zcash'
  readonly sourceAssetId: string
  readonly asset: PortfolioAssetView
  readonly networkFeeAsset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly refundAddress: string
  readonly fundingSource: 'transparent' | 'shielded'
  readonly sourceAddress: string
  readonly viewerAddress: string
  readonly availableRaw: string
}

/** Bind a ZEC deposit to the selected Legacy or Shield source and its refund address. */
export function resolveGasStationZcashDepositSource(input: {
  readonly assetId: string
  readonly network: Network
  readonly portfolio: PortfolioReadModel
  readonly catalog: readonly SwapToken[]
  readonly fundingSource: FundingSource | undefined
  readonly refundAddress: string | null
  readonly viewerAddress: string | null
  readonly availableRaw: string | null
}): GasStationZcashDepositSource | null {
  if (
    input.network !== 'mainnet' ||
    (input.fundingSource !== 'transparent' && input.fundingSource !== 'shielded') ||
    !input.refundAddress ||
    !input.viewerAddress ||
    !input.availableRaw ||
    !/^\d+$/.test(input.availableRaw)
  )
    return null
  const origin = resolveGasStationDepositOrigin({
    assetId: input.assetId,
    network: input.network,
    portfolio: input.portfolio,
    catalog: input.catalog,
    requireFresh: false
  })
  const assets = input.portfolio.assets.filter(view => view.asset.id === input.assetId)
  const chain = input.portfolio.chains.find(
    item => item.chain.id === getZcashChainId(input.network)
  )
  if (
    !origin ||
    assets.length !== 1 ||
    assets[0].asset.chainId !== getZcashChainId(input.network) ||
    assets[0].asset.kind !== 'native' ||
    !chain ||
    chain.chain.family !== 'zcash'
  )
    return null
  try {
    const refund = parseZcashAddress(input.refundAddress, input.network)
    const viewer = parseZcashAddress(input.viewerAddress, input.network)
    const expectedScheme =
      input.fundingSource === 'transparent' ? 'zcash-transparent-p2pkh' : 'zcash-full-unified'
    if (refund.scheme !== expectedScheme || viewer.scheme !== 'zcash-transparent-p2pkh') return null
    if (input.fundingSource === 'transparent' && viewer.address !== refund.address) return null
    return Object.freeze({
      family: 'zcash',
      sourceAssetId: origin.assetId,
      asset: assets[0],
      networkFeeAsset: assets[0],
      chain,
      refundAddress: refund.address,
      fundingSource: input.fundingSource,
      sourceAddress: refund.address,
      viewerAddress: viewer.address,
      availableRaw: input.availableRaw
    })
  } catch {
    return null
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
  readonly availableRaw?: string
  readonly refundTo: string
  readonly viewer: QuoteParams['viewer']
  readonly creditAccount?: {
    readonly chainFamily: GasStationDepositCreditFamily
    readonly address: string
  }
  readonly requireFresh?: boolean
  readonly signal?: AbortSignal
}): Promise<QuoteResult> {
  const pair = resolveGasStationDepositPair({
    ...input,
    requireFresh: input.requireFresh ?? input.viewer?.chainFamily !== 'zcash'
  })
  const asset = input.portfolio.assets.find(view => view.asset.id === input.assetId)
  const spendableRaw = input.availableRaw ?? asset?.balance.availableRaw
  const refundMatchesViewer =
    input.viewer?.chainFamily === 'zcash'
      ? zcashViewerMatchesRefund(input.viewer, input.refundTo)
      : input.viewer?.walletAddress.toLowerCase() === input.refundTo.toLowerCase()
  const creditAccount =
    input.creditAccount ??
    (input.viewer && ['evm', 'solana', 'near'].includes(input.viewer.chainFamily)
      ? {
          chainFamily: input.viewer.chainFamily as GasStationDepositCatalogCreditFamily,
          address: input.refundTo
        }
      : null)
  if (
    !pair ||
    !asset ||
    !/^[1-9]\d*$/.test(input.amount) ||
    !spendableRaw ||
    !/^\d+$/.test(spendableRaw) ||
    new Big(input.amount).gt(spendableRaw) ||
    !input.refundTo ||
    !input.viewer ||
    !creditAccount?.address ||
    !refundMatchesViewer ||
    !['evm', 'near', 'solana', 'zcash'].includes(input.viewer.chainFamily) ||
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
