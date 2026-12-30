import { MARKET_ASSETS } from '@/config/asset-market-assets'
import { getEvmNetworkConfigs, getSolanaNetworkConfig } from '@/config/networks'
import { getAssetMarketMappings } from '@/core/prices/asset-market-mappings'
import type { MarketAssetId } from '@/core/prices/market-asset'
import { decodeNearContractId } from './near/near-portfolio-assets'
import { SOLANA_USDC_MINT } from './solana/identifiers'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions
} from './registry'

export type CrossChainSendAssetGroup = MarketAssetId | `protocol:${string}`

const mainnetAssets = createAssetRegistry(
  createInitialProductChainRegistry('mainnet'),
  getBundledInitialProductAssetDefinitions('mainnet')
)
const marketByAssetId = new Map(
  getAssetMarketMappings('mainnet', mainnetAssets).map(mapping => [
    mapping.assetId,
    mapping.marketAssetId
  ])
)
const USDT_SEND_GROUP = 'protocol:usdt' as const
// BNB bridged NEAR. Identity is this contract, the same pair Shield Receive groups with wrap.near.
const BNB_NEAR_CONTRACT = '0x1fa4a73a3f0133f0025378af00236f3abdee5d63'
const BNB_NEAR_ASSET_ID = `eip155:56/erc20:${BNB_NEAR_CONTRACT}`
// Circle native USDC on NEAR. Matching uses the contract, not the symbol.
const NEAR_USDC_CONTRACT = '17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1'
const NEAR_USDC_ASSET_ID = `near:mainnet/nep141:${NEAR_USDC_CONTRACT}`
const bnbUsdcContract = getEvmNetworkConfigs('mainnet')
  .find(network => network.chainId === 'eip155:56')
  ?.bundledErc20Assets?.find(asset => asset.symbol === 'USDC')
  ?.contract.toLowerCase()
// Official USDT send contracts. EVM rows keep the USDT0 deployments
// (https://docs.usdt0.to/technical-documentation/deployments) and add Base and BNB USDT.
// NEAR is Tether's NEP-141 contract. Matching uses the contract, not the symbol.
const usdtSendContractsByChainId: Readonly<
  Record<string, Readonly<{ namespace: 'erc20' | 'nep141'; reference: string }>>
> = Object.freeze({
  'eip155:1': { namespace: 'erc20', reference: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
  'eip155:10': { namespace: 'erc20', reference: '0x01bff41798a0bcf287b996046ca68b395dbc1071' },
  'eip155:56': { namespace: 'erc20', reference: '0x55d398326f99059ff775485246999027b3197955' },
  'eip155:137': { namespace: 'erc20', reference: '0xc2132d05d31c914a87c6611c10748aeb04b58e8f' },
  'eip155:143': { namespace: 'erc20', reference: '0xe7cd86e13ac4309349f30b3435a9d337750fc82d' },
  'eip155:196': { namespace: 'erc20', reference: '0x779ded0c9e1022225f8e0630b35a9b54be713736' },
  'eip155:8453': { namespace: 'erc20', reference: '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2' },
  'eip155:9745': { namespace: 'erc20', reference: '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb' },
  'eip155:42161': { namespace: 'erc20', reference: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9' },
  'eip155:80094': { namespace: 'erc20', reference: '0x779ded0c9e1022225f8e0630b35a9b54be713736' },
  'near:mainnet': { namespace: 'nep141', reference: 'usdt.tether-token.near' }
})
const RHEA_SEND_GROUP = 'protocol:rhea' as const
// Official RHEA deployments. Matching uses the contract or mint, not the symbol.
// https://guide.rhea.finance/developers/contracts
const rheaSendContractsByChainId: Readonly<
  Record<string, Readonly<{ namespace: 'erc20' | 'nep141' | 'token'; reference: string }>>
> = Object.freeze({
  'eip155:56': { namespace: 'erc20', reference: '0x4c067de26475e1cefee8b8d1f6e2266b33a2372e' },
  'near:mainnet': { namespace: 'nep141', reference: 'token.rhealab.near' },
  [getSolanaNetworkConfig('mainnet').chainId]: {
    namespace: 'token',
    reference: '8SMMso8Muv8d6i4WmMDthKt6TN1ysN6937sx3DKLXZqB'
  }
})

function usdtSendAssetId(chainId: string): string | null {
  const contract = usdtSendContractsByChainId[chainId]
  return contract ? `${chainId}/${contract.namespace}:${contract.reference}` : null
}

function isUsdtSendAsset(asset: {
  readonly chainId: string
  readonly namespace: string
  readonly reference: string
}): boolean {
  const contract = usdtSendContractsByChainId[asset.chainId]
  if (!contract || contract.namespace !== asset.namespace) return false
  const reference = asset.namespace === 'erc20' ? asset.reference.toLowerCase() : asset.reference
  return contract.reference === reference
}

function rheaSendAssetId(chainId: string): string | null {
  const contract = rheaSendContractsByChainId[chainId]
  return contract ? `${chainId}/${contract.namespace}:${contract.reference}` : null
}

function isRheaSendAsset(asset: {
  readonly chainId: string
  readonly namespace: string
  readonly reference: string
}): boolean {
  const contract = rheaSendContractsByChainId[asset.chainId]
  if (!contract || contract.namespace !== asset.namespace) return false
  const reference = asset.namespace === 'erc20' ? asset.reference.toLowerCase() : asset.reference
  return contract.reference === reference
}

function isBnbNearSendAsset(asset: {
  readonly chainId: string
  readonly namespace: string
  readonly reference: string
}): boolean {
  return (
    asset.chainId === 'eip155:56' &&
    asset.namespace === 'erc20' &&
    asset.reference.toLowerCase() === BNB_NEAR_CONTRACT
  )
}

// Wallet wNEAR quotes as wrap.near, the same asset as native NEAR. The NEAR-chain
// canonical destination stays the native asset, not this wallet id.
function isNearWrappedSendAsset(asset: {
  readonly chainId: string
  readonly namespace: string
  readonly reference: string
}): boolean {
  return (
    asset.chainId === 'near:mainnet' &&
    asset.namespace === 'nep141' &&
    decodeNearContractId(asset.reference) === 'wrap.near'
  )
}

export function getCrossChainSendAssetGroup(asset: {
  readonly chainId: string
  readonly namespace: string
  readonly reference: string
}): CrossChainSendAssetGroup | null {
  if (
    asset.chainId.startsWith('solana:') &&
    asset.namespace === 'token' &&
    asset.reference === SOLANA_USDC_MINT
  ) {
    return MARKET_ASSETS.usdc
  }
  if (
    asset.chainId === 'near:mainnet' &&
    asset.namespace === 'nep141' &&
    asset.reference === NEAR_USDC_CONTRACT
  ) {
    return MARKET_ASSETS.usdc
  }
  if (isBnbNearSendAsset(asset) || isNearWrappedSendAsset(asset)) return MARKET_ASSETS.near
  const reference = asset.namespace === 'erc20' ? asset.reference.toLowerCase() : asset.reference
  const assetId = `${asset.chainId}/${asset.namespace}:${reference}`
  return (
    marketByAssetId.get(assetId) ??
    (isUsdtSendAsset(asset) ? USDT_SEND_GROUP : isRheaSendAsset(asset) ? RHEA_SEND_GROUP : null)
  )
}

export function getCrossChainSendDestinationAssetId(
  chainId: string,
  group: CrossChainSendAssetGroup
): string | null {
  if (group === USDT_SEND_GROUP) return usdtSendAssetId(chainId)
  if (group === RHEA_SEND_GROUP) return rheaSendAssetId(chainId)
  if (group.startsWith('protocol:')) return null
  if (group === MARKET_ASSETS.usdc && chainId.startsWith('solana:'))
    return `${chainId}/token:${SOLANA_USDC_MINT}`
  if (group === MARKET_ASSETS.usdc && chainId === 'near:mainnet') return NEAR_USDC_ASSET_ID
  if (group === MARKET_ASSETS.near && chainId === 'eip155:56') return BNB_NEAR_ASSET_ID
  return (
    [...marketByAssetId].find(
      ([assetId, marketId]) => assetId.startsWith(`${chainId}/`) && marketId === group
    )?.[0] ?? null
  )
}

export function getPrivateCrossChainTransferAssetGroup(
  asset: Parameters<typeof getCrossChainSendAssetGroup>[0]
): CrossChainSendAssetGroup | null {
  if (
    asset.chainId === 'eip155:56' &&
    asset.namespace === 'erc20' &&
    asset.reference.toLowerCase() === bnbUsdcContract
  ) {
    return MARKET_ASSETS.usdc
  }
  return getCrossChainSendAssetGroup(asset)
}

export function getEvmRouteAssetIdentity(chainId: string, address: string, isNative: boolean) {
  const network = getEvmNetworkConfigs('mainnet').find(candidate => candidate.chainId === chainId)
  if (!network) return null
  return {
    chainId,
    namespace: isNative ? 'slip44' : 'erc20',
    reference: isNative ? network.nativeCurrency.slip44Reference : address.toLowerCase()
  }
}
