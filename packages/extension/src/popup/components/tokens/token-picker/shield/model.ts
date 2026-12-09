import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import { ZEC_DECIMALS } from '@/config/wallet'
import { getZcashChainId } from '@/core/chains/registry'
import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import { getConfidentialAvailableForAsset } from '@/core/services/confidential-funding'
import { getShieldableTransparentBalance } from '@/core/zcash/shielding'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import type { FundingSource, KeySource, Network, ZcashBalance } from '@/types'
import { ZEC_ZCASH_ASSET } from '@/services/clients/near-intents/assets'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import type { TokenPickerAsset } from '../token-picker-list'
import { canAuthorizeNearConfidentialShield } from '@/popup/services/shield-login'
import type { AccountNetworksView } from '@/popup/services/account-networks-client'
import { listBalanceTransferAssetPickerRows } from '@/popup/services/balance-transfer-asset-picker'
import { resolveManagedIntentsCatalog } from '@/popup/services/intents-asset-manager-client'
import {
  getNearMoveChainIds,
  getPrivateTransferChainIds,
  type TransferDomain
} from '@/popup/services/private-balance-transfer'
import { getQuickShieldAssets } from '@/popup/services/quick-shield'
import { listExternalShieldReceiveAssets } from '@/popup/services/shield-deposit-route'
import {
  buildShieldDestinationPickerRows,
  shieldSwapPickerChain
} from '@/popup/services/shield-swap-form'
import {
  buildShieldSwapZecSourceOptions,
  resolveShieldNativeZecSwapAvailable,
  hasNativeZecConfidentialSwapRoute,
  SHIELD_SWAP_ZEC_NATIVE_SELECTION_ID,
  SHIELD_SWAP_ZEC_TRANSPARENT_SELECTION_ID
} from '@/popup/services/shield-swap-zec-sources'
import {
  getShieldTransferChainIds,
  getZcashTokenPickerChain,
  isShieldTransferRoute,
  listNearShieldPickerAssets,
  listShieldFundingAssets,
  shieldFundingAvailableRaw,
  shieldFundingSources,
  shieldPortfolioBalances,
  shieldTokenPickerBalance,
  type ShieldFundingAsset,
  type ShieldTokenPickerItem
} from '@/popup/services/shield-transfer'
import type { TokenPickerBalance } from '@/popup/services/token-selector-visibility'
import { getConfidentialZcashTransferRecipients } from '@/popup/services/zcash-self-transfer'
import type { ShieldProvider } from '@/popup/services/asset-domains'

export type ShieldTokenPickerPurpose =
  | 'send'
  | 'quick-shield'
  | 'swap-source'
  | 'swap-destination'
  | 'transfer'
  | 'receive'

export interface ShieldTokenPickerSelection {
  readonly key: string
  readonly assetId: string
  readonly chainIds?: readonly string[]
  readonly kind?: 'native-zec' | 'confidential'
  readonly fundingSource?: FundingSource
  readonly zcashFundingSource?: FundingSource
  readonly provider?: ShieldProvider
}

export interface ShieldPickerSnapshot {
  readonly network: Network
  readonly account: AccountNetworksView | null
  readonly portfolio: PortfolioReadModel | null
  readonly catalog: readonly NearIntentsToken[]
  readonly prices: AssetPriceReadModel | null
  readonly zcashBalance: ZcashBalance | null
  readonly keySource: KeySource | undefined
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
}

export interface ShieldTransferPickerQuery {
  readonly direction?: 'shield' | 'unshield'
  readonly intent?: 'deposit' | 'withdraw' | null
  readonly receive?: boolean
  readonly externalReceive?: boolean
  readonly shieldEntry?: boolean
  readonly from?: TransferDomain
  readonly to?: TransferDomain
  readonly receiveFundingSource?: FundingSource
}

export interface ShieldSwapPickerQuery {
  readonly excludedAssetId?: string
  readonly excludedProtocolAssetId?: string
  readonly includeConfidentialZec?: boolean
  readonly includeNativeZec?: boolean
  readonly includeTransparentZec?: boolean
  readonly reversibleAssetId?: string
}

export interface ShieldPickerQuery {
  readonly purpose: ShieldTokenPickerPurpose
  readonly excludedAssetId?: string
  readonly swap?: ShieldSwapPickerQuery
  readonly transfer?: ShieldTransferPickerQuery
}

export interface ShieldPickerEntry {
  readonly asset: TokenPickerAsset
  readonly selection: ShieldTokenPickerSelection
}

interface BuiltRow {
  readonly item: ShieldTokenPickerItem
  readonly kind?: 'native-zec' | 'confidential'
  readonly fundingSource?: FundingSource
  readonly provider?: ShieldProvider
}

const NEAR_CONFIDENTIAL_LABEL = 'NEAR Confidential'

export function shieldPickerAssetBalance(asset: TokenPickerAsset): TokenPickerBalance {
  return shieldTokenPickerBalance({
    key: asset.key,
    assetId: asset.assetId ?? asset.key,
    symbol: asset.symbol,
    chainName: asset.chainName ?? asset.chainLabel ?? asset.chainId,
    chainId: asset.chainId,
    decimals: asset.decimals ?? 0,
    availableRaw: asset.availableRaw,
    displayBalance: asset.displayBalance,
    priceUsd: asset.priceUsd,
    isNative: asset.isNative ?? asset.assetId?.includes('/slip44:') === true,
    zcashFundingSource: asset.zcashFundingSource,
    pinned: asset.key === asset.assetId && asset.assetId?.endsWith('/slip44:133') === true
  })
}

export function listShieldTokenPickerEntries(
  snapshot: ShieldPickerSnapshot,
  query: ShieldPickerQuery
): readonly ShieldPickerEntry[] {
  return rowsForQuery(snapshot, query).map(toEntry)
}

export function listOrdinarySwapZecExtras(
  snapshot: ShieldPickerSnapshot,
  hasManagedZcashDestination: boolean
): {
  readonly sourceRows: readonly TokenPickerAsset[]
  readonly destinationRows: readonly TokenPickerAsset[]
  readonly hasShieldSources: boolean
} {
  const sources = rowsForQuery(snapshot, { purpose: 'swap-source' })
  const sourceRows = sources
    .filter(
      row =>
        row.item.key === SHIELD_SWAP_ZEC_TRANSPARENT_SELECTION_ID ||
        row.item.key === SHIELD_SWAP_ZEC_NATIVE_SELECTION_ID
    )
    .map(row => toEntry(row).asset)
  const nativeAvailable = nativeZecAvailable(snapshot)
  const destinationRows =
    hasManagedZcashDestination && nativeAvailable
      ? (['transparent', 'shielded'] as const).map(source => {
          const key =
            source === 'transparent'
              ? SHIELD_SWAP_ZEC_TRANSPARENT_SELECTION_ID
              : SHIELD_SWAP_ZEC_NATIVE_SELECTION_ID
          return (
            sourceRows.find(row => row.key === key) ??
            toEntry(zecRow(snapshot, source, key, zecAmount(snapshot, source))).asset
          )
        })
      : []
  return { sourceRows, destinationRows, hasShieldSources: sources.length > 0 }
}

function rowsForQuery(
  snapshot: ShieldPickerSnapshot,
  query: ShieldPickerQuery
): readonly BuiltRow[] {
  switch (query.purpose) {
    case 'send':
      return sendRows(snapshot)
    case 'quick-shield':
      return quickShieldRows(snapshot)
    case 'swap-source':
      return swapSourceRows(snapshot, query.swap)
    case 'swap-destination':
      return swapDestinationRows(snapshot, query.excludedAssetId ?? query.swap?.excludedAssetId)
    case 'transfer':
      return transferRows(snapshot, query.transfer)
    default:
      return []
  }
}

function toEntry(row: BuiltRow): ShieldPickerEntry {
  const item = row.item
  const asset: TokenPickerAsset = {
    key: item.key,
    symbol: item.symbol,
    name: item.name,
    chainId: item.chainId,
    chainIds: item.chainIds,
    chainName: item.chainName,
    chainLabel: item.chainName,
    badgeBlockchain: item.badgeBlockchain,
    iconChain: item.badgeBlockchain ?? item.chainId,
    nativeIconChain: item.nativeIconChain,
    assetId: item.assetId,
    contractAddress: item.contractAddress,
    iconUrl: item.iconUrl,
    searchTerms: [
      ...(item.searchTerms ?? []),
      item.sourceLabel ?? item.zcashFundingSource ?? item.subtitle ?? 'confidential'
    ].filter(term => term.length > 0),
    displayBalance: item.displayBalance,
    availableRaw: item.availableRaw,
    decimals: item.decimals,
    priceUsd: item.priceUsd,
    isNative: item.isNative ?? item.assetId.includes('/slip44:'),
    zcashFundingSource: item.zcashFundingSource,
    sourceLabel: item.sourceLabel,
    disabledReason: item.disabledReason,
    subtitle: item.subtitle,
    title: item.title,
    ariaLabel: item.ariaLabel
  }
  return {
    asset,
    selection: {
      key: item.key,
      assetId: item.assetId,
      kind: row.kind,
      fundingSource: row.fundingSource ?? item.zcashFundingSource,
      zcashFundingSource: item.zcashFundingSource,
      provider: row.provider
    }
  }
}

function zecAssetId(network: Network): string {
  return `${getZcashChainId(network)}/slip44:133`
}

function zecUsd(snapshot: ShieldPickerSnapshot): string | number | null | undefined {
  return findAssetPrice(snapshot.prices, zecAssetId(snapshot.network))?.priceUsd
}

function accountHasZcash(account: AccountNetworksView | null): boolean {
  return account?.networks.some(network => network.chain.family === 'zcash') ?? false
}

function nativeZecAvailable(snapshot: ShieldPickerSnapshot): boolean {
  return resolveShieldNativeZecSwapAvailable({
    network: snapshot.network,
    portfolio: snapshot.portfolio,
    enabledFlags: snapshot.enabledFlags,
    zcashAccountEnabled: accountHasZcash(snapshot.account)
  })
}

function fundingLists(
  snapshot: ShieldPickerSnapshot,
  field: 'availableRaw' | 'spendableRaw' = 'availableRaw'
) {
  const managed = resolveManagedIntentsCatalog(snapshot.catalog)
  const balances = shieldPortfolioBalances(snapshot.portfolio, field)
  const options = listShieldFundingAssets(
    snapshot.portfolio,
    managed,
    snapshot.catalog,
    snapshot.network
  )
  const funded = shieldFundingSources(options, balances)
  const fundedIds = new Set(funded.map(asset => asset.asset.asset.id))
  const sources = [...funded, ...options.filter(asset => !fundedIds.has(asset.asset.asset.id))]
  return { managed, balances, options, sources }
}

function confidentialAmount(
  asset: ShieldFundingAsset,
  balances: ReturnType<typeof shieldPortfolioBalances>
): Pick<ShieldTokenPickerItem, 'availableRaw' | 'displayBalance'> {
  if (!balances) return { displayBalance: '—' }
  return { availableRaw: shieldFundingAvailableRaw(asset, balances) }
}

function zecAmount(
  snapshot: ShieldPickerSnapshot,
  source: FundingSource
): Pick<ShieldTokenPickerItem, 'availableRaw' | 'displayBalance'> {
  if (!snapshot.zcashBalance) return { displayBalance: '—' }
  const available =
    source === 'transparent' && snapshot.zcashBalance
      ? getFundingBalance(snapshot.zcashBalance, 'transparent').available
      : getFundingBalance(snapshot.zcashBalance, source).available
  return {
    availableRaw: parseDisplayUnitAmount(available, ZEC_DECIMALS)
  }
}

function zecRow(
  snapshot: ShieldPickerSnapshot,
  source: FundingSource,
  key: string,
  amount: Pick<ShieldTokenPickerItem, 'availableRaw' | 'displayBalance'>,
  extras: Partial<ShieldTokenPickerItem> = {}
): BuiltRow {
  return {
    provider:
      source === 'shielded' || key === zecAssetId(snapshot.network) ? 'zcash-shield' : undefined,
    fundingSource: source,
    item: {
      key,
      assetId: key.startsWith('shield-swap-source:') ? key : zecAssetId(snapshot.network),
      symbol: 'ZEC',
      ...getZcashTokenPickerChain(snapshot.network),
      nativeIconChain: 'zcash',
      zcashFundingSource: source,
      decimals: ZEC_DECIMALS,
      priceUsd: zecUsd(snapshot),
      ...amount,
      ...extras
    }
  }
}

function fundingRow(
  asset: ShieldFundingAsset,
  amount: Pick<ShieldTokenPickerItem, 'availableRaw' | 'displayBalance'>,
  priceUsd: string | number | null | undefined,
  extras: Partial<ShieldTokenPickerItem> = {}
): BuiltRow {
  const { id, reference } = asset.asset.asset
  const { symbol, name, iconUrl, decimals } = asset.asset.metadata
  return {
    kind: 'confidential',
    provider: 'near-confidential',
    item: {
      key: id,
      assetId: id,
      contractAddress: reference,
      symbol,
      name,
      searchTerms: [name],
      iconUrl,
      decimals,
      ...shieldSwapPickerChain(asset),
      priceUsd,
      ...amount,
      ...extras
    }
  }
}

function sendRows(snapshot: ShieldPickerSnapshot): readonly BuiltRow[] {
  const { sources, balances } = fundingLists(snapshot, 'spendableRaw')
  const shielded =
    nativeZecAvailable(snapshot) &&
    !getFundingSourceUnavailableReason(snapshot.keySource, 'shielded')
      ? [
          zecRow(snapshot, 'shielded', 'zcash:shielded', zecAmount(snapshot, 'shielded'), {
            assetId: ZEC_ZCASH_ASSET
          })
        ]
      : []
  const confidential = sources.map(asset =>
    fundingRow(
      asset,
      confidentialAmount(asset, balances),
      findAssetPrice(snapshot.prices, asset.asset.asset.id)?.priceUsd ?? null,
      {
        subtitle: NEAR_CONFIDENTIAL_LABEL,
        nativeIconChain: asset.asset.metadata.symbol.toUpperCase() === 'ZEC' ? 'zcash' : undefined,
        contractAddress:
          asset.asset.asset.namespace === 'erc20' ? asset.asset.asset.reference : undefined
      }
    )
  )
  return [...shielded, ...confidential]
}

function quickShieldRows(snapshot: ShieldPickerSnapshot): readonly BuiltRow[] {
  if (!snapshot.account || !snapshot.portfolio) return []
  return getQuickShieldAssets({
    model: snapshot.portfolio,
    account: snapshot.account,
    network: snapshot.network,
    catalog: snapshot.catalog,
    prices: snapshot.prices,
    enabledFlags: snapshot.enabledFlags
  }).map(item => {
    const provider = item.providers[0]
    const nativeZec =
      item.chain.id === getZcashChainId(snapshot.network) && item.asset.asset.kind === 'native'
    return {
      provider,
      fundingSource: nativeZec ? 'transparent' : undefined,
      item: {
        key: item.asset.asset.id,
        assetId: item.asset.asset.id,
        symbol: item.asset.metadata.symbol,
        name: item.asset.metadata.name,
        contractAddress: item.asset.asset.kind === 'token' ? item.asset.asset.reference : undefined,
        iconUrl: item.asset.metadata.iconUrl,
        chainId: item.chain.id,
        chainName: item.chain.displayName,
        badgeBlockchain: resolveChainIconAlias(
          item.chain.family,
          item.chain.displayName,
          item.chain.id
        ),
        zcashFundingSource: nativeZec ? 'transparent' : undefined,
        availableRaw: item.availableRaw,
        decimals: item.asset.metadata.decimals,
        priceUsd: item.priceUsd
      }
    }
  })
}

function swapSourceRows(
  snapshot: ShieldPickerSnapshot,
  swap: ShieldSwapPickerQuery | undefined
): readonly BuiltRow[] {
  const { sources, balances } = fundingLists(snapshot)
  const zecOptions = buildShieldSwapZecSourceOptions({
    network: snapshot.network,
    sources,
    balances,
    portfolio: snapshot.portfolio,
    enabledFlags: snapshot.enabledFlags,
    zcashAccountEnabled: accountHasZcash(snapshot.account),
    keySource: snapshot.keySource
  })
  const includeTransparent =
    swap?.includeTransparentZec !== false &&
    nativeZecAvailable(snapshot) &&
    !getFundingSourceUnavailableReason(snapshot.keySource, 'transparent')
  const includeNative = swap?.includeNativeZec !== false
  const includeConfidential = swap?.includeConfidentialZec !== false
  const transparent = includeTransparent
    ? [
        zecRow(
          snapshot,
          'transparent',
          SHIELD_SWAP_ZEC_TRANSPARENT_SELECTION_ID,
          zecAmount(snapshot, 'transparent')
        )
      ]
    : []
  const zec = zecOptions.flatMap(option => {
    if (option.kind === 'intents' && !includeConfidential) return []
    if (option.kind === 'native-shielded' && !includeNative) return []
    const amount =
      option.kind === 'intents' && !balances
        ? { displayBalance: '—' as const }
        : { availableRaw: option.availableRaw }
    return [
      {
        provider:
          option.kind === 'intents' ? ('near-confidential' as const) : ('zcash-shield' as const),
        fundingSource: option.kind === 'native-shielded' ? ('shielded' as const) : undefined,
        item: {
          key: option.selectionId,
          assetId: option.selectionId,
          symbol: option.symbol,
          iconUrl: option.iconUrl,
          chainName: option.chainName,
          sourceLabel: option.sourceLabel,
          zcashFundingSource: option.kind === 'native-shielded' ? ('shielded' as const) : undefined,
          chainId: option.chainId,
          badgeBlockchain: option.badgeBlockchain,
          nativeIconChain: 'zcash',
          decimals: option.decimals,
          priceUsd: zecUsd(snapshot),
          disabledReason: option.disabledReason,
          ...amount
        }
      } satisfies BuiltRow
    ]
  })
  const excludedProtocol = swap?.excludedProtocolAssetId
  const reversible = swap?.reversibleAssetId
  const other = sources
    .filter(asset => {
      if (asset.managed.protocolAssetId === ZEC_ZCASH_ASSET) return false
      if (
        excludedProtocol &&
        asset.managed.protocolAssetId === excludedProtocol &&
        asset.asset.asset.id !== reversible
      )
        return false
      return true
    })
    .map(asset =>
      fundingRow(
        asset,
        confidentialAmount(asset, balances),
        findAssetPrice(snapshot.prices, asset.asset.asset.id)?.priceUsd ?? null,
        { searchTerms: [asset.asset.metadata.name, asset.asset.asset.reference] }
      )
    )
  return [...transparent, ...zec, ...other]
}

function swapDestinationRows(
  snapshot: ShieldPickerSnapshot,
  excludedAssetId: string | undefined
): readonly BuiltRow[] {
  const { options, balances, sources } = fundingLists(snapshot)
  const source = excludedAssetId
    ? (sources.find(asset => asset.asset.asset.id === excludedAssetId) ?? null)
    : null
  const recipients = getConfidentialZcashTransferRecipients(snapshot.account, snapshot.network)
  const nativeOptions = buildShieldSwapZecSourceOptions({
    network: snapshot.network,
    sources,
    balances,
    portfolio: snapshot.portfolio,
    enabledFlags: snapshot.enabledFlags,
    zcashAccountEnabled: accountHasZcash(snapshot.account),
    keySource: snapshot.keySource
  })
  const nativeZecDestinations = accountHasZcash(snapshot.account)
    ? (['transparent', 'shielded'] as const).flatMap(fundingSource => {
        const address = recipients.find(item => item.privacy === fundingSource)?.address
        if (!address) return []
        const availableRaw =
          fundingSource === 'transparent'
            ? (zecAmount(snapshot, 'transparent').availableRaw ?? null)
            : (nativeOptions.find(option => option.kind === 'native-shielded')?.availableRaw ??
              null)
        return [{ fundingSource, address, availableRaw }]
      })
    : []
  return buildShieldDestinationPickerRows({
    options,
    prices: snapshot.prices,
    balances,
    network: snapshot.network,
    source,
    nativeZecDestinations
  }).map(row => ({
    kind: row.kind,
    fundingSource: row.kind === 'native-zec' ? row.fundingSource : undefined,
    provider: row.kind === 'native-zec' ? 'zcash-shield' : 'near-confidential',
    item: row
  }))
}

function transferRows(
  snapshot: ShieldPickerSnapshot,
  transfer: ShieldTransferPickerQuery | undefined
): readonly BuiltRow[] {
  const query = transfer ?? {}
  const from = query.from ?? 'public'
  const to = query.to ?? 'public'
  const portfolio = snapshot.portfolio
  const account = snapshot.account
  const network = snapshot.network
  const managed = resolveManagedIntentsCatalog(snapshot.catalog)
  const shieldBalances = shieldPortfolioBalances(portfolio)
  const shieldChainIds = getShieldTransferChainIds(account, network === 'mainnet')
  const privateChainIds = getPrivateTransferChainIds(account, network === 'mainnet')
  const nearMoveChainIds = getNearMoveChainIds({
    account,
    mainnet: network === 'mainnet',
    enabledFlags: snapshot.enabledFlags
  })
  const eligibleChainIds =
    isShieldTransferRoute(from, to) && from !== 'private' && to !== 'private'
      ? shieldChainIds
      : privateChainIds
  const moveChainIds = [...new Set([...eligibleChainIds, ...privateChainIds, ...nearMoveChainIds])]
  const options = listShieldFundingAssets(portfolio, managed, snapshot.catalog, network)
  const funded = shieldFundingSources(options, shieldBalances)
  const chains = new Map(portfolio?.chains.map(chain => [chain.chain.id, chain]) ?? [])
  const publicAssets = (portfolio?.assets ?? []).flatMap(asset => {
    const chain = chains.get(asset.asset.chainId)
    if (!chain) return []
    const evm =
      chain.chain.family === 'evm' &&
      eligibleChainIds.includes(chain.chain.id) &&
      chain.chain.capabilities.transaction.status === 'available'
    const near =
      chain.chain.family === 'near' &&
      nearMoveChainIds.includes(chain.chain.id) &&
      chain.chain.capabilities.transaction.status === 'available'
    return evm || near ? [{ asset, chain }] : []
  })
  const fallback = query.shieldEntry || query.intent ? options : funded
  const existing = new Set(publicAssets.map(item => item.asset.asset.id))
  const assets = [
    ...publicAssets,
    ...fallback
      .filter(
        item =>
          (moveChainIds.includes(item.chain.chain.id) ||
            (query.direction === 'unshield' &&
              item.chain.chain.id === getZcashChainId(network) &&
              eligibleChainIds.length > 0)) &&
          !existing.has(item.asset.asset.id)
      )
      .map(({ asset, chain }) => ({ asset, chain }))
  ]
  const baseRows = listBalanceTransferAssetPickerRows({
    assets: query.direction
      ? [
          ...assets.filter(item => item.chain.chain.family === 'evm'),
          ...listNearShieldPickerAssets({
            assets,
            managedAssets: managed,
            catalogTokens: snapshot.catalog,
            network,
            from,
            shieldBalances
          })
        ]
      : assets,
    includeEmpty: Boolean(query.receive || query.direction || query.intent),
    from,
    network,
    prices: snapshot.prices,
    portfolio,
    shieldBalances,
    managedAssets: managed,
    catalogTokens: snapshot.catalog
  })
  const withdrawal = query.direction === 'unshield' || query.intent === 'withdraw'
  const mapped = baseRows.map(item => transferAssetRow(item, snapshot, query, withdrawal))
  if (!query.receive && !query.direction) return mapped
  const zcashId = zecAssetId(network)
  const recipients = getConfidentialZcashTransferRecipients(account, network)
  const transparentAddress = recipients.find(item => item.privacy === 'transparent')?.address
  const shieldedAddress = recipients.find(item => item.privacy === 'shielded')?.address
  const canLoadShield =
    shieldChainIds.length > 0 ||
    privateChainIds.length > 0 ||
    canAuthorizeNearConfidentialShield(account, network === 'mainnet')
  const supportsConfidential =
    (query.receive || query.direction === 'shield') &&
    canLoadShield &&
    network === 'mainnet' &&
    !isZcashHardwareKeySource(snapshot.keySource) &&
    Boolean(transparentAddress) &&
    hasNativeZecConfidentialSwapRoute(account, network, snapshot.enabledFlags) &&
    resolveShieldNativeZecSwapAvailable({
      network,
      portfolio: null,
      enabledFlags: snapshot.enabledFlags,
      zcashAccountEnabled: true
    })
  if (query.receive) {
    const external = query.externalReceive
      ? listExternalShieldReceiveAssets(network, snapshot.catalog, account?.networks ?? [])
          .filter(item => !shieldedAddress || item.assetId !== zcashId)
          .map(item => ({
            provider: 'near-confidential' as const,
            item: {
              key: item.assetId,
              assetId: item.assetId,
              symbol: item.token.symbol,
              chainName: item.chain.displayName,
              chainId: item.chain.id,
              badgeBlockchain: resolveChainIconAlias(
                item.chain.family,
                item.chain.displayName,
                item.chain.id
              ),
              decimals: item.token.decimals
            }
          }))
      : mapped
    const receiveSource = query.receiveFundingSource ?? 'transparent'
    const zcash = shieldedAddress
      ? [
          zecRow(
            snapshot,
            receiveSource,
            zcashId,
            query.externalReceive ? {} : zecAmount(snapshot, receiveSource),
            { assetId: zcashId }
          )
        ]
      : []
    return [...external, ...zcash]
  }
  const source = query.direction === 'unshield' ? 'shielded' : 'transparent'
  const nativeAvailable =
    Boolean(query.direction) && !getFundingSourceUnavailableReason(snapshot.keySource, source)
  const nativeAmount =
    query.direction === 'unshield'
      ? zecAmount(snapshot, 'shielded')
      : {
          availableRaw: parseDisplayUnitAmount(
            getShieldableTransparentBalance(snapshot.zcashBalance),
            ZEC_DECIMALS
          )
        }
  const nearZec = options.find(item => item.asset.asset.id === zcashId)
  const nearRaw =
    nearZec && shieldBalances
      ? (getConfidentialAvailableForAsset(shieldBalances, nearZec.managed.protocolAssetId) ?? '0')
      : null
  return [
    ...mapped,
    ...(nativeAvailable || (query.direction === 'shield' && supportsConfidential)
      ? [
          {
            ...zecRow(snapshot, source, zcashId, nativeAmount, {
              assetId: zcashId,
              disabledReason:
                withdrawal &&
                Number(getFundingBalance(snapshot.zcashBalance, source).available) <= 0
                  ? 'No available balance'
                  : undefined
            }),
            provider: nativeAvailable ? ('zcash-shield' as const) : ('near-confidential' as const)
          }
        ]
      : []),
    ...(query.direction === 'unshield' && nearZec && transparentAddress
      ? [
          {
            ...zecRow(
              snapshot,
              'shielded',
              `near-confidential:${zcashId}`,
              { availableRaw: nearRaw ?? '0' },
              {
                assetId: zcashId,
                subtitle: NEAR_CONFIDENTIAL_LABEL,
                zcashFundingSource: undefined,
                disabledReason: BigInt(nearRaw ?? '0') > 0n ? undefined : 'No available balance'
              }
            ),
            provider: 'near-confidential' as const
          }
        ]
      : [])
  ]
}

function transferAssetRow(
  item: {
    readonly asset: PortfolioAssetView
    readonly chain: PortfolioChainView
    readonly sourceRaw: string
  },
  snapshot: ShieldPickerSnapshot,
  query: ShieldTransferPickerQuery,
  withdrawal: boolean
): BuiltRow {
  const zero = withdrawal && BigInt(item.sourceRaw) === 0n
  return {
    provider: 'near-confidential',
    item: {
      key: item.asset.asset.id,
      assetId: item.asset.asset.id,
      contractAddress:
        item.asset.asset.namespace === 'erc20' ? item.asset.asset.reference : undefined,
      name: item.asset.metadata.name,
      symbol: item.asset.metadata.symbol,
      iconUrl: item.asset.metadata.iconUrl,
      chainName: item.chain.chain.displayName,
      subtitle: !query.receive && query.from === 'shield' ? NEAR_CONFIDENTIAL_LABEL : undefined,
      chainId: item.chain.chain.id,
      badgeBlockchain: resolveChainIconAlias(
        item.chain.chain.family,
        item.chain.chain.displayName,
        item.chain.chain.id
      ),
      availableRaw: item.sourceRaw,
      decimals: item.asset.metadata.decimals,
      priceUsd: findAssetPrice(snapshot.prices, item.asset.asset.id)?.priceUsd,
      disabledReason: zero ? 'No available balance' : undefined
    }
  }
}
