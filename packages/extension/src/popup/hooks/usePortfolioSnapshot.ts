import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { getBonsaiReceiveAddress } from '@/core/zcash/account-addresses'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types'
import type { AccountAddresses, KeySource, ZcashBalance } from '@/types/wallet'
import { isBonsaiEnabled, subscribeRpcRegistry } from '@/infrastructure/chains/rpc-endpoints'
import { getFundingSourceOptions } from '@/core/wallet/funding-source'
import {
  getBitcoinBalance,
  getPortfolioSnapshot,
  getZcashBalanceStatus,
  getZcashSyncStatus,
  portfolioSnapshotKey,
  readPortfolioSnapshot,
  readZcashBalance,
  readZcashBalances,
  refreshConfidentialSnapshot,
  refreshPortfolioSnapshot,
  setBitcoinBalanceAddressType,
  subscribeBitcoinBalance,
  subscribePortfolioSnapshot,
  subscribeZcashBalances,
  subscribeZcashBalanceStatus,
  subscribeZcashSyncStatus,
  type PortfolioRefreshOptions
} from '@/store/balance'

export function useZcashBalances() {
  return useSyncExternalStore(subscribeZcashBalances, readZcashBalances)
}

export function useBonsaiEnabled(network: Network) {
  return useSyncExternalStore(subscribeRpcRegistry, () => isBonsaiEnabled(network))
}

export function useZcashReceivingWallets(network: Network) {
  const enabled = useBonsaiEnabled(network)
  return useWalletStore(state => (enabled ? state.wallets : undefined))
}

export function useBonsaiAddress(walletId: string | null, accountId: string | null) {
  const network = useWalletStore(state => state.currentNetwork)
  const wallets = useZcashReceivingWallets(network)
  return getBonsaiReceiveAddress(
    wallets?.find(wallet => wallet.id === walletId),
    accountId,
    network
  )
}

export function useZcashFundingOptions(
  balance: ZcashBalance | null,
  addresses: Partial<AccountAddresses> | undefined,
  keySource: KeySource | undefined,
  network: Network,
  includeBonsai = true
) {
  const enabled = useBonsaiEnabled(network)
  return useMemo(
    () => getFundingSourceOptions(balance, addresses ?? {}, keySource, includeBonsai && enabled),
    [balance, addresses, keySource, includeBonsai, enabled]
  )
}

export function useZcashBalance(
  network: Network,
  walletId: string | null,
  accountId: string | null
) {
  const getSnapshot = useCallback(
    () => (walletId && accountId ? readZcashBalance(network, walletId, accountId) : null),
    [network, walletId, accountId]
  )
  return useSyncExternalStore(subscribeZcashBalances, getSnapshot)
}

export function useActiveZcashBalance() {
  const network = useWalletStore(state => state.currentNetwork)
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  return useZcashBalance(network, walletId, accountId)
}

export function useZcashBalanceReadStatus(
  network: Network,
  walletId: string | null,
  accountId: string | null
) {
  const state = useSyncExternalStore(subscribeZcashBalanceStatus, getZcashBalanceStatus)
  return state.scope === `${network}:${walletId ?? ''}:${accountId ?? ''}`
    ? state.status
    : 'loading'
}

export function useZcashSyncReadStatus(
  network: Network,
  walletId: string | null,
  accountId: string | null
) {
  const state = useSyncExternalStore(subscribeZcashSyncStatus, getZcashSyncStatus)
  return state.scope === `${network}:${walletId ?? ''}:${accountId ?? ''}`
    ? state.status
    : 'loading'
}

export function useZcashManualResyncRequired(
  network: Network,
  walletId: string | null,
  accountId: string | null
) {
  const state = useSyncExternalStore(subscribeZcashSyncStatus, getZcashSyncStatus)
  return (
    state.scope === `${network}:${walletId ?? ''}:${accountId ?? ''}` && state.manualResyncRequired
  )
}

export function useBitcoinBalanceCatalog(walletId: string | null, accountId: string | null) {
  const network = useWalletStore(state => state.currentNetwork)
  const endpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const scope = useMemo(
    () => (walletId && accountId ? { network, walletId, accountId, endpointRuntimeKey } : null),
    [network, walletId, accountId, endpointRuntimeKey]
  )
  const subscribe = useCallback(
    (listener: () => void) => (scope ? subscribeBitcoinBalance(scope, listener) : () => {}),
    [scope]
  )
  const getSnapshot = useCallback(() => (scope ? getBitcoinBalance(scope) : null), [scope])
  const catalog = useSyncExternalStore(subscribe, getSnapshot)
  const setActiveAddressType = useCallback(
    async (addressType: BitcoinSupportedAddressType) => {
      if (!scope) throw new Error('Bitcoin account selection unavailable')
      await setBitcoinBalanceAddressType(scope, addressType)
    },
    [scope]
  )
  return { catalog, setActiveAddressType }
}

export function usePortfolioSnapshot(
  walletId: string | null,
  accountId: string | null,
  options: {
    readonly enabled?: boolean
    readonly autoRefresh?: boolean
    readonly refreshConfidential?: boolean
    readonly confidentialAuthorize?: boolean
    readonly retryConfidentialInBackground?: boolean
    readonly detailAssetId?: string
  } = {}
) {
  const network = useWalletStore(state => state.currentNetwork)
  const endpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const enabled = options.enabled !== false && Boolean(walletId && accountId)
  const autoRefresh = options.autoRefresh !== false
  const refreshConfidential = options.refreshConfidential !== false
  const confidentialAuthorize = options.confidentialAuthorize
  const retryConfidentialInBackground = options.retryConfidentialInBackground
  const scope =
    enabled && walletId && accountId
      ? { network, walletId, accountId, endpointRuntimeKey, detailAssetId: options.detailAssetId }
      : null
  const key = scope ? portfolioSnapshotKey(scope) : ''
  const subscribe = useCallback(
    (listener: () => void) =>
      subscribePortfolioSnapshot(key, listener, {
        autoRefresh,
        refreshConfidential,
        confidentialAuthorize,
        retryConfidentialInBackground
      }),
    [key, autoRefresh, refreshConfidential, confidentialAuthorize, retryConfidentialInBackground]
  )
  const getSnapshot = useCallback(() => getPortfolioSnapshot(key, scope ?? undefined), [key])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const readLatest = useCallback(() => readPortfolioSnapshot(key), [key])
  const refreshShield = useCallback(
    (options: Parameters<typeof refreshConfidentialSnapshot>[1]) =>
      refreshConfidentialSnapshot(key, options),
    [key]
  )
  const refresh = useCallback(
    (force = false, refreshOptions: Omit<PortfolioRefreshOptions, 'refreshConfidential'> = {}) =>
      refreshPortfolioSnapshot(key, force, { ...refreshOptions, refreshConfidential }),
    [key, refreshConfidential]
  )

  return { ...snapshot, scopeKey: key, refresh, refreshShield, readLatest }
}
