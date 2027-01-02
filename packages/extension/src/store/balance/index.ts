import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { ConfidentialBalanceErrorCode } from '@/core/portfolio/confidential-balances'
import type { SyncStateSnapshot } from '@/core/zcash/sync-state'
import type { Network } from '@/types/wallet'
import { useAccountDataStore, type SyncState } from '@/store/account-data-store'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import type { BitcoinAddressBalanceCatalogView } from './bitcoin-address-view'

export { BITCOIN_ACCOUNT_TYPE_LABELS, BITCOIN_ACCOUNT_TYPE_ORDER } from './bitcoin-address-view'

export interface PortfolioSnapshotScope {
  readonly network: Network
  readonly walletId: string
  readonly accountId: string
  readonly endpointRuntimeKey: string
  readonly detailAssetId?: string
}

export interface PortfolioSnapshot {
  readonly model: PortfolioReadModel | null
  readonly status: 'loading' | 'ready' | 'error'
  readonly settled: boolean
  readonly initialChainBalancesPending: boolean
  readonly confidential: ConfidentialBalanceState
}

export interface ConfidentialBalanceState {
  readonly attempted: boolean
  readonly connecting: boolean
  readonly failure: Readonly<{ message: string; code: ConfidentialBalanceErrorCode }> | null
}

export interface PortfolioEntry {
  readonly scope: PortfolioSnapshotScope
  snapshot: PortfolioSnapshot
  initialChainBalancesPending?: boolean
  readonly listeners: Set<() => void>
  readonly confidentialListeners: Set<() => void>
  bitcoinBalance: BitcoinAddressBalanceCatalogView | null
  readonly bitcoinListeners: Set<() => void>
}

export const emptyConfidentialState: ConfidentialBalanceState = Object.freeze({
  attempted: false,
  connecting: false,
  failure: null
})
const emptySnapshot: PortfolioSnapshot = Object.freeze({
  model: null,
  status: 'ready',
  settled: true,
  initialChainBalancesPending: false,
  confidential: emptyConfidentialState
})
const loadingSnapshot: PortfolioSnapshot = Object.freeze({
  ...emptySnapshot,
  status: 'loading',
  settled: false,
  initialChainBalancesPending: true
})
export const portfolioEntries = new Map<string, PortfolioEntry>()

type AccountData = ReturnType<typeof useAccountDataStore.getState>

export const readZcashBalances = () => useAccountDataStore.getState().balances

export function subscribeZcashBalances(listener: () => void): () => void {
  return useAccountDataStore.subscribe((current, previous) => {
    if (current.balances !== previous.balances) listener()
  })
}

export function readZcashBalance(network: Network, walletId: string, accountId: string) {
  return useAccountDataStore.getState().getBalance(network, walletId, accountId)
}

export function mirrorZcashBalance(...args: Parameters<AccountData['setBalanceFor']>) {
  useAccountDataStore.getState().setBalanceFor(...args)
}

type BalanceReadStatus = 'loading' | 'available' | 'error'
let balanceReadState: Readonly<{ scope: string; status: BalanceReadStatus }> = {
  scope: '',
  status: 'loading'
}
const balanceReadListeners = new Set<() => void>()
let syncReadState: Readonly<{ scope: string; status: BalanceReadStatus }> = {
  scope: '',
  status: 'loading'
}
const syncReadListeners = new Set<() => void>()

export function setSyncReadState(scope: string, status: BalanceReadStatus): void {
  if (syncReadState.scope === scope && syncReadState.status === status) return
  syncReadState = { scope, status }
  syncReadListeners.forEach(listener => listener())
}

export function applySyncState(
  snapshot: Partial<SyncStateSnapshot>,
  network: Network,
  walletId: string
): boolean {
  if (
    snapshot.network !== network ||
    snapshot.walletId !== walletId ||
    typeof snapshot.isSyncing !== 'boolean'
  )
    return false
  const patch: Partial<SyncState> = { isSyncing: snapshot.isSyncing }
  if (typeof snapshot.syncProgress === 'number') patch.syncProgress = snapshot.syncProgress
  if (typeof snapshot.currentHeight === 'number') patch.currentHeight = snapshot.currentHeight
  if (snapshot.lastPersistedHeight === null) patch.lastPersistedHeight = undefined
  else if (
    typeof snapshot.lastPersistedHeight === 'number' &&
    Number.isSafeInteger(snapshot.lastPersistedHeight) &&
    snapshot.lastPersistedHeight > 0
  )
    patch.lastPersistedHeight = snapshot.lastPersistedHeight
  if (typeof snapshot.latestHeight === 'number') patch.latestHeight = snapshot.latestHeight
  if (snapshot.etaMs === null || typeof snapshot.etaMs === 'number') patch.etaMs = snapshot.etaMs
  if (snapshot.syncReason === null || typeof snapshot.syncReason === 'string')
    patch.syncReason = snapshot.syncReason
  useAccountDataStore.getState().setWalletSyncStateFor(network, walletId, patch)
  return true
}

export function setBalanceReadState(scope: string, status: BalanceReadStatus): void {
  if (balanceReadState.scope === scope && balanceReadState.status === status) return
  balanceReadState = { scope, status }
  balanceReadListeners.forEach(listener => listener())
}

export function subscribeZcashBalanceStatus(listener: () => void): () => void {
  balanceReadListeners.add(listener)
  return () => balanceReadListeners.delete(listener)
}

export function subscribeZcashSyncStatus(listener: () => void): () => void {
  syncReadListeners.add(listener)
  return () => syncReadListeners.delete(listener)
}

export const getZcashBalanceStatus = () => balanceReadState
export const getZcashSyncStatus = () => syncReadState

export function portfolioSnapshotKey(scope: PortfolioSnapshotScope): string {
  const account = [scope.network, scope.walletId, scope.accountId, scope.endpointRuntimeKey]
  return JSON.stringify(scope.detailAssetId ? [...account, scope.detailAssetId] : account)
}

export function getPortfolioEntry(
  key: string,
  scope?: PortfolioSnapshotScope
): PortfolioEntry | undefined {
  const existing = portfolioEntries.get(key)
  if (existing || !scope) return existing
  const sharedSnapshot = scope.detailAssetId
    ? portfolioEntries.get(portfolioSnapshotKey({ ...scope, detailAssetId: undefined }))?.snapshot
    : undefined
  if (scope.detailAssetId) {
    for (const [entryKey, entry] of portfolioEntries) {
      if (entry.scope.detailAssetId && entry.listeners.size === 0) portfolioEntries.delete(entryKey)
    }
  }
  const entry: PortfolioEntry = {
    scope,
    snapshot: sharedSnapshot?.model?.assets.some(row => row.asset.id === scope.detailAssetId)
      ? { ...sharedSnapshot, confidential: emptyConfidentialState }
      : loadingSnapshot,
    listeners: new Set(),
    confidentialListeners: new Set(),
    bitcoinBalance: null,
    bitcoinListeners: new Set()
  }
  portfolioEntries.set(key, entry)
  return entry
}

export function publishPortfolioSnapshot(
  entry: PortfolioEntry,
  data: Omit<PortfolioSnapshot, 'initialChainBalancesPending' | 'confidential'> & {
    confidential?: ConfidentialBalanceState
  },
  refreshingConfidential: boolean
): void {
  if (entry.initialChainBalancesPending === undefined && data.model) {
    entry.initialChainBalancesPending = data.model.chains.some(
      chain => chain.chain.family !== 'zcash' && chain.status === 'loading'
    )
  }
  const initialChainBalancesPending = entry.initialChainBalancesPending ?? true
  const snapshot = {
    ...data,
    confidential:
      !refreshingConfidential &&
      entry.snapshot.confidential.failure &&
      hasFreshConfidentialBalance(data.model)
        ? { attempted: true, connecting: false, failure: null }
        : (data.confidential ?? entry.snapshot.confidential),
    initialChainBalancesPending
  }
  if (
    entry.snapshot.model === snapshot.model &&
    entry.snapshot.status === snapshot.status &&
    entry.snapshot.settled === snapshot.settled &&
    entry.snapshot.confidential === snapshot.confidential &&
    entry.snapshot.initialChainBalancesPending === initialChainBalancesPending
  )
    return
  entry.snapshot = snapshot
  entry.listeners.forEach(listener => listener())
}

export function scopeIsActive(entry: PortfolioEntry): boolean {
  const wallet = useWalletStore.getState()
  const hasActiveAccount = wallet.currentWalletId !== null || wallet.currentAccountId !== null
  return (
    wallet.currentNetwork === entry.scope.network &&
    (!hasActiveAccount ||
      (wallet.currentWalletId === entry.scope.walletId &&
        wallet.currentAccountId === entry.scope.accountId)) &&
    getChainEndpointRuntimeKey(useSettingsStore.getState().chainEndpointSettings) ===
      entry.scope.endpointRuntimeKey
  )
}

export function hasFreshConfidentialBalance(model: PortfolioReadModel | null): boolean {
  return model?.confidential?.status === 'ready' && model.confidential.freshness === 'fresh'
}

export function publishBitcoinBalance(
  entry: PortfolioEntry,
  value: BitcoinAddressBalanceCatalogView | null
): void {
  if (entry.bitcoinBalance === value) return
  entry.bitcoinBalance = value
  entry.bitcoinListeners.forEach(listener => listener())
}

export function getBitcoinBalance(
  scope: PortfolioSnapshotScope
): BitcoinAddressBalanceCatalogView | null {
  if (scope.detailAssetId) return null
  const entry = getPortfolioEntry(portfolioSnapshotKey(scope), scope)
  return entry && scopeIsActive(entry) ? entry.bitcoinBalance : null
}

export function getPortfolioSwitchPreview(walletId: string, accountId: string): PortfolioSnapshot {
  const key = portfolioSnapshotKey({
    network: useWalletStore.getState().currentNetwork,
    walletId,
    accountId,
    endpointRuntimeKey: getChainEndpointRuntimeKey(
      useSettingsStore.getState().chainEndpointSettings
    )
  })
  return portfolioEntries.get(key)?.snapshot ?? loadingSnapshot
}

export function getPortfolioSnapshot(
  key: string,
  scope?: PortfolioSnapshotScope
): PortfolioSnapshot {
  if (scope && key !== portfolioSnapshotKey(scope)) return emptySnapshot
  const entry = getPortfolioEntry(key, scope)
  return entry ? (scopeIsActive(entry) ? entry.snapshot : loadingSnapshot) : emptySnapshot
}
