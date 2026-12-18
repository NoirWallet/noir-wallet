import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import type { IntentsManagedAsset } from '@/core/services/intents-managed-assets'
import type { SwapToken } from '@/core/services/intents-api'
import { getConfidentialAvailableForAsset } from '@/core/services/confidential-funding'
import Big from '@/lib/big'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { Network } from '@/types'
import { getTransferDomainBalanceRaw, type TransferDomain } from './private-balance-transfer'
import { resolveShieldManagedAsset } from './shield-transfer'
import {
  getCrossChainSendDestinationAssetId,
  getPrivateCrossChainTransferAssetGroup
} from '@/core/chains/cross-chain-asset-group'
import {
  nearDirectQuoteAsset,
  nearQuoteCatalogProtocolAssetId
} from '@/core/chains/near/near-incognito-move'
import { decodeNearContractId } from '@/core/chains/near/near-portfolio-assets'
import { parseAssetId } from '@/core/chains/registry'
import { toWalletEvmQuoteToken } from './token-address-discovery'

type BalanceTransferAsset = Readonly<{ asset: PortfolioAssetView; chain: PortfolioChainView }>
type ShieldBalance = Readonly<{ tokenId: string; available: string }>

type BalanceTransferAssetPickerRow = BalanceTransferAsset &
  Readonly<{ sourceRaw: string; valueUsd: string | null }>

function isPrivateTransferQuoteAsset(
  item: BalanceTransferAsset,
  catalogProtocolAssetIds: readonly string[] = []
): boolean {
  const reference = item.asset.asset.kind === 'token' ? item.asset.asset.reference : ''
  const contractId = reference ? decodeNearContractId(reference) : ''
  return Boolean(
    toWalletEvmQuoteToken(item.asset) ||
    nearDirectQuoteAsset({
      ...item.asset.asset,
      catalogProtocolAssetId: contractId
        ? nearQuoteCatalogProtocolAssetId(contractId, catalogProtocolAssetIds)
        : null
    })
  )
}

function isPrivateTransferChain(chain: PortfolioChainView): boolean {
  return (
    (chain.chain.family === 'evm' || chain.chain.family === 'near') &&
    chain.chain.capabilities.transaction.status === 'available'
  )
}

function syntheticPrivateDestination(
  assetId: string,
  chain: PortfolioChainView,
  source: BalanceTransferAsset,
  catalogProtocolAssetIds: readonly string[]
): BalanceTransferAsset | null {
  let parsed: ReturnType<typeof parseAssetId>
  try {
    parsed = parseAssetId(assetId)
  } catch {
    return null
  }
  if (parsed.chainId !== chain.chain.id) return null
  const asset: PortfolioAssetView = {
    asset: {
      id: parsed.id,
      chainId: parsed.chainId,
      namespace: parsed.namespace,
      reference: parsed.reference,
      kind: parsed.namespace === 'slip44' ? 'native' : 'token'
    },
    metadata: {
      name: source.asset.metadata.symbol,
      symbol: source.asset.metadata.symbol,
      decimals: parsed.namespace === 'slip44' && parsed.reference === '397' ? 24 : 18
    },
    source: 'protocol',
    balance: {
      totalRaw: '0',
      spendableRaw: '0',
      availableRaw: '0',
      pendingRaw: '0'
    },
    chainAccountIds: [],
    freshness: 'fresh',
    updatedAt: 0
  }
  const row = { asset, chain }
  return isPrivateTransferQuoteAsset(row, catalogProtocolAssetIds) ? row : null
}

export function listPrivateTransferDestinationAssets(input: {
  readonly source: BalanceTransferAsset
  readonly assets: readonly BalanceTransferAsset[]
  readonly catalogAssets?: readonly BalanceTransferAsset[]
  readonly eligibleChainIds: readonly string[]
  readonly chains?: readonly PortfolioChainView[]
  readonly catalogProtocolAssetIds?: readonly string[]
}): readonly BalanceTransferAsset[] {
  const catalogProtocolAssetIds = input.catalogProtocolAssetIds ?? []
  const sourceChainId = input.source.chain.chain.id
  if (
    input.source.asset.asset.chainId !== sourceChainId ||
    !isPrivateTransferChain(input.source.chain) ||
    !isPrivateTransferQuoteAsset(input.source, catalogProtocolAssetIds)
  ) {
    return []
  }
  const sourceGroup = getPrivateCrossChainTransferAssetGroup(input.source.asset.asset)
  const provided = [input.source, ...input.assets, ...(input.catalogAssets ?? [])]
  const rows = new Map<string, BalanceTransferAsset>()
  const chainById = new Map<string, PortfolioChainView>()
  for (const item of provided) {
    if (!rows.has(item.asset.asset.id)) rows.set(item.asset.asset.id, item)
    if (!chainById.has(item.chain.chain.id)) chainById.set(item.chain.chain.id, item.chain)
  }
  for (const chain of input.chains ?? []) {
    if (!chainById.has(chain.chain.id)) chainById.set(chain.chain.id, chain)
  }
  const result: BalanceTransferAsset[] = [input.source]
  const eligible = new Set(input.eligibleChainIds)
  const usable = (item: BalanceTransferAsset, chainId: string) =>
    item.chain.chain.id === chainId &&
    item.asset.asset.chainId === chainId &&
    isPrivateTransferChain(item.chain) &&
    isPrivateTransferQuoteAsset(item, catalogProtocolAssetIds)
  for (const chainId of input.eligibleChainIds) {
    if (chainId === sourceChainId || !eligible.has(chainId) || !sourceGroup) continue
    const destinationId = getCrossChainSendDestinationAssetId(chainId, sourceGroup)
    if (destinationId) {
      const existing = rows.get(destinationId)
      if (existing) {
        if (usable(existing, chainId)) result.push(existing)
        continue
      }
      const chain = chainById.get(chainId)
      if (!chain || !isPrivateTransferChain(chain)) continue
      const synthetic = syntheticPrivateDestination(
        destinationId,
        chain,
        input.source,
        catalogProtocolAssetIds
      )
      if (synthetic) result.push(synthetic)
      continue
    }
    // A private-transfer group can name a holding that the send table has no
    // canonical id for, such as BNB's peg USDC. Keep that existing row.
    const grouped = [...rows.values()].find(
      item =>
        item.asset.asset.id !== input.source.asset.asset.id &&
        getPrivateCrossChainTransferAssetGroup(item.asset.asset) === sourceGroup &&
        usable(item, chainId)
    )
    if (grouped) result.push(grouped)
  }
  return result
}

export function listBalanceTransferAssetPickerRows(input: {
  readonly assets: readonly BalanceTransferAsset[]
  readonly includeEmpty?: boolean
  readonly from: TransferDomain
  readonly network: Network
  readonly prices: AssetPriceReadModel | null
  readonly portfolio: PortfolioReadModel | null
  readonly shieldBalances: readonly ShieldBalance[] | null
  readonly managedAssets: readonly IntentsManagedAsset[]
  readonly catalogTokens: readonly SwapToken[]
}): readonly BalanceTransferAssetPickerRow[] {
  const rows = input.assets.flatMap(item => {
    const managed =
      input.from === 'shield'
        ? resolveShieldManagedAsset(
            item.asset,
            input.managedAssets,
            input.catalogTokens,
            input.network
          )
        : null
    const sourceRaw =
      input.from === 'shield'
        ? managed && input.shieldBalances
          ? (getConfidentialAvailableForAsset(input.shieldBalances, managed.protocolAssetId) ?? '0')
          : null
        : getTransferDomainBalanceRaw(item.asset, input.from)
    if (sourceRaw === null || (!input.includeEmpty && BigInt(sourceRaw) === 0n)) return []

    const priceUsd = findAssetPrice(input.prices, item.asset.asset.id)?.priceUsd
    const valueUsd = priceUsd
      ? new Big(formatBaseUnitDecimalAmount(sourceRaw, item.asset.metadata.decimals))
          .times(priceUsd)
          .toFixed()
      : null
    return [{ ...item, sourceRaw, valueUsd }]
  })
  return rows.sort((left, right) => {
    if (left.valueUsd === null) return right.valueUsd === null ? 0 : 1
    if (right.valueUsd === null) return -1
    return new Big(right.valueUsd).cmp(left.valueUsd)
  })
}
