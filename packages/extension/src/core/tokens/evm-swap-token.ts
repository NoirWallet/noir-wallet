import type { UserEvmAssetCandidate } from '@/core/chains/user-assets'
import type { AssetDisplayMetadata } from '@/core/chains/domain'
import type { PortfolioAssetView } from '@/core/portfolio'
import { RHEA_SWAP_CHAIN_CATALOG, type RheaSwapToken } from '@/core/swap/rhea-swap-request'

export function isEvmTokenContractAddress(value: string): boolean {
  const address = value.trim()
  return /^0x[0-9a-fA-F]{40}$/.test(address) && !/^0x0{40}$/i.test(address)
}

export function toWalletEvmSwapToken(input: {
  readonly assetId: string
  readonly chainId: string
  readonly contractAddress: string
  readonly metadata: Pick<AssetDisplayMetadata, 'symbol' | 'decimals' | 'iconUrl'> & {
    readonly name?: string
  }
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
    ...(input.metadata.name ? { name: input.metadata.name } : {}),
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
    name: asset.metadata.name,
    rheaChainId: chain.apiChainId,
    tokenListChainId: chain.tokenListChainId,
    rheaAddress: '0x0000000000000000000000000000000000000000',
    isNative: true,
    sources: Object.freeze([])
  })
}

export function toManagedEvmSwapToken(asset: {
  assetId: string
  chainId: string
  reference: string
  metadata: AssetDisplayMetadata
}): RheaSwapToken | null {
  return toWalletEvmSwapToken({
    assetId: asset.assetId,
    chainId: asset.chainId,
    contractAddress: asset.reference,
    metadata: asset.metadata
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
