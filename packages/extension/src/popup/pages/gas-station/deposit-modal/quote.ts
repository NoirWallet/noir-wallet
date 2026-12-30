import { parseNearAccountId } from '@/core/chains/near'
import { parseSolanaPublicKey } from '@/core/chains/solana'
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
import type {
  AccountNetworksCatalogView,
  AccountNetworksView
} from '@/popup/services/account-networks-client'
import { parseZcashAddress } from '@/core/zcash/address'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/lib/gas-station-primary-account'
import { resolveProtocolAssetIdForWalletAsset } from '@/popup/services/portfolio-token-swap-icon'
import { fetchQuote } from '@/services/swap/one-click-swap-quote'
import { getRheaAccessTokens, RHEA_API_URL, WNEAR_NEAR_ASSET } from '@/config/intents'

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

const WRAP_NEAR_CONTRACT = 'wrap.near'

/**
 * 1Click lists wNEAR as wrap.near. Native NEAR shares that protocol asset, so the
 * deposit catalog needs the same contract-less native row Swap derives from wNEAR.
 */
export function withGasStationNativeNearDepositToken(
  catalog: readonly SwapToken[]
): readonly SwapToken[] {
  if (
    catalog.some(
      token =>
        token.assetId === WNEAR_NEAR_ASSET &&
        token.blockchain.toLowerCase() === 'near' &&
        !token.contractAddress
    )
  ) {
    return catalog
  }
  const wrappedIndex = catalog.findIndex(
    token =>
      token.assetId === WNEAR_NEAR_ASSET &&
      token.blockchain.toLowerCase() === 'near' &&
      token.contractAddress === WRAP_NEAR_CONTRACT
  )
  if (wrappedIndex < 0) return catalog
  const wrapped = catalog[wrappedIndex]
  const native = Object.freeze({
    ...wrapped,
    contractAddress: null,
    symbol: 'NEAR'
  })
  return Object.freeze([...catalog.slice(0, wrappedIndex), native, ...catalog.slice(wrappedIndex)])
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
  const catalog = withGasStationNativeNearDepositToken(input.catalog)
  const origins = catalog.filter(token =>
    walletAssetMatchesIntentsToken(walletAssets[0], token, catalog)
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

type GasStationDepositCredit = {
  readonly chainFamily: GasStationDepositCatalogCreditFamily
  readonly address: string
}

function isGasStationDepositCatalogCreditFamily(
  family: string
): family is GasStationDepositCatalogCreditFamily {
  return family === 'evm' || family === 'solana' || family === 'near'
}

function resolvePrimaryGasStationAccount(
  catalog: AccountNetworksCatalogView | null
): AccountNetworksView | null {
  const primary = resolveGasStationPrimaryAccountFromCatalog(catalog)
  const mainAccounts =
    catalog?.accounts.filter(
      account => account.walletId === primary?.walletId && account.accountIndex === 0
    ) ?? []
  if (!primary || mainAccounts.length !== 1) return null
  return mainAccounts[0]
}

function resolveCreditFromAccount(
  account: AccountNetworksView,
  chainFamily: GasStationDepositCatalogCreditFamily,
  sourceChainId: string
): GasStationDepositCredit | null {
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

function resolveAnyCreditFromAccount(account: AccountNetworksView): GasStationDepositCredit | null {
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

function primaryAccountHasZcashMainnet(account: AccountNetworksView): boolean {
  return account.networks.some(
    network => network.chain.family === 'zcash' && network.chain.network.kind === 'mainnet'
  )
}

/** Gas credit belongs to the Gas Station signing wallet's index-zero account. */
export function resolveGasStationDepositCreditAccount(
  catalog: AccountNetworksCatalogView | null,
  chainFamily: GasStationDepositCatalogCreditFamily,
  sourceChainId: string
): { chainFamily: GasStationDepositCatalogCreditFamily; address: string } | null {
  const primary = resolvePrimaryGasStationAccount(catalog)
  return primary ? resolveCreditFromAccount(primary, chainFamily, sourceChainId) : null
}

/** Catalog credit is an index-zero EVM, Solana, or NEAR receive address. */
export function resolveGasStationDepositGasCredit(
  catalog: AccountNetworksCatalogView | null,
  payerFamily: string,
  sourceChainId: string
): { chainFamily: GasStationDepositCatalogCreditFamily; address: string } | null {
  const primary = resolvePrimaryGasStationAccount(catalog)
  if (!primary) return null
  if (isGasStationDepositCatalogCreditFamily(payerFamily)) {
    return resolveCreditFromAccount(primary, payerFamily, sourceChainId)
  }
  if (payerFamily !== 'zcash') return null
  return resolveAnyCreditFromAccount(primary)
}

/**
 * Index-zero has no receive address for the payer's chain family, for example a NEAR deposit
 * while the primary account enabled only Zcash and EVM. Gas credit then uses the account/token
 * compressed pubkey, which login already bound, instead of leaving the deposit without a quote.
 */
export function gasStationPrimaryNeedsZecDepositCredit(
  catalog: AccountNetworksCatalogView | null,
  payerFamily: string,
  sourceChainId: string
): boolean {
  const primary = resolvePrimaryGasStationAccount(catalog)
  return Boolean(
    primary &&
    primaryAccountHasZcashMainnet(primary) &&
    !resolveGasStationDepositGasCredit(catalog, payerFamily, sourceChainId)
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
  readonly creditAccount: {
    readonly chainFamily: GasStationDepositCreditFamily
    readonly address: string
  }
  readonly accountCatalog: AccountNetworksCatalogView | null
  readonly signal?: AbortSignal
}): Promise<QuoteResult> {
  // Route matching can ignore freshness so a Zcash sync tick does not fail an in-flight quote.
  const pair = resolveGasStationDepositPair({ ...input, requireFresh: false })
  const asset = input.portfolio.assets.find(view => view.asset.id === input.assetId)
  const catalogCredit =
    asset && input.viewer
      ? resolveGasStationDepositGasCredit(
          input.accountCatalog,
          input.viewer.chainFamily,
          asset.asset.chainId
        )
      : null
  const zecCreditAddress =
    !catalogCredit &&
    asset &&
    input.viewer &&
    gasStationPrimaryNeedsZecDepositCredit(
      input.accountCatalog,
      input.viewer.chainFamily,
      asset.asset.chainId
    ) &&
    input.creditAccount?.chainFamily === 'zec'
      ? parseGasStationDepositZecCreditAddress(input.creditAccount.address)
      : null
  const creditAccount = catalogCredit
    ? catalogCredit
    : zecCreditAddress
      ? { chainFamily: 'zec' as const, address: zecCreditAddress }
      : null
  const spendableRaw = input.availableRaw ?? asset?.balance.availableRaw
  const refundMatchesViewer =
    input.viewer?.chainFamily === 'zcash'
      ? zcashViewerMatchesRefund(input.viewer, input.refundTo)
      : input.viewer?.walletAddress.toLowerCase() === input.refundTo.toLowerCase()
  const creditAddressMatches =
    creditAccount &&
    input.creditAccount &&
    creditAccount.chainFamily === input.creditAccount.chainFamily &&
    creditAccount.address ===
      (input.creditAccount.chainFamily === 'evm' || input.creditAccount.chainFamily === 'zec'
        ? input.creditAccount.address.toLowerCase()
        : input.creditAccount.address)
  if (
    !pair ||
    !asset ||
    !/^[1-9]\d*$/.test(input.amount) ||
    !spendableRaw ||
    !/^\d+$/.test(spendableRaw) ||
    new Big(input.amount).gt(spendableRaw) ||
    !input.refundTo ||
    !input.viewer ||
    !input.creditAccount?.address ||
    !creditAccount ||
    !creditAddressMatches ||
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
