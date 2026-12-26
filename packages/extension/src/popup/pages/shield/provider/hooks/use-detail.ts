import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useAccountDataStore } from '@/store/account-data-store'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { useNavigate } from '@/popup/provider/Router'
import {
  getConfidentialWalletDetailAssetId,
  summarizeNearConfidentialHoldings
} from '@/core/portfolio/near-confidential-holdings'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import { useShieldBalances } from '@/popup/hooks/useShieldBalances'
import { useSwapTokenCatalog } from '@/popup/hooks/useSwapTokenCatalog'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import { resolveManagedIntentsCatalog } from '@/services/tokens/intents-asset-manager-client'
import { buildShieldProviderGroups } from '@/services/portfolio/asset-domains'
import { nearConfidentialVaultSupport } from '@/services/confidential/shield-vault-display-icons'
import { resolveShieldZcashVaultEntry } from '@/services/confidential/shield-zcash-entry'
import {
  resolveCanManageNear,
  resolveCanSpendNativeZec,
  resolveCanSwapNativeZec,
  resolveProviderAvailable
} from '../utils/availability'
import {
  hasNearHoldings,
  hasZcashHoldings,
  resolveProviderFiat,
  resolveProviderLoading
} from '../utils/holdings'
import type { ShieldProviderScope } from './use-scope'

export function useDetail(scope: ShieldProviderScope) {
  const { navigate } = useNavigate()
  const openAssetDetail = useCallback(
    (assetId: string, replace = false) => {
      const query = new URLSearchParams({ assetId, domain: 'shield', mode: scope.mode })
      navigate(`/asset-detail?${query}`, { replace })
    },
    [navigate, scope.mode]
  )
  const { model, status, prices } = useWalletAssets(
    scope.account?.walletId ?? null,
    scope.account?.accountId ?? null
  )
  const pricesLoading = prices === null
  const directoryTokens = useSwapTokenCatalog(scope.provider === 'near-confidential')
  const appliedAssetSelection = useRef<string | null>(null)
  const currentWallet = useWalletStore(state =>
    scope.currentWalletId ? state.getWallet(scope.currentWalletId) : undefined
  )
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const zcashHeight = useAccountDataStore(state => {
    const { latestHeight, currentHeight } = state.getCurrentSyncState()
    return Math.max(latestHeight, currentHeight)
  })
  const hasZcashAccount =
    scope.activeAccount?.networks.some(network => network.chain.family === 'zcash') ?? false
  const near = useMemo(() => summarizeNearConfidentialHoldings(model, prices), [model, prices])
  const managedAssets = useMemo(
    () => resolveManagedIntentsCatalog(directoryTokens ?? []),
    [directoryTokens]
  )
  const nearMessageKey = useNearMessageKeyFacts(scope.activeAccount)
  const canManageNear = resolveCanManageNear(
    scope.activeAccount,
    scope.currentNetwork,
    nearMessageKey
  )
  const {
    connecting,
    loading: loadingShieldBalances,
    needsHardwareAuthorization,
    refreshBalances: refreshShieldBalances
  } = useShieldBalances({
    hardware: scope.activeAccount?.walletSource.kind === 'hardware',
    active: scope.provider === 'near-confidential',
    enabled: canManageNear,
    scope: scope.account
      ? {
          network: scope.currentNetwork,
          keyDomainId: scope.account.walletId,
          accountId: scope.account.accountId
        }
      : null
  })
  const zcashVaultEntry = resolveShieldZcashVaultEntry({
    network: scope.currentNetwork,
    walletSource: scope.activeAccount?.walletSource ?? null,
    hasPortfolioZcash: hasZcashAccount,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
  })
  const providerAvailable = resolveProviderAvailable({
    provider: scope.provider,
    zcashVaultEntry,
    canManageNear,
    nearEntryCount: near.entries.length
  })
  const group = useMemo(
    () =>
      model && scope.provider === 'zcash-shield'
        ? buildShieldProviderGroups(model, prices).find(item => item.id === scope.provider)
        : null,
    [model, prices, scope.provider]
  )
  useEffect(() => {
    if (scope.provider !== 'near-confidential' || !scope.requestedAssetId) return
    const selectionKey = `${scope.scopeKey}:${scope.requestedAssetId}`
    if (appliedAssetSelection.current === selectionKey) return
    const entry = near.entries.find(
      holding =>
        holding.asset.tokenId === scope.requestedAssetId ||
        holding.asset.assetId === scope.requestedAssetId
    )
    const assetId = entry && getConfidentialWalletDetailAssetId(model, entry.asset)
    if (!assetId) return
    appliedAssetSelection.current = selectionKey
    openAssetDetail(assetId, true)
  }, [model, near.entries, openAssetDetail, scope.provider, scope.requestedAssetId, scope.scopeKey])
  const networks = model?.chains.filter(chain => chain.chain.family === 'zcash') ?? []
  const nearSupport = useMemo(
    () => nearConfidentialVaultSupport(directoryTokens),
    [directoryTokens]
  )
  const canSpendNativeZec = resolveCanSpendNativeZec(hasZcashAccount, currentWallet?.keySource)
  const canSwapNativeZec = resolveCanSwapNativeZec({
    account: scope.activeAccount,
    network: scope.currentNetwork,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
    keySource: currentWallet?.keySource
  })

  return {
    model,
    prices,
    pricesLoading,
    near,
    managedAssets,
    group,
    hasNearHoldings: hasNearHoldings(near.entries),
    hasZcashHoldings: hasZcashHoldings(group),
    networks,
    nearSupport,
    providerFiat: resolveProviderFiat(scope.provider, near, group),
    providerLoading: resolveProviderLoading({
      provider: scope.provider,
      nearStatus: near.status,
      status,
      loadingShieldBalances,
      pricesLoading
    }),
    balancesHidden,
    hasZcashAccount,
    canManageNear,
    canSpendNativeZec,
    canSwapNativeZec,
    connecting,
    needsHardwareAuthorization,
    refreshShieldBalances,
    zcashVaultEntry,
    zcashHeight,
    providerAvailable
  }
}

export type ShieldProviderDetailState = ReturnType<typeof useDetail>
