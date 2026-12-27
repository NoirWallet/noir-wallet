import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import {
  decodeNearContractId,
  isNearBridgeFungibleContract,
  NEAR_MAINNET_CHAIN_ID,
  nearOperationProtocolAssetId
} from '@/core/chains/near/near-portfolio-assets'
import type { UserEvmAssetCandidate, UserEvmAssetRecord } from '@/core/chains/user-assets'
import type { AssetDisplayMetadata } from '@/core/chains/domain'
import type { PortfolioAssetView } from '@/core/portfolio'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import { type RheaSwapToken } from '@/services/swap/rhea'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { readPancakeSwapTokens } from '@/services/tokens/pancakeswap'
import { userEvmAssetsClient } from '@/services/tokens/user-evm-assets-client'
import type { ManagedTokenRow } from '@/services/tokens/managed-token-list'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/core/swap/rhea-swap-request'

export interface InspectedTokenAddress {
  readonly candidate: UserEvmAssetCandidate
  readonly token: SwapToken
}

export interface TokenAddressMatch {
  readonly chainId: string
  readonly networkName: string
  readonly token: SwapToken
  readonly inspected?: InspectedTokenAddress
}

export function isEvmTokenContractAddress(value: string): boolean {
  const address = value.trim()
  return /^0x[0-9a-fA-F]{40}$/.test(address) && !/^0x0{40}$/i.test(address)
}

function requireNetwork(chainId: string) {
  const network = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings()).find(
    item => item.chainId === chainId
  )
  if (!network) throw new Error('Select an available EVM network')
  return network
}

function toDiscoveredSwapToken(
  asset: Pick<UserEvmAssetRecord, 'assetId' | 'chainId' | 'contractAddress' | 'metadata'>
): SwapToken {
  const network = requireNetwork(asset.chainId)
  const rheaChain = RHEA_SWAP_CHAIN_CATALOG.find(
    chain => chain.walletFamily === 'evm' && `eip155:${chain.apiChainId}` === asset.chainId
  )
  return Object.freeze({
    assetId: asset.assetId,
    blockchain: rheaChain?.blockchain ?? network.iconChain,
    contractAddress: asset.contractAddress,
    decimals: asset.metadata.decimals,
    icon: asset.metadata.iconUrl ?? null,
    price: 0,
    priceUpdatedAt: new Date(0).toISOString(),
    symbol: asset.metadata.symbol
  })
}

export async function discoverTokenAddresses(input: {
  chainIds: readonly string[]
  contractAddress: string
  signal: AbortSignal
  rpcOnly?: boolean
  onMatch: (match: TokenAddressMatch) => void
}) {
  const { signal, onMatch } = input
  const address = input.contractAddress.trim().toLowerCase()
  if (signal.aborted || !isEvmTokenContractAddress(address)) return
  const networks = resolveEvmNetworkCatalog(
    DEFAULT_NETWORK,
    getActiveChainEndpointSettings()
  ).filter(network => input.chainIds.includes(network.chainId))
  const catalog = input.rpcOnly
    ? null
    : await readPancakeSwapTokens(
        networks.map(network => `${network.chainId}/erc20:${address}`),
        signal
      ).catch(() => null)
  const missing: typeof networks = []
  for (const network of networks) {
    if (signal.aborted) return
    const { chainId } = network
    const assetId = `${chainId}/erc20:${address}`
    const metadata = catalog?.get(assetId)
    if (metadata) {
      const token = toDiscoveredSwapToken({
        chainId,
        assetId,
        contractAddress: address as `0x${string}`,
        metadata
      })
      onMatch({ chainId, networkName: network.displayName, token })
    } else missing.push(network)
  }
  const worker = async () => {
    while (!signal.aborted) {
      const network = missing.shift()
      if (!network) return
      const inspected = await inspectTokenAddress({
        chainId: network.chainId,
        contractAddress: address
      }).catch(() => null)
      if (inspected && !signal.aborted)
        onMatch({
          chainId: network.chainId,
          networkName: network.displayName,
          token: inspected.token,
          inspected
        })
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, missing.length) }, worker))
}

export async function addTokenAddressMatch(match: TokenAddressMatch, signal: AbortSignal) {
  signal.throwIfAborted()
  const { chainId, token } = match
  const inspected =
    match.inspected ??
    (await inspectTokenAddress({ chainId, contractAddress: token.contractAddress ?? '' }))
  signal.throwIfAborted()
  if (
    inspected.candidate.chainId !== chainId ||
    inspected.candidate.assetId !== token.assetId ||
    inspected.candidate.contractAddress !== token.contractAddress ||
    inspected.token.decimals !== token.decimals ||
    inspected.token.symbol !== token.symbol
  )
    throw new Error('Token metadata does not match the contract')
  const { candidate } = inspected
  requireNetwork(chainId)
  const added = await userEvmAssetsClient.add(candidate)
  if (added.assetId !== candidate.assetId || added.chainId !== chainId) {
    throw new Error('Token addition returned a different asset')
  }
  return inspected
}

export function toWalletEvmSwapToken(input: {
  readonly assetId: string
  readonly chainId: string
  readonly contractAddress: string
  readonly metadata: Pick<AssetDisplayMetadata, 'symbol' | 'decimals' | 'iconUrl'>
}): RheaSwapToken | null {
  const address = input.contractAddress.toLowerCase()
  const chain = RHEA_SWAP_CHAIN_CATALOG.find(
    candidate =>
      candidate.walletFamily === 'evm' && `eip155:${candidate.apiChainId}` === input.chainId
  )
  if (
    !chain ||
    !isEvmTokenContractAddress(address) ||
    input.assetId.toLowerCase() !== `${input.chainId}/erc20:${address}`.toLowerCase() ||
    !Number.isInteger(input.metadata.decimals) ||
    input.metadata.decimals < 0 ||
    input.metadata.decimals > 255 ||
    !input.metadata.symbol
  ) {
    return null
  }
  return Object.freeze({
    assetId: input.assetId,
    blockchain: chain.blockchain,
    contractAddress: address,
    decimals: input.metadata.decimals,
    icon: input.metadata.iconUrl ?? null,
    price: 0,
    priceUpdatedAt: new Date(0).toISOString(),
    symbol: input.metadata.symbol,
    rheaChainId: chain.apiChainId,
    tokenListChainId: chain.tokenListChainId,
    rheaAddress: address,
    isNative: false,
    sources: Object.freeze([])
  })
}

export function toWalletEvmQuoteToken(asset: PortfolioAssetView): RheaSwapToken | null {
  if (asset.asset.kind === 'token') {
    return asset.asset.namespace === 'erc20'
      ? toWalletEvmSwapToken({
          assetId: asset.asset.id,
          chainId: asset.asset.chainId,
          contractAddress: asset.asset.reference,
          metadata: asset.metadata
        })
      : null
  }
  const chain = RHEA_SWAP_CHAIN_CATALOG.find(
    candidate =>
      candidate.walletFamily === 'evm' && `eip155:${candidate.apiChainId}` === asset.asset.chainId
  )
  if (
    !chain ||
    !Number.isInteger(asset.metadata.decimals) ||
    asset.metadata.decimals < 0 ||
    asset.metadata.decimals > 255 ||
    !asset.metadata.symbol
  )
    return null
  return Object.freeze({
    assetId: asset.asset.id,
    blockchain: chain.blockchain,
    contractAddress: null,
    decimals: asset.metadata.decimals,
    icon: asset.metadata.iconUrl ?? null,
    price: 0,
    priceUpdatedAt: new Date(0).toISOString(),
    symbol: asset.metadata.symbol,
    rheaChainId: chain.apiChainId,
    tokenListChainId: chain.tokenListChainId,
    rheaAddress: '0x0000000000000000000000000000000000000000',
    isNative: true,
    sources: Object.freeze([])
  })
}

export function toManagedEvmSwapToken(asset: ManagedTokenRow): RheaSwapToken | null {
  return toWalletEvmSwapToken({
    assetId: asset.assetId,
    chainId: asset.chainId,
    contractAddress: asset.reference,
    metadata: asset.metadata
  })
}

/** NEP-141 row for the NEAR swap catalog. Native NEAR stays on the display seed. */
export function toWalletNearQuoteToken(input: {
  readonly chainId: string
  readonly reference: string
  readonly metadata: AssetDisplayMetadata
  readonly catalogProtocolAssetId?: string | null
}): RheaSwapToken | null {
  const chain = RHEA_SWAP_CHAIN_CATALOG.find(
    candidate => candidate.walletFamily === 'near' && candidate.apiChainId === 'near'
  )
  if (
    !chain ||
    input.chainId !== NEAR_MAINNET_CHAIN_ID ||
    !Number.isInteger(input.metadata.decimals) ||
    input.metadata.decimals < 0 ||
    input.metadata.decimals > 255 ||
    !input.metadata.symbol
  ) {
    return null
  }
  let contractId: string
  try {
    contractId = parseNearAccountId(decodeNearContractId(input.reference))
  } catch {
    return null
  }
  const protocolAssetId = nearOperationProtocolAssetId({
    contractId,
    catalogProtocolAssetId: input.catalogProtocolAssetId
  })
  if (!protocolAssetId) return null
  const bridge = isNearBridgeFungibleContract(contractId)
  return Object.freeze({
    assetId: protocolAssetId,
    blockchain: chain.blockchain,
    contractAddress: contractId,
    decimals: input.metadata.decimals,
    icon: input.metadata.iconUrl ?? null,
    price: 0,
    priceUpdatedAt: new Date(0).toISOString(),
    symbol: input.metadata.symbol,
    rheaChainId: chain.apiChainId,
    tokenListChainId: chain.tokenListChainId,
    rheaAddress: bridge ? protocolAssetId : contractId,
    isNative: false,
    sources: Object.freeze([])
  })
}

export function preferWalletEvmQuoteToken(
  asset: PortfolioAssetView,
  catalogToken: RheaSwapToken | null | undefined
): RheaSwapToken | null {
  const walletToken = toWalletEvmQuoteToken(asset)
  if (!walletToken) return null
  return catalogToken &&
    catalogToken.rheaChainId === walletToken.rheaChainId &&
    catalogToken.decimals === walletToken.decimals &&
    catalogToken.isNative === walletToken.isNative &&
    (walletToken.isNative ||
      (catalogToken.rheaAddress.toLowerCase() === walletToken.rheaAddress.toLowerCase() &&
        catalogToken.contractAddress?.toLowerCase() === walletToken.contractAddress))
    ? catalogToken
    : walletToken
}

export async function inspectTokenAddress(input: {
  readonly chainId: string
  readonly contractAddress: string
}): Promise<InspectedTokenAddress> {
  requireNetwork(input.chainId)
  const address = input.contractAddress.trim()
  if (!isEvmTokenContractAddress(address)) throw new Error('Invalid ERC-20 contract address')
  const candidate = await userEvmAssetsClient.inspect({
    chainId: input.chainId,
    contractAddress: address
  })
  if (candidate.chainId !== input.chainId || candidate.contractAddress !== address.toLowerCase()) {
    throw new Error('Token inspection returned a different network or address')
  }
  return Object.freeze({ candidate, token: toDiscoveredSwapToken(candidate) })
}

export function findVerifiedRheaSwapToken(
  candidate: UserEvmAssetCandidate,
  catalog: readonly RheaSwapToken[]
): RheaSwapToken | null {
  const chain = RHEA_SWAP_CHAIN_CATALOG.find(
    item => item.walletFamily === 'evm' && `eip155:${item.apiChainId}` === candidate.chainId
  )
  if (!chain) return null
  return (
    catalog.find(
      token =>
        !token.isNative &&
        token.rheaChainId === chain.apiChainId &&
        token.assetId === candidate.assetId &&
        token.rheaAddress.toLowerCase() === candidate.contractAddress
    ) ?? null
  )
}
