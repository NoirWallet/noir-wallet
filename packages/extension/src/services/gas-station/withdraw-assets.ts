import {
  getEvmNetworkConfigs,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import { parseSolanaPublicKey } from '@/core/chains/solana'
import { isDeprecatedIntentsToken, resolveIntentsEvmChainId } from '@/core/chains/intents-assets'
import { resolveSwapTokenIconUrl, type SwapToken } from '@/core/chains/swap-token-catalog'
import {
  selectGasStationWithdrawAddresses,
  type GasStationWithdrawAddress
} from '@/core/gas-station/withdrawal-addresses'
import { normalizeGasStationWithdrawRecipient } from '@/core/gas-station/withdrawal-recipient'
import type { Network } from '@/types'
import type { ChainToken, GasStationChain } from '@/core/gas-station/catalog-types'

export type GasStationWithdrawFamily = 'evm' | 'solana' | 'near'

export type GasStationStablecoinWithdrawAsset = {
  readonly kind: 'stablecoin'
  readonly key: string
  readonly family: GasStationWithdrawFamily
  readonly chain: string
  readonly token: 'USDC' | 'USDT'
  readonly symbol: string
  readonly decimals: number
  readonly blockchain: string
  readonly chainLabel: string
  readonly iconChain: string
  readonly iconUrl?: string
}

export type GasStationCatalogWithdrawAsset = {
  readonly kind: 'asset'
  readonly key: string
  readonly family: GasStationWithdrawFamily
  readonly assetId: string
  readonly symbol: string
  readonly decimals: number
  readonly blockchain: string
  readonly chainLabel: string
  readonly iconChain: string
  readonly iconUrl?: string
}

export type GasStationWithdrawAsset =
  | GasStationStablecoinWithdrawAsset
  | GasStationCatalogWithdrawAsset

const CHAIN_LABELS: Readonly<Record<string, string>> = {
  eth: 'Ethereum',
  bnb: 'BNB Chain',
  bsc: 'BNB Chain',
  base: 'Base',
  arb: 'Arbitrum',
  op: 'Optimism',
  pol: 'Polygon',
  sol: 'Solana',
  near: 'NEAR',
  avax: 'Avalanche',
  gnosis: 'Gnosis',
  monad: 'Monad',
  plasma: 'Plasma',
  xlayer: 'X Layer',
  bera: 'Berachain'
}

const CHAIN_ICONS: Readonly<Record<string, string>> = {
  bnb: 'bsc',
  bsc: 'bsc',
  arb: 'arbitrum',
  op: 'optimism',
  pol: 'polygon',
  sol: 'solana'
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

function chainLabel(blockchain: string): string {
  return CHAIN_LABELS[blockchain] ?? blockchain.toUpperCase()
}

function iconChain(blockchain: string): string {
  return CHAIN_ICONS[blockchain] ?? blockchain
}

function stablecoinBlockchain(chain: GasStationChain): string {
  if (chain.chain === 'bnb') return 'bsc'
  if (chain.chain === 'sol') return 'sol'
  return chain.chain
}

/** Bindable destination family for a 1Click catalog token, or null when the wallet cannot bind it. */
export function resolveGasStationWithdrawFamily(
  blockchain: string,
  network: Network
): GasStationWithdrawFamily | null {
  const normalized = blockchain.trim().toLowerCase()
  if (normalized === 'sol' || normalized === 'solana') return 'solana'
  if (normalized === 'near') return 'near'
  return resolveIntentsEvmChainId(blockchain, getEvmNetworkConfigs(network)) ? 'evm' : null
}

/** Wallet chain ID for a withdraw asset, or null when this build cannot operate that chain. */
export function gasStationWithdrawAssetChainId(
  asset: Pick<GasStationWithdrawAsset, 'family' | 'blockchain'>,
  network: Network
): string | null {
  if (asset.family === 'near') return getNearNetworkConfig(network).chainId
  if (asset.family === 'solana') {
    return getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId
  }
  return resolveIntentsEvmChainId(asset.blockchain, getEvmNetworkConfigs(network))
}

/** Current-account addresses on the asset chain. Empty when the wallet does not support that chain. */
export function currentAccountGasStationWithdrawAddresses(
  account: {
    readonly networks: readonly {
      readonly chain: { readonly id: string }
      readonly addresses: readonly GasStationWithdrawAddress[]
    }[]
  } | null,
  asset: GasStationWithdrawAsset,
  network: Network
): string[] {
  const chainId = gasStationWithdrawAssetChainId(asset, network)
  if (!account || !chainId) return []
  const match = account.networks.find(item => item.chain.id === chainId)
  return match ? selectGasStationWithdrawAddresses(asset.family, match.addresses) : []
}

/** Default Send-to address: current-chain wallet address when supported, otherwise empty. */
export function defaultGasStationWithdrawRecipient(input: {
  readonly account: {
    readonly networks: readonly {
      readonly chain: { readonly id: string }
      readonly addresses: readonly GasStationWithdrawAddress[]
    }[]
  } | null
  readonly asset: GasStationWithdrawAsset
  readonly network: Network
  readonly boundAddresses: readonly string[]
}): string {
  const addresses = currentAccountGasStationWithdrawAddresses(
    input.account,
    input.asset,
    input.network
  )
  if (input.asset.kind !== 'stablecoin') return addresses[0] ?? ''
  const bound = new Set(
    input.boundAddresses.map(address =>
      normalizeGasStationWithdrawRecipient(input.asset.family, address)
    )
  )
  return (
    addresses.find(address =>
      bound.has(normalizeGasStationWithdrawRecipient(input.asset.family, address))
    ) ?? ''
  )
}

function catalogTokenMatchesStablecoin(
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
  if (chain.chain_family === 'evm') {
    return (
      resolveIntentsEvmChainId(token.blockchain, getEvmNetworkConfigs(network)) ===
        `eip155:${chain.chain_id}` &&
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

function isCoveredStablecoin(
  token: SwapToken,
  chains: readonly GasStationChain[],
  network: Network
): boolean {
  return chains.some(chain =>
    chain.tokens.some(
      gasToken =>
        (gasToken.symbol === 'USDC' || gasToken.symbol === 'USDT') &&
        catalogTokenMatchesStablecoin(token, chain, gasToken, network)
    )
  )
}

function catalogIcon(catalog: readonly SwapToken[], match: (token: SwapToken) => boolean) {
  const token = catalog.find(match)
  return token ? resolveSwapTokenIconUrl(token) : undefined
}

/** USDC/USDT from chains, then bindable 1Click tokens that are not those stablecoins. */
export function listGasStationWithdrawAssets(input: {
  readonly chains: readonly GasStationChain[]
  readonly catalog: readonly SwapToken[]
  readonly network: Network
}): GasStationWithdrawAsset[] {
  const assets: GasStationWithdrawAsset[] = []
  for (const chain of input.chains) {
    if (
      !chain.withdraw_enabled ||
      (chain.chain_family !== 'evm' &&
        chain.chain_family !== 'solana' &&
        chain.chain_family !== 'near')
    )
      continue
    for (const token of chain.tokens) {
      if (!token.withdraw_enabled || (token.symbol !== 'USDC' && token.symbol !== 'USDT')) continue
      const blockchain = stablecoinBlockchain(chain)
      const iconUrl = catalogIcon(input.catalog, item =>
        catalogTokenMatchesStablecoin(item, chain, token, input.network)
      )
      assets.push({
        kind: 'stablecoin',
        key: `stable:${chain.chain}:${token.symbol}`,
        family: chain.chain_family,
        chain: chain.chain,
        token: token.symbol,
        symbol: token.symbol,
        decimals: token.decimals,
        blockchain,
        chainLabel: chainLabel(chain.chain),
        iconChain: iconChain(chain.chain),
        ...(iconUrl ? { iconUrl } : {})
      })
    }
  }

  const seen = new Set<string>()
  for (const token of input.catalog) {
    if (seen.has(token.assetId) || isDeprecatedIntentsToken(token)) continue
    const family = resolveGasStationWithdrawFamily(token.blockchain, input.network)
    if (!family || isCoveredStablecoin(token, input.chains, input.network)) continue
    seen.add(token.assetId)
    const iconUrl = resolveSwapTokenIconUrl(token)
    assets.push({
      kind: 'asset',
      key: `asset:${token.assetId}`,
      family,
      assetId: token.assetId,
      symbol: token.symbol,
      decimals: token.decimals,
      blockchain: token.blockchain,
      chainLabel: chainLabel(token.blockchain.toLowerCase()),
      iconChain: iconChain(token.blockchain.toLowerCase()),
      ...(iconUrl ? { iconUrl } : {})
    })
  }
  return assets
}

export function findGasStationWithdrawCatalogToken(
  catalog: readonly SwapToken[],
  assetId: string,
  network: Network
): SwapToken | null {
  const matches = catalog.filter(
    token =>
      token.assetId === assetId &&
      !isDeprecatedIntentsToken(token) &&
      resolveGasStationWithdrawFamily(token.blockchain, network) !== null
  )
  return matches.length === 1 ? matches[0] : null
}

export function defaultGasStationWithdrawAsset(
  assets: readonly GasStationWithdrawAsset[]
): GasStationWithdrawAsset | undefined {
  return (
    assets.find(asset => asset.kind === 'stablecoin' && asset.token === 'USDT') ??
    assets.find(asset => asset.kind === 'stablecoin') ??
    assets[0]
  )
}

export function boundGasStationWithdrawFamilies(
  items: readonly { readonly chain_family: string; readonly bound: boolean }[]
): GasStationWithdrawFamily[] {
  const families = new Set<GasStationWithdrawFamily>()
  for (const item of items) {
    if (!item.bound) continue
    if (
      item.chain_family === 'evm' ||
      item.chain_family === 'solana' ||
      item.chain_family === 'near'
    )
      families.add(item.chain_family)
  }
  return [...families]
}

export function boundGasStationWithdrawAddresses(
  items: readonly {
    readonly chain_family: string
    readonly address: string
    readonly bound: boolean
  }[],
  family: GasStationWithdrawFamily
): string[] {
  const addresses: string[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!item.bound || item.chain_family !== family || seen.has(item.address)) continue
    seen.add(item.address)
    addresses.push(item.address)
  }
  return addresses
}

/** USDC/USDT stay on bound families; other tokens do not require a bound recipient. */
export function filterGasStationWithdrawAssetsByBoundFamilies(
  assets: readonly GasStationWithdrawAsset[],
  boundFamilies: readonly GasStationWithdrawFamily[]
): GasStationWithdrawAsset[] {
  const allowed = new Set(boundFamilies)
  return assets.filter(asset => asset.kind !== 'stablecoin' || allowed.has(asset.family))
}

/** Non-main accounts can withdraw catalog tokens, but not USDC or USDT. */
export function filterGasStationWithdrawAssetsForAccount(
  assets: readonly GasStationWithdrawAsset[],
  mainAccount: boolean
): GasStationWithdrawAsset[] {
  if (mainAccount) return [...assets]
  return assets.filter(
    asset => asset.kind !== 'stablecoin' && asset.symbol !== 'USDC' && asset.symbol !== 'USDT'
  )
}
