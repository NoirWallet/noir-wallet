import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/services/swap/providers/rhea'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { FundingSource } from '@/types'
import {
  deferredChainChoices,
  isSelectableChainFamily,
  isSelectableSwapBlockchain
} from '@/popup/services/chain-selection-availability'
import {
  filterTokenPickerRows,
  type TokenSearchFields
} from '@/popup/pages/swap/model/token-selection'
import { parseTokenBalanceDecimal } from '@/popup/services/token-balance-format'

export interface TokenPickerAsset {
  readonly key: string
  readonly symbol: string
  readonly name?: string
  readonly chainId: string
  readonly chainIds?: readonly string[]
  readonly chainLabel?: string
  readonly chainName?: string
  readonly iconChain?: string
  readonly badgeBlockchain?: string
  readonly nativeIconChain?: string
  readonly assetId?: string
  readonly contractAddress?: string | null
  readonly iconUrl?: string
  readonly searchTerms?: readonly string[]
  readonly balance?: string
  readonly displayBalance?: string
  readonly availableRaw?: string
  readonly decimals?: number
  readonly priceUsd?: string | number | null
  readonly isNative?: boolean
  readonly displayId?: string | null
  readonly zcashFundingSource?: FundingSource
  readonly sourceLabel?: string
  readonly disabledReason?: string
  readonly subtitle?: string
  readonly title?: string
  readonly ariaLabel?: string
  readonly selected?: boolean
  readonly onSelect?: () => void
}

export interface TokenPickerListAdapter<Row> {
  readonly chainId: (row: Row) => string
  readonly matchesNetwork?: (row: Row, network: string) => boolean
  readonly searchFields: (row: Row) => TokenSearchFields
  readonly displayId?: (row: Row) => string | null
  readonly rowKey?: (row: Row) => string
}

export interface TokenPickerListBalance {
  readonly amount?: string | null
  readonly priceUsd?: string | number | null
}

export function tokenPickerAssetBalance(asset: TokenPickerAsset): string | undefined {
  if (asset.balance !== undefined) return asset.balance
  if (asset.displayBalance !== undefined) return asset.displayBalance
  if (asset.availableRaw !== undefined && asset.decimals !== undefined) {
    return formatBaseUnitDecimalAmount(asset.availableRaw, asset.decimals)
  }
  return undefined
}

export function tokenPickerAssetChainId(asset: TokenPickerAsset): string {
  return asset.chainId
}

export function tokenPickerAssetMatchesNetwork(asset: TokenPickerAsset, network: string): boolean {
  return (
    asset.chainIds?.includes(network) === true ||
    asset.chainId === network ||
    asset.badgeBlockchain === network ||
    asset.iconChain === network
  )
}

export function tokenPickerAssetSearchFields(asset: TokenPickerAsset): TokenSearchFields {
  return {
    symbol: asset.symbol,
    name: asset.name,
    assetId: asset.assetId,
    contractAddress: asset.contractAddress,
    searchTerms: [
      asset.chainLabel ?? asset.chainName ?? asset.chainId,
      ...(asset.searchTerms ?? []),
      asset.sourceLabel ?? asset.zcashFundingSource ?? asset.subtitle ?? ''
    ].filter(term => term.length > 0)
  }
}

export const tokenPickerAssetAdapter: TokenPickerListAdapter<TokenPickerAsset> = {
  chainId: tokenPickerAssetChainId,
  matchesNetwork: tokenPickerAssetMatchesNetwork,
  searchFields: tokenPickerAssetSearchFields,
  displayId: asset => asset.displayId ?? null,
  rowKey: asset => asset.key
}

const NAMED_CHAIN_FAMILIES = {
  zec: 'zcash',
  zcash: 'zcash',
  btc: 'bitcoin',
  bitcoin: 'bitcoin',
  sol: 'solana',
  solana: 'solana',
  near: 'near'
} as const

function namedChainFamily(chainId: string): 'zcash' | 'bitcoin' | 'solana' | 'near' | 'evm' | null {
  const normalized = chainId.trim().toLowerCase()
  if (normalized.startsWith('eip155:')) return 'evm'
  if (normalized in NAMED_CHAIN_FAMILIES) {
    return NAMED_CHAIN_FAMILIES[normalized as keyof typeof NAMED_CHAIN_FAMILIES]
  }
  if (
    RHEA_SWAP_CHAIN_CATALOG.some(
      chain => chain.blockchain === normalized && chain.walletFamily === 'evm'
    )
  ) {
    return 'evm'
  }
  return null
}

export function isTokenPickerChainEnabled(
  chainId: string,
  enabledFlags: readonly ChainFeatureFlagValue[]
): boolean {
  const family = namedChainFamily(chainId)
  if (!family) return true
  if (family === 'evm' && chainId.trim().toLowerCase().startsWith('eip155:')) {
    return isSelectableChainFamily('evm', enabledFlags)
  }
  if (family === 'evm') return isSelectableSwapBlockchain(chainId, enabledFlags)
  return isSelectableChainFamily(family, enabledFlags)
}

export function composeTokenPickerNetworks<Network extends { readonly id: string }>(
  supported: readonly Network[],
  unavailable: readonly Network[] | undefined,
  comingSoon: readonly Network[]
): Network[] {
  const seen = new Set(supported.map(network => network.id))
  const extras = [...(unavailable ?? []), ...comingSoon].filter(network => {
    if (seen.has(network.id)) return false
    seen.add(network.id)
    return true
  })
  return [...supported, ...extras]
}

export function discoveryChainIdForNetwork(network: string): string | null {
  if (network.startsWith('eip155:')) return network
  const chain = RHEA_SWAP_CHAIN_CATALOG.find(
    item => item.walletFamily === 'evm' && item.blockchain === network
  )
  return chain ? `eip155:${chain.apiChainId}` : null
}

function balanceTier(balance: TokenPickerListBalance | undefined): {
  readonly tier: number
  readonly amount: ReturnType<typeof parseTokenBalanceDecimal>
  readonly fiat: ReturnType<typeof parseTokenBalanceDecimal>
} {
  const amount = parseTokenBalanceDecimal(balance?.amount)
  const price = amount?.gt(0) ? parseTokenBalanceDecimal(balance?.priceUsd) : null
  const fiat = price?.gt(0) ? (amount?.times(price) ?? null) : null
  const tier = fiat?.gt(0) ? 0 : amount?.gt(0) ? 1 : balance?.amount != null ? 2 : 3
  return { tier, amount, fiat }
}

export function sortTokenPickerRowsByBalance<Row>(
  rows: readonly Row[],
  balanceForRow: (row: Row) => TokenPickerListBalance | undefined,
  rowKey: (row: Row) => string,
  previousOrder?: ReadonlyMap<string, number>
): readonly Row[] {
  const ranked = rows.map((row, index) => ({ row, index, ...balanceTier(balanceForRow(row)) }))
  if (ranked.every(item => item.tier === 3)) return rows
  return ranked
    .sort((left, right) => {
      if (left.tier !== right.tier) return left.tier - right.tier
      if (previousOrder) {
        const leftIndex = previousOrder.get(rowKey(left.row))
        const rightIndex = previousOrder.get(rowKey(right.row))
        if (leftIndex !== undefined || rightIndex !== undefined) {
          if (leftIndex === undefined) return 1
          if (rightIndex === undefined) return -1
          return leftIndex - rightIndex
        }
      }
      if (left.fiat && right.fiat && !left.fiat.eq(right.fiat))
        return left.fiat.gt(right.fiat) ? -1 : 1
      if (left.amount && right.amount && !left.amount.eq(right.amount)) {
        return left.amount.gt(right.amount) ? -1 : 1
      }
      return left.index - right.index
    })
    .map(item => item.row)
}

export function deduplicateTokenPickerRows<Row>(
  rows: readonly Row[],
  displayId: (row: Row) => string | null,
  rowKey: (row: Row) => string,
  selectedKey?: string
): readonly Row[] {
  const result: Row[] = []
  const shown = new Map<string, number>()
  for (const row of rows) {
    const id = displayId(row)
    const prior = id ? shown.get(id) : undefined
    if (prior === undefined) {
      if (id) shown.set(id, result.length)
      result.push(row)
    } else if (selectedKey !== undefined && rowKey(row) === selectedKey) {
      result[prior] = row
    }
  }
  return result
}

export function resolveTokenPickerSelectedKey<Row>(
  visible: readonly Row[],
  source: readonly Row[],
  selectedKey: string | undefined,
  displayId: ((row: Row) => string | null) | undefined,
  rowKey: (row: Row) => string
): string | undefined {
  if (!selectedKey) return undefined
  if (visible.some(row => rowKey(row) === selectedKey)) return selectedKey
  if (!displayId) return selectedKey
  const selected = source.find(row => rowKey(row) === selectedKey)
  const id = selected ? displayId(selected) : null
  if (!id) return selectedKey
  const shown = visible.find(row => displayId(row) === id)
  return shown ? rowKey(shown) : selectedKey
}

export function listTokenPickerRows<Row>(input: {
  readonly rows: readonly Row[]
  readonly defaultRows?: readonly Row[]
  readonly extraRows?: readonly Row[]
  readonly network: string
  readonly search: string
  readonly adapter?: TokenPickerListAdapter<Row>
  readonly balanceForRow?: (row: Row) => TokenPickerListBalance | undefined
  readonly previousOrder?: ReadonlyMap<string, number>
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
  readonly selectedKey?: string
  readonly skipBalanceSort?: boolean
}): { readonly rows: readonly Row[]; readonly selectedKey: string | undefined } {
  const allow = (row: Row) =>
    !input.adapter || isTokenPickerChainEnabled(input.adapter.chainId(row), input.enabledFlags)
  const available = input.rows.filter(allow)
  const extras = (input.extraRows ?? []).filter(allow)
  const searching = Boolean(input.search.trim())
  const candidates =
    !searching && input.network === 'all' && input.defaultRows
      ? input.defaultRows.filter(allow)
      : available
  const pooled = [...extras, ...candidates]
  const matched = input.adapter
    ? filterTokenPickerRows(pooled, input.network, input.search, input.adapter)
    : pooled
  const ordered =
    searching || input.skipBalanceSort || !input.balanceForRow
      ? matched
      : sortTokenPickerRowsByBalance(
          matched,
          input.balanceForRow,
          input.adapter?.rowKey ?? (() => ''),
          input.previousOrder
        )
  const rowKey = input.adapter?.rowKey ?? (() => '')
  const displayId = input.adapter?.displayId
  const deduped = displayId
    ? deduplicateTokenPickerRows(ordered, displayId, rowKey, input.selectedKey)
    : ordered
  return {
    rows: deduped,
    selectedKey: resolveTokenPickerSelectedKey(
      deduped,
      [...available, ...extras],
      input.selectedKey,
      displayId,
      rowKey
    )
  }
}

export function comingSoonTokenPickerNetworks(
  enabledFlags: readonly ChainFeatureFlagValue[]
): readonly { id: string; label: string; iconChain: string; disabledReason: string }[] {
  return deferredChainChoices(enabledFlags).map(option => ({
    id: `coming-soon:${option.family}`,
    label: option.label,
    iconChain: option.iconAlias,
    disabledReason: 'Coming soon'
  }))
}
