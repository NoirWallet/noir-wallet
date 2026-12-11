import Big from '@/lib/big'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import { NEAR_MAINNET_CHAIN_ID } from '@/core/chains/near/near-portfolio-assets'
import { getZcashChainId } from '@/core/chains/registry'
import { isNewWalletFamilyEnabled } from '@/core/chains/feature-runtime-policy'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import type { ActivityItem } from '@/core/activity'
import { parseAssetId } from '@/core/chains/registry/asset-id'
import type { PortfolioAssetView, PortfolioReadModel } from '@/core/portfolio'
import { selectDomainBalanceRaw } from '@/core/portfolio/domain-balance-policy'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { hasConfidentialIntentsSegment } from '@/services/shield/activity'
import { canManageNearConfidential } from '@/services/shield/providers/near-confidential/config'
import { canFundZcashShieldSwap } from '@/services/shield/providers/zcash-shield/config'
import {
  listShieldProviders,
  SHIELD_PROVIDERS,
  nativePoolProviderId,
  remoteShieldProviderId
} from '@/services/shield/registry'
import { shieldSpendableRaw } from '@/services/shield/spendable'
import type {
  QuickShieldFacts,
  ShieldAction,
  ShieldContext,
  ShieldNavigationAction,
  ShieldProviderId
} from '@/services/shield/types'
import { shieldSwapZecSourceParam, type ShieldSwapZecSourceKind } from './swap-zec-source-param'
import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'
import { getConfidentialZcashTransferRecipients } from '@/popup/services/zcash-self-transfer'
import { getShieldTransferChainIds, listShieldFundingAssets } from './transfer'
import { resolveManagedNearIntentsCatalog } from '@/services/clients/near-intents/asset-manager-client'
import { accountShieldLoginKind } from './login'

const available = (action: ShieldAction, ctx: ShieldContext): readonly ShieldProviderId[] =>
  listShieldProviders()
    .filter(provider => provider.actionAvailability(action, ctx).available)
    .map(provider => provider.id)

export function availableShieldProviders(
  action: ShieldAction,
  ctx: ShieldContext
): readonly ShieldProviderId[] {
  return available(action, ctx)
}

/** Home navigation keeps swap on the session provider unless it is the only native-pool route. */
export function navigationShieldProviders(
  action: ShieldNavigationAction,
  ctx: ShieldContext
): readonly ShieldProviderId[] {
  return available(action, ctx).filter(
    id => action !== 'swap' || SHIELD_PROVIDERS[id].features.balanceSource === 'remote-holdings'
  )
}

export function preferredShieldProvider(
  action: ShieldAction,
  ctx: ShieldContext,
  input?: Readonly<{ assetId?: string | null; requested?: ShieldProviderId | null }>
): ShieldProviderId | null {
  const providers = available(action, ctx)
  if (input?.requested && providers.includes(input.requested)) return input.requested
  if (providers.length === 1) return providers[0] ?? null
  return null
}

export function getAssetShieldProvider(asset: PortfolioAssetView): ShieldProviderId | null {
  return listShieldProviders().find(provider => provider.ownsAsset(asset))?.id ?? null
}

export interface ShieldProviderGroup {
  readonly id: ShieldProviderId
  readonly entries: readonly Readonly<{
    asset: PortfolioAssetView
    chain: PortfolioReadModel['chains'][number]
  }>[]
  readonly fiat: string | null
}

function projectDisplayAsset(asset: PortfolioAssetView, totalRaw: string): PortfolioAssetView {
  return Object.freeze({
    ...asset,
    balance: Object.freeze({ ...asset.balance, totalRaw, pendingRaw: '0' })
  })
}

export function buildShieldProviderGroups(
  model: PortfolioReadModel,
  prices: AssetPriceReadModel | null,
  nearEnabled = readEnabledChainFeatureFlags().includes(NEAR_CHAIN_FEATURE_FLAG)
): readonly ShieldProviderGroup[] {
  return listShieldProviders().flatMap(provider => {
    const chains = model.chains.filter(chain => provider.includedInGroup(chain, { nearEnabled }))
    if (chains.length === 0) return []
    const candidates = chains.flatMap(chain =>
      chain.assets.flatMap(asset => (provider.ownsAsset(asset) ? [{ asset, chain }] : []))
    )
    const nearBalanceKnown =
      provider.features.balanceSource !== 'remote-holdings' ||
      candidates.some(entry => entry.asset.balance.confidentialRaw !== undefined)
    const unknown =
      candidates.length === 0 ||
      !nearBalanceKnown ||
      chains.some(chain => chain.status === 'error') ||
      candidates.some(entry => selectDomainBalanceRaw(entry.asset, 'shield') === null)
    const projectedEntries = candidates.flatMap(entry => {
      const raw = selectDomainBalanceRaw(entry.asset, 'shield')
      return raw === null ? [] : [{ ...entry, asset: projectDisplayAsset(entry.asset, raw) }]
    })
    const heldEntries = projectedEntries.filter(entry => BigInt(entry.asset.balance.totalRaw) > 0n)
    const entries =
      heldEntries.length > 0 ? heldEntries : unknown ? [] : projectedEntries.slice(0, 1)
    let fiat: string | null = unknown ? null : '0'
    if (fiat !== null) {
      let total = new Big(0)
      for (const entry of projectedEntries) {
        const raw = entry.asset.balance.totalRaw
        if (BigInt(raw) === 0n) continue
        const quote = findAssetPrice(prices, entry.asset.asset.id)
        if (!quote) {
          fiat = null
          break
        }
        total = total.plus(
          new Big(formatBaseUnitDecimalAmount(raw, entry.asset.metadata.decimals)).times(
            quote.priceUsd
          )
        )
      }
      if (fiat !== null) fiat = total.toFixed()
    }
    return [Object.freeze({ id: provider.id, entries: Object.freeze(entries), fiat })]
  })
}

export interface QuickShieldAsset {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioReadModel['chains'][number]['chain']
  readonly availableRaw: string
  readonly providers: readonly [ShieldProviderId, ...ShieldProviderId[]]
  readonly priceUsd: string | null
}

export function getQuickShieldAssets(input: {
  readonly model: PortfolioReadModel
  readonly ctx: ShieldContext
  readonly catalog: readonly NearIntentsToken[]
  readonly prices: AssetPriceReadModel | null
  readonly enabledFlags: readonly ChainFeatureFlagValue[]
}): QuickShieldAsset[] {
  const { ctx, model, catalog, prices, enabledFlags } = input
  const account = ctx.account
  if (!account) return []
  const shieldLoginKind = accountShieldLoginKind(account, ctx.nearMessageKey)
  const nearAddressShield = shieldLoginKind === 'near' || shieldLoginKind === 'near-ledger'
  const nearConfidentialChain = nearAddressShield && canManageNearConfidential(ctx)
  const walletSource = account.walletSource
  const nativeZcashEnabled =
    isNewWalletFamilyEnabled('zcash', enabledFlags) &&
    (walletSource.kind === 'software' ||
      (walletSource.kind === 'hardware' &&
        walletSource.hardware.vendor === 'ledger' &&
        walletSource.hardware.capabilities.includes('zcash')))
  const nearZcashEnabled = canFundZcashShieldSwap({
    account,
    network: ctx.network,
    enabledFlags,
    keySource:
      walletSource.kind === 'hardware' && walletSource.hardware.vendor === 'keystone'
        ? 'keystone'
        : undefined,
    fundingSource: 'transparent'
  })
  const nearChains = new Set<string>([
    ...(nearAddressShield
      ? []
      : getShieldTransferChainIds(
          account,
          ctx.network === 'mainnet' && isNewWalletFamilyEnabled('evm', enabledFlags)
        )),
    ...(nearConfidentialChain ? [NEAR_MAINNET_CHAIN_ID] : [])
  ])
  const nearAssets = new Set(
    nearChains.size || nearZcashEnabled
      ? listShieldFundingAssets(
          model,
          resolveManagedNearIntentsCatalog(catalog),
          catalog,
          ctx.network
        ).map(entry => entry.asset.asset.id)
      : []
  )
  const zcashAddresses = getConfidentialZcashTransferRecipients(account, ctx.network)
  const hasTransparentAddress = zcashAddresses.some(address => address.privacy === 'transparent')
  const canShieldNativeZcash =
    nativeZcashEnabled &&
    hasTransparentAddress &&
    zcashAddresses.some(address => address.privacy === 'shielded')
  const nativeZcashChain = getZcashChainId(ctx.network)
  const rows: QuickShieldAsset[] = []
  for (const { chain, assets } of model.chains) {
    if (chain.capabilities.transaction.status !== 'available') continue
    for (const asset of assets) {
      const nativeZec = chain.id === nativeZcashChain && asset.asset.kind === 'native'
      const facts: QuickShieldFacts = {
        nativeZec,
        canShieldNativeZcash,
        nearEligibleAsset:
          nearAssets.has(asset.asset.id) &&
          (nativeZec ? nearZcashEnabled && hasTransparentAddress : nearChains.has(chain.id)),
        hasTransparentAddress,
        nearZcashEnabled,
        nearChain: nearChains.has(chain.id)
      }
      const providers = listShieldProviders()
        .filter(provider => provider.claimsQuickShield(facts))
        .sort(
          (left, right) =>
            Number(right.features.shieldAmount === 'all-shieldable') -
            Number(left.features.shieldAmount === 'all-shieldable')
        )
        .map(provider => provider.id)
      const [provider, ...otherProviders] = providers
      if (!provider) continue
      const availableRaw = shieldSpendableRaw(asset, nativeZec)
      if (availableRaw === null || BigInt(availableRaw) <= 0n) continue
      rows.push({
        asset,
        chain,
        availableRaw,
        providers: [provider, ...otherProviders],
        priceUsd: findAssetPrice(prices, asset.asset.id)?.priceUsd ?? null
      })
    }
  }
  return rows
}

export function buildShieldActionPath(
  action: ShieldNavigationAction,
  options: {
    readonly provider?: ShieldProviderId
    readonly assetId?: string | null
    readonly account?: { readonly walletId: string; readonly accountId: string } | null
    readonly originPath?: string
    readonly shieldZecSource?: ShieldSwapZecSourceKind
  } = {}
): string {
  const { provider, assetId, account, originPath, shieldZecSource } = options
  const query = new URLSearchParams()
  if (provider) query.set('provider', provider)
  if (assetId) query.set(action === 'swap' ? 'source' : 'assetId', assetId)
  if (account) {
    query.set(action === 'receive' ? 'walletId' : 'sourceWalletId', account.walletId)
    query.set(action === 'receive' ? 'accountId' : 'sourceAccountId', account.accountId)
  }
  if (action === 'receive') {
    query.set('mode', 'shield')
    return `/receive?${query}`
  }
  if (action === 'send') {
    query.set('sourceMode', 'shield')
    if (originPath) query.set('originPath', originPath)
    return `/send?${query}`
  }
  query.set('balanceDomain', 'shield')
  const providerDefault =
    provider && SHIELD_PROVIDERS[provider].features.shieldAmount === 'all-shieldable'
      ? 'native-shielded'
      : null
  const zecSource = shieldZecSource ?? providerDefault
  if (zecSource) query.set('shieldZecSource', shieldSwapZecSourceParam(zecSource))
  const extra = provider ? SHIELD_PROVIDERS[provider].routeParams?.('swap', { assetId }) : undefined
  if (!zecSource && extra) {
    for (const [key, value] of Object.entries(extra)) query.set(key, value)
  }
  return `/swap?${query}`
}

export function selectShieldFundsAsset(input: {
  readonly direction?: 'shield' | 'unshield'
  readonly selectedAssetId: string | null
  readonly preferredProvider: ShieldProviderId | null
  readonly defaultAssetId: string | null
  readonly zcashAssetId: string
  readonly nativeAvailable: boolean
  readonly nativeFunded: boolean
  readonly confidentialZecFunded: boolean
}): { assetId: string | null; provider: ShieldProviderId | null } {
  if (!input.direction) return { assetId: null, provider: null }
  const fundedNative = input.nativeAvailable && input.nativeFunded
  const defaultZec =
    input.nativeAvailable || input.confidentialZecFunded ? input.zcashAssetId : null
  const assetId =
    input.selectedAssetId ??
    (fundedNative ? input.zcashAssetId : (input.defaultAssetId ?? defaultZec))
  if (!assetId) return { assetId: null, provider: null }
  const action = input.direction
  const ranked = listShieldProviders()
    .map(provider => ({
      id: provider.id,
      score: provider.preference(action, {
        assetId,
        zcashAssetId: input.zcashAssetId,
        nativeAvailable: input.nativeAvailable,
        nativeFunded: fundedNative,
        confidentialFunded: input.confidentialZecFunded
      })
    }))
    .filter(item => item.score > 0)
    .sort((left, right) => right.score - left.score)
  const requested =
    input.preferredProvider && ranked.some(item => item.id === input.preferredProvider)
      ? input.preferredProvider
      : null
  return { assetId, provider: requested ?? ranked[0]?.id ?? null }
}

export function resolveShieldReceiveProvider(input: {
  readonly nativeZec: boolean
  readonly canReceiveNativeZec: boolean
  readonly nearSupportsAsset: boolean
  readonly preferred: ShieldProviderId | null
}): {
  readonly available: Readonly<Record<ShieldProviderId, boolean>>
  readonly selected: ShieldProviderId | null
} {
  const flags: Record<ShieldProviderId, boolean> = {
    'zcash-shield': input.nativeZec && input.canReceiveNativeZec,
    'near-confidential': input.nearSupportsAsset
  }
  const selected =
    input.preferred && flags[input.preferred]
      ? input.preferred
      : (listShieldProviders()
          .map(provider => ({
            id: provider.id,
            score: flags[provider.id]
              ? provider.preference('receive', {
                  assetId: input.nativeZec ? 'zec' : null,
                  zcashAssetId: 'zec',
                  nativeAvailable: flags['zcash-shield'],
                  nativeFunded: flags['zcash-shield'],
                  confidentialFunded: false
                })
              : 0
          }))
          .sort((left, right) => right.score - left.score)
          .find(item => item.score > 0)?.id ?? null)
  return { available: flags, selected }
}

export function classifyShieldActivity(item: ActivityItem): ShieldProviderId | null {
  return listShieldProviders().find(provider => provider.matchesActivity(item))?.id ?? null
}

export function activityAssetProvider(
  item: ActivityItem,
  assetId: string | undefined
): ShieldProviderId | undefined {
  if (!assetId) return undefined
  try {
    const chainId = parseAssetId(assetId).chainId
    const owner = listShieldProviders().find(provider => provider.ownsChain(chainId))
    if (owner) return owner.id
  } catch {
    return undefined
  }
  return listShieldProviders().find(provider => provider.claimsFundingRecord(item))?.id
}

export function providerForFundingSource(source: string | undefined): ShieldProviderId | undefined {
  if (!source) return undefined
  return listShieldProviders().find(provider => provider.claimsFundingSource(source))?.id
}

export function providerForAccountMode(mode: string | undefined): ShieldProviderId | undefined {
  if (!mode) return undefined
  return listShieldProviders().find(provider => provider.claimsAccountMode(mode))?.id
}

export function activityHasConfidentialNearIntents(item: ActivityItem): boolean {
  return hasConfidentialIntentsSegment(item)
}

export function isRemoteShieldProvider(id: ShieldProviderId): boolean {
  return SHIELD_PROVIDERS[id].features.balanceSource === 'remote-holdings'
}

export function isNativePoolProvider(id: ShieldProviderId): boolean {
  return SHIELD_PROVIDERS[id].features.shieldAmount === 'all-shieldable'
}

export { nativePoolProviderId, remoteShieldProviderId }
