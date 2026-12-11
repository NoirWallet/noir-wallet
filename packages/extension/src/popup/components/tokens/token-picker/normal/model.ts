import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import type { ChainDefinition } from '@/core/chains/registry/chain-registry'
import { getZcashChainId } from '@/core/chains/registry'
import type { PortfolioReadModel } from '@/core/portfolio'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import type { RheaSwapToken } from '@/services/swap/providers/rhea'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { getFundingSourceOptions } from '@/core/wallet/funding-source'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { formatChainName, formatSortAddress } from '@/lib/format'
import { isSelectableChainFamily } from '@/popup/services/chain-selection-availability'
import {
  buildSendAssetSelectionModel,
  hasSendPickerBalance,
  type SendAsset
} from '@/popup/services/send-asset-order'
import {
  getEnabledSwapChains,
  getUnavailableSwapNetworks
} from '@/popup/pages/swap/model/catalog-loading'
import {
  getNativeEvmSwapDisplayId,
  type TokenSearchFields
} from '@/popup/pages/swap/model/token-selection'
import type { FundingSource, KeySource, Network, ZcashBalance } from '@/types'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import type { TokenSelectorNetwork } from '../index'
import type { TokenPickerAsset } from '../token-picker-list'

export type NormalTokenPickerPurpose = 'send' | 'swap-source' | 'swap-destination'

export interface NormalTokenPickerSelection {
  readonly key: string
  readonly assetId: string
  readonly fundingSource?: 'transparent'
}

export interface NormalSendSnapshot {
  readonly network: Network
  readonly portfolio: PortfolioReadModel | null
  readonly prices: AssetPriceReadModel | null
  readonly zcashBalance: ZcashBalance | null
  readonly zcashEnabled: boolean
  readonly zcashAddresses: Readonly<Partial<Record<FundingSource, string>>>
  readonly keySource: KeySource | undefined
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
}

export interface NormalSwapTokenInput {
  readonly balance?: string
  readonly priceUsd?: string
  readonly formatListSymbol?: (token: NearIntentsToken) => string
  readonly tokenSearchFields?: (token: NearIntentsToken) => TokenSearchFields
  readonly zcashFundingSource?: FundingSource
}

export function normalSwapTokenKey(token: {
  readonly rheaChainId: string
  readonly rheaAddress: string
  readonly assetId: string
  readonly decimals: number
  readonly isNative: boolean
}): string {
  const address = /^[1-9]\d*$/.test(token.rheaChainId)
    ? token.rheaAddress
    : token.rheaAddress.toLowerCase()
  return `${token.rheaChainId}:${address}:${token.assetId}:${token.decimals}:${token.isNative}`
}

export function listNormalSendPicker(snapshot: NormalSendSnapshot): Readonly<{
  rows: readonly TokenPickerAsset[]
  networks: readonly TokenSelectorNetwork[]
  selections: ReadonlyMap<string, NormalTokenPickerSelection>
}> {
  const transparent = snapshot.zcashEnabled
    ? getFundingSourceOptions(
        snapshot.zcashBalance,
        snapshot.zcashAddresses,
        snapshot.keySource
      ).find(source => source.type === 'transparent')
    : undefined
  const model = buildSendAssetSelectionModel({
    assets: sendAssets(snapshot.portfolio, snapshot.enabledFlags),
    zcashSources:
      transparent && !transparent.disabledReason && hasSendPickerBalance(transparent.available)
        ? [transparent]
        : [],
    zcashEnabled: snapshot.zcashEnabled && isSelectableChainFamily('zcash', snapshot.enabledFlags),
    zcashNetwork: snapshot.network,
    zecPrice: zecPrice(snapshot.prices, snapshot.network),
    prices: snapshot.prices,
    selectedNetwork: 'all',
    searchQuery: '',
    enabledFlags: snapshot.enabledFlags
  })
  const selections = new Map<string, NormalTokenPickerSelection>()
  const rows = model.orderedRows.map(row => {
    const asset = sendRowAsset(row, snapshot.network)
    selections.set(
      asset.key,
      asset.zcashFundingSource === 'transparent'
        ? {
            key: asset.key,
            assetId: asset.assetId ?? asset.key,
            fundingSource: 'transparent'
          }
        : { key: asset.key, assetId: asset.assetId ?? asset.key }
    )
    return asset
  })
  return {
    rows,
    networks: model.networkOptions.map(option => ({
      id: option.id,
      label: option.label,
      iconChain: option.iconAlias,
      disabledReason: option.disabled ? 'Coming soon' : undefined
    })),
    selections
  }
}

export function listNormalSwapNetworks(chains: readonly ChainDefinition[] | undefined): Readonly<{
  networks: readonly TokenSelectorNetwork[]
  unavailable: readonly TokenSelectorNetwork[]
}> {
  return {
    networks: getEnabledSwapChains(chains ?? []).map(chain => ({
      id: chain.blockchain,
      label: formatChainName(chain.blockchain),
      iconChain: chain.blockchain
    })),
    unavailable: getUnavailableSwapNetworks(chains ?? []).map(network => ({
      ...network,
      disabledReason: 'Swaps are not supported on this network'
    }))
  }
}

export function normalSwapTokenAsset(
  token: RheaSwapToken,
  input: NormalSwapTokenInput
): TokenPickerAsset & { readonly token: RheaSwapToken } {
  const fields = input.tokenSearchFields?.(token)
  const symbol = input.formatListSymbol?.(token) ?? fields?.symbol ?? token.symbol
  return {
    key: normalSwapTokenKey(token),
    token,
    symbol,
    name: fields?.name,
    chainId: token.blockchain,
    chainLabel: formatChainName(token.blockchain),
    iconChain: token.blockchain,
    assetId: fields?.assetId ?? token.assetId,
    contractAddress: fields?.contractAddress ?? token.contractAddress,
    searchTerms: [
      ...(fields?.searchTerms ?? []),
      ...(fields?.symbol && fields.symbol !== symbol ? [fields.symbol] : []),
      ...(token.symbol !== symbol ? [token.symbol] : [])
    ],
    balance: input.balance,
    priceUsd:
      input.priceUsd ?? (Number.isFinite(token.price) && token.price > 0 ? token.price : undefined),
    isNative: token.isNative,
    displayId: getNativeEvmSwapDisplayId(token),
    zcashFundingSource: token.blockchain === 'zec' ? input.zcashFundingSource : undefined
  }
}

export function transparentZecAvailable(balance: ZcashBalance | null): string {
  return getFundingBalance(balance, 'transparent').available
}

function sendAssets(
  portfolio: PortfolioReadModel | null,
  enabledFlags: readonly ChainFeatureFlagValue[]
): SendAsset[] {
  if (!portfolio) return []
  const chainById = new Map(portfolio.chains.map(chain => [chain.chain.id, chain]))
  return portfolio.assets.flatMap(asset => {
    const chain = chainById.get(asset.asset.chainId)
    return chain &&
      isSelectableChainFamily(chain.chain.family, enabledFlags) &&
      (chain.chain.family === 'evm' ||
        chain.chain.family === 'bitcoin' ||
        chain.chain.family === 'solana' ||
        chain.chain.family === 'near') &&
      chain.chain.capabilities.transaction.status === 'available'
      ? [{ asset, chain }]
      : []
  })
}

function sendRowAsset(
  row: ReturnType<typeof buildSendAssetSelectionModel>['orderedRows'][number],
  network: Network
): TokenPickerAsset {
  if (row.kind === 'zcash') {
    const chainLabel = network === 'testnet' ? 'Zcash Testnet' : 'Zcash'
    return {
      key: 'zcash:transparent',
      symbol: 'ZEC',
      name: 'Zcash',
      chainId: 'zcash',
      chainLabel,
      iconChain: 'zec',
      badgeBlockchain: 'zec',
      nativeIconChain: 'zcash',
      assetId: `${getZcashChainId(network)}/slip44:133`,
      balance: row.amount,
      priceUsd: row.priceUsd,
      zcashFundingSource: 'transparent',
      subtitle: chainLabel,
      searchTerms: ['Zcash', 'Zcash Testnet', 'Transparent ZEC']
    }
  }
  const { asset, metadata, source } = row.entry.asset
  const custom = asset.kind === 'token' && source === 'user-added'
  const networkName = row.entry.chain.chain.displayName
  const iconChain = resolveChainIconAlias(
    row.entry.chain.chain.family,
    networkName,
    row.entry.chain.chain.id
  )
  return {
    key: row.key,
    symbol: metadata.symbol,
    name: metadata.name,
    chainId: row.entry.chain.chain.id,
    chainLabel: networkName,
    iconChain,
    badgeBlockchain: iconChain,
    assetId: asset.id,
    contractAddress: asset.namespace === 'erc20' ? asset.reference : null,
    iconUrl: metadata.iconUrl,
    sourceLabel: custom ? 'Custom' : undefined,
    subtitle: custom ? `${networkName} · ${formatSortAddress(asset.reference)}` : networkName,
    searchTerms: [networkName, metadata.name],
    balance: row.amount,
    priceUsd: row.priceUsd,
    isNative: asset.kind === 'native'
  }
}

function zecPrice(prices: AssetPriceReadModel | null, network: Network): number {
  return Number(findAssetPrice(prices, `${getZcashChainId(network)}/slip44:133`)?.priceUsd ?? 0)
}
