import type { AssetDisplayMetadata } from '@/core/chains/domain'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import {
  decodeNearContractId,
  isNearBridgeFungibleContract,
  NEAR_MAINNET_CHAIN_ID,
  nearOperationProtocolAssetId
} from '@/core/chains/near/near-portfolio-assets'
import { RHEA_SWAP_CHAIN_CATALOG, type RheaSwapToken } from '@/core/services/rhea-swap'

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
