import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { UserEvmAssetCandidate, UserEvmAssetRecord } from '@/core/chains/user-assets'
import { isEvmTokenContractAddress } from '@/core/tokens/evm-swap-token'
import type { SwapToken } from '@/core/services/intents-api'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/core/services/rhea-swap'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { readPancakeSwapTokens } from '@/services/tokens/pancakeswap'
import { userEvmAssetsClient } from '@/services/tokens/user-evm-assets-client'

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
