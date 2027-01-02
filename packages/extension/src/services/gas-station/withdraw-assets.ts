import { getEvmNetworkConfigs, getNearNetworkConfig } from '@/config/networks'
import { isDeprecatedIntentsToken, resolveIntentsEvmChainId } from '@/core/chains/intents-assets'
import { nearFungibleAssetId } from '@/core/chains/near/near-portfolio-assets'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import {
  selectGasStationWithdrawAddresses,
  type GasStationWithdrawAddress
} from '@/core/gas-station/withdrawal-addresses'
import { normalizeGasStationWithdrawRecipient } from '@/core/gas-station/withdrawal-recipient'
import type { Network } from '@/types'
import type { ChainToken, GasStationChain } from '@/core/gas-station/catalog-types'

type GasStationWithdrawFamily = 'evm' | 'near'

function isWithdrawFamily(family: string): family is GasStationWithdrawFamily {
  return family === 'evm' || family === 'near'
}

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
  readonly iconToken?: SwapToken
  readonly iconAssetId: string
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
  readonly iconToken: SwapToken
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
  pol: 'polygon'
}

function chainLabel(blockchain: string): string {
  return CHAIN_LABELS[blockchain] ?? blockchain.toUpperCase()
}

function iconChain(blockchain: string): string {
  return CHAIN_ICONS[blockchain] ?? blockchain
}

function stablecoinBlockchain(chain: GasStationChain): string {
  if (chain.chain === 'bnb') return 'bsc'
  return chain.chain
}

/** Destination family for a supported Gas Station withdrawal. */
export function resolveGasStationWithdrawFamily(
  blockchain: string,
  network: Network
): GasStationWithdrawFamily | null {
  if (blockchain.trim().toLowerCase() === 'near') return 'near'
  return resolveIntentsEvmChainId(blockchain, getEvmNetworkConfigs(network)) ? 'evm' : null
}

/** Wallet chain ID for a withdraw asset, or null when this build cannot operate that chain. */
function gasStationWithdrawAssetChainId(
  asset: Pick<GasStationWithdrawAsset, 'family' | 'blockchain'>,
  network: Network
): string | null {
  if (asset.family === 'near') return getNearNetworkConfig(network).chainId
  return asset.family === 'evm'
    ? resolveIntentsEvmChainId(asset.blockchain, getEvmNetworkConfigs(network))
    : null
}

/** Current-account addresses on the asset chain. Empty when the wallet does not support that chain. */
function currentAccountGasStationWithdrawAddresses(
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

export function catalogTokenMatchesStablecoin(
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
      token.contractAddress.toLowerCase() === gasToken.contract.toLowerCase()
    )
  }
  if (chain.chain_family === 'near') {
    return token.blockchain.toLowerCase() === 'near' && token.contractAddress === gasToken.contract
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

/** USDC/USDT from chains, then bindable 1Click tokens that are not those stablecoins. */
export function listGasStationWithdrawAssets(input: {
  readonly chains: readonly GasStationChain[]
  readonly catalog: readonly SwapToken[]
  readonly network: Network
}): GasStationWithdrawAsset[] {
  const assets: GasStationWithdrawAsset[] = []
  for (const chain of input.chains) {
    if (!chain.withdraw_enabled || !isWithdrawFamily(chain.chain_family)) continue
    for (const token of chain.tokens) {
      if (!token.withdraw_enabled || (token.symbol !== 'USDC' && token.symbol !== 'USDT')) continue
      const blockchain = stablecoinBlockchain(chain)
      const iconToken = input.catalog.find(item =>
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
        iconToken,
        iconAssetId:
          chain.chain_family === 'evm'
            ? `eip155:${chain.chain_id}/erc20:${token.contract.toLowerCase()}`
            : nearFungibleAssetId(getNearNetworkConfig(input.network).chainId, token.contract)
      })
    }
  }

  const seen = new Set<string>()
  for (const token of input.catalog) {
    if (seen.has(token.assetId) || isDeprecatedIntentsToken(token)) continue
    const family = resolveGasStationWithdrawFamily(token.blockchain, input.network)
    if (!family || isCoveredStablecoin(token, input.chains, input.network)) continue
    seen.add(token.assetId)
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
      iconToken: token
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
    if (item.bound && isWithdrawFamily(item.chain_family)) families.add(item.chain_family)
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
