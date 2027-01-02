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
import { buildShieldProviderGroups } from '@/services/shield/vault-balances'
import { nearConfidentialVaultSupport } from '@/services/shield/vault-display-icons'
import { resolveShieldZcashVaultEntry } from '@/services/shield/zcash-entry'
import { canManageNearShield } from '@/services/shield/providers/near-confidential'
import { shieldProviders, supportsShieldOperation } from '@/services/shield/provider-registry'
import type { ShieldVault } from '@/services/shield/provider-types'
import { hasNearHoldings, hasGroupHoldings } from '../utils/holdings'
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
  const canManageNear = canManageNearShield(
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
  const group = useMemo(
    () =>
      model && scope.provider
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
  const networks =
    model?.chains.filter(
      ({ chain }) => scope.provider && shieldProviders[scope.provider].matchesChain(chain)
    ) ?? []
  const nearSupport = useMemo(
    () => nearConfidentialVaultSupport(directoryTokens),
    [directoryTokens]
  )
  const vault: ShieldVault | null = scope.provider
    ? shieldProviders[scope.provider].vault({
        account: scope.activeAccount,
        network: scope.currentNetwork,
        enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
        keySource: currentWallet?.keySource,
        facts: nearMessageKey,
        near,
        zcash: zcashVaultEntry,
        groupFiat: group?.fiat ?? null,
        directory: nearSupport.networks,
        loading: status === 'loading',
        loadingShieldBalances,
        pricesLoading
      })
    : null

  return {
    model,
    prices,
    pricesLoading,
    near,
    managedAssets,
    group,
    hasNearHoldings: hasNearHoldings(near.entries),
    hasGroupHoldings: hasGroupHoldings(group),
    networks,
    nearSupport,
    providerFiat: vault?.fiat,
    providerLoading: vault?.loading,
    balancesHidden,
    hasZcashAccount,
    actions:
      vault?.actions.filter(
        action => scope.provider && supportsShieldOperation(scope.provider, action)
      ) ?? [],
    connecting,
    needsHardwareAuthorization,
    refreshShieldBalances,
    zcashVaultEntry,
    zcashHeight,
    providerAvailable: vault?.available ?? false
  }
}

export type ShieldProviderDetailState = ReturnType<typeof useDetail>
