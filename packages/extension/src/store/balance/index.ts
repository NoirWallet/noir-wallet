import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import type { PortfolioReadModel } from '@/core/portfolio'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { withTimeout } from '@/lib/async-utils'
import { parseTrustedExtensionRuntimeMessage } from '@/lib/runtime-message-security'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import {
  buildWalletKey,
  useAccountDataStore,
  waitForAccountDataHydration,
  type SyncState
} from '@/store/account-data-store'
import type { SyncStateSnapshot } from '@/core/zcash/sync-state'
import { useSettingsStore } from '@/store/settings-store'
import { VisibleRecovery } from '@/store/visible-recovery'
import { isWalletPageActive, watchWalletActivity } from '@/store/wallet-activity'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types/wallet'
import {
  bitcoinAddressBalancesClient,
  type BitcoinAddressBalanceCatalogView
} from '@/store/balance/bitcoin-addresses'
import { isPortfolioModelForScope } from '@/core/portfolio/recovery'
import {
  balanceTransport,
  ConfidentialBalanceError,
  type ConfidentialBalanceErrorCode
} from '@/store/balance/transport'
import { isBalanceChannel, type BalanceChannel } from './updates'

export { BITCOIN_ACCOUNT_TYPE_LABELS, BITCOIN_ACCOUNT_TYPE_ORDER } from './bitcoin-addresses'

const BALANCE_PORT = 'noir:balances'
let reportBalanceDemand: (() => void) | undefined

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

interface ConfidentialBalanceState {
  readonly attempted: boolean
  readonly connecting: boolean
  readonly failure: Readonly<{ message: string; code: ConfidentialBalanceErrorCode }> | null
}

export interface PortfolioRefreshOptions {
  readonly chainIds?: readonly string[]
  readonly forceDiscovery?: boolean
  readonly refreshConfidential?: boolean
}

interface Entry {
  readonly scope: PortfolioSnapshotScope
  snapshot: PortfolioSnapshot
  initialChainBalancesPending?: boolean
  readonly listeners: Set<() => void>
  readonly focusedChains: Map<() => void, string>
  read?: Promise<PortfolioReadModel | null>
  queuedRead?: Promise<PortfolioReadModel | null>
  readonly refreshes: Map<string, Promise<PortfolioReadModel | null>>
  readonly initialRefreshes: Set<boolean>
  readonly confidentialListeners: Set<() => void>
  readonly confidentialAutoAttempts: Set<boolean>
  readonly confidentialRefreshes: Map<string, Promise<boolean>>
  latestConfidentialRefresh?: Promise<boolean>
  readonly confidentialRecovery: Map<() => void, boolean>
  bitcoinBalance: BitcoinAddressBalanceCatalogView | null
  readonly bitcoinListeners: Set<() => void>
  bitcoinRead?: Promise<void>
  bitcoinWrite?: Promise<void>
  bitcoinDirty?: boolean
  unsubscribeBitcoinUpdates?: () => void
  unsubscribeUpdates?: () => void
}

const emptyConfidentialState: ConfidentialBalanceState = Object.freeze({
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
const entries = new Map<string, Entry>()
type PortfolioUpdateListener = (channel: BalanceChannel) => void | Promise<void>
const portfolioUpdateListeners = new Map<
  string,
  {
    readonly listeners: Set<PortfolioUpdateListener>
    epoch: number
    readonly revisions: Map<BalanceChannel, number>
  }
>()
let stopWatchingBalances: (() => void) | undefined
let refreshWatchedZcashBalance: (() => Promise<void>) | undefined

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

export function readActiveZcashBalance() {
  return useAccountDataStore.getState().getCurrentBalance()
}

function mirrorZcashBalance(...args: Parameters<AccountData['setBalanceFor']>) {
  useAccountDataStore.getState().setBalanceFor(...args)
}

type BalanceReadStatus = 'loading' | 'available' | 'error'
let balanceReadState: Readonly<{ scope: string; status: BalanceReadStatus }> = {
  scope: '',
  status: 'loading'
}
const balanceReadListeners = new Set<() => void>()
const balanceReads = new Map<string, Promise<void>>()
const balancePushRevisions = new Map<string, number>()
const syncPushRevisions = new Map<string, number>()
let syncReadState: Readonly<{ scope: string; status: BalanceReadStatus }> = {
  scope: '',
  status: 'loading'
}
const syncReadListeners = new Set<() => void>()

function setSyncReadState(scope: string, status: BalanceReadStatus): void {
  if (syncReadState.scope === scope && syncReadState.status === status) return
  syncReadState = { scope, status }
  syncReadListeners.forEach(listener => listener())
}

function applySyncState(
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

function setBalanceReadState(scope: string, status: BalanceReadStatus): void {
  if (balanceReadState.scope === scope && balanceReadState.status === status) return
  balanceReadState = { scope, status }
  balanceReadListeners.forEach(listener => listener())
}

export function retryZcashBalanceRead(
  network: Network,
  walletId: string,
  accountId: string
): Promise<void> {
  return requestZcashBalance(network, walletId, accountId, true)
}

function requestZcashBalance(
  network: Network,
  walletId: string,
  accountId: string,
  showLoading = false
): Promise<void> {
  const scope = `${network}:${walletId}:${accountId}`
  const isActive = () => {
    const current = useWalletStore.getState()
    return (
      current.currentNetwork === network &&
      current.currentWalletId === walletId &&
      current.currentAccountId === accountId
    )
  }
  if (!isActive()) return Promise.resolve()
  const existing = balanceReads.get(scope)
  if (existing) return existing
  const pushRevision = balancePushRevisions.get(scope) ?? 0
  const walletKey = buildWalletKey(network, walletId)
  const syncRevision = syncPushRevisions.get(walletKey) ?? 0
  const isCurrent = (): boolean => balanceReads.get(scope) === request && isActive()
  const release = () => {
    unsubscribe()
    if (balanceReads.get(scope) === request) balanceReads.delete(scope)
  }
  const request = waitForAccountDataHydration()
    .then(() => {
      if (!isCurrent()) return undefined
      return withTimeout<Partial<SyncStateSnapshot> | undefined>(
        chrome.runtime.sendMessage({ type: 'GET_SYNC_STATE', walletId, accountId }),
        DEFAULT_REQUEST_TIMEOUT_MS,
        'Zcash sync state read'
      )
    })
    .then(snapshot => {
      if (!isCurrent()) return
      if ((syncPushRevisions.get(walletKey) ?? 0) === syncRevision) {
        const matchesAccount =
          snapshot?.network === network &&
          snapshot.walletId === walletId &&
          snapshot.accountId === accountId
        const available =
          matchesAccount &&
          (snapshot.syncEnabled === false || applySyncState(snapshot, network, walletId))
        setSyncReadState(scope, available ? 'available' : 'error')
      } else setSyncReadState(scope, 'available')
      if (!isCurrent() || (balancePushRevisions.get(scope) ?? 0) !== pushRevision) return
      if (
        snapshot?.network !== network ||
        snapshot.walletId !== walletId ||
        snapshot.accountId !== accountId ||
        !snapshot.balance
      ) {
        if (balanceReadState.scope === scope && balanceReadState.status !== 'available')
          setBalanceReadState(scope, 'error')
        return
      }
      mirrorZcashBalance(network, walletId, accountId, snapshot.balance)
      setBalanceReadState(scope, 'available')
    })
    .catch(() => {
      if (!isCurrent()) return
      if ((syncPushRevisions.get(walletKey) ?? 0) === syncRevision && syncReadState.scope === scope)
        setSyncReadState(scope, 'error')
      if (
        (balancePushRevisions.get(scope) ?? 0) === pushRevision &&
        balanceReadState.scope === scope &&
        balanceReadState.status !== 'available'
      )
        setBalanceReadState(scope, 'error')
    })
    .finally(release)
  balanceReads.set(scope, request)
  const unsubscribe = useWalletStore.subscribe(() => {
    if (!isActive()) release()
  })
  if (showLoading || balanceReadState.scope !== scope) setBalanceReadState(scope, 'loading')
  if (isCurrent() && (showLoading || syncReadState.scope !== scope))
    setSyncReadState(scope, 'loading')
  return request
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

export function watchZcashSyncProgress(): () => void {
  let cancelled = false
  const listener = (
    message: Partial<SyncStateSnapshot> & { type?: string },
    sender: chrome.runtime.MessageSender
  ) => {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
    const { network, walletId, accountId } = message
    if (message.type !== 'SYNC_PROGRESS' || !network || !walletId || accountId !== undefined) return
    void waitForAccountDataHydration()
      .then(() => {
        if (cancelled) return
        const current = useWalletStore.getState()
        if (current.currentNetwork !== network || !current.getWallet(walletId)) return
        if (!applySyncState(message, network, walletId)) return
        const walletKey = buildWalletKey(network, walletId)
        syncPushRevisions.set(walletKey, (syncPushRevisions.get(walletKey) ?? 0) + 1)
        if (current.currentWalletId === walletId && current.currentAccountId)
          setSyncReadState(`${network}:${walletId}:${current.currentAccountId}`, 'available')
      })
      .catch(() => {})
  }
  chrome.runtime.onMessage.addListener(listener)
  return () => {
    cancelled = true
    chrome.runtime.onMessage.removeListener(listener)
  }
}

export function watchZcashBalance(network: Network, walletId: string, accountId: string) {
  let cancelled = false
  const applyBalance = (snapshot: Partial<SyncStateSnapshot>) => {
    const current = useWalletStore.getState()
    if (
      cancelled ||
      current.currentNetwork !== network ||
      current.currentWalletId !== walletId ||
      current.currentAccountId !== accountId ||
      snapshot.walletId !== walletId ||
      snapshot.accountId !== accountId ||
      !snapshot.balance
    ) {
      return
    }
    const scope = `${network}:${walletId}:${accountId}`
    balancePushRevisions.set(scope, (balancePushRevisions.get(scope) ?? 0) + 1)
    mirrorZcashBalance(network, walletId, accountId, snapshot.balance)
    setBalanceReadState(scope, 'available')
  }
  const listener = (
    message: Partial<SyncStateSnapshot> & { type?: string },
    sender: chrome.runtime.MessageSender
  ) => {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
    if (message.type !== 'SYNC_PROGRESS' || message.walletId !== walletId) return
    if (message.network !== network) return
    if (message.accountId === accountId && message.balance) {
      void waitForAccountDataHydration()
        .then(() => applyBalance(message))
        .catch(() => {})
    }
  }

  chrome.runtime.onMessage.addListener(listener)
  const scope = `${network}:${walletId}:${accountId}`
  if (readZcashBalance(network, walletId, accountId)) {
    setBalanceReadState(scope, 'available')
  }
  const refresh = () => requestZcashBalance(network, walletId, accountId)
  const needsRecovery = () => {
    const current = useWalletStore.getState()
    return (
      !cancelled &&
      typeof document !== 'undefined' &&
      isWalletPageActive() &&
      current.currentNetwork === network &&
      current.currentWalletId === walletId &&
      current.currentAccountId === accountId &&
      syncReadState.scope === scope &&
      syncReadState.status === 'error'
    )
  }
  const recovery = new VisibleRecovery(async () => {
    if (!needsRecovery()) return false
    await refresh()
    return needsRecovery()
  })
  const updateRecovery = () => {
    if (needsRecovery()) recovery.schedule()
    else recovery.reset()
  }
  const stopWatchingSyncStatus = subscribeZcashSyncStatus(updateRecovery)
  const stopWatchingActivity =
    typeof document !== 'undefined' ? watchWalletActivity(updateRecovery) : undefined
  refreshWatchedZcashBalance = refresh
  stopWatchingBalances ??= watchBalanceVisibility()
  updateRecovery()
  void refresh()
  return () => {
    cancelled = true
    stopWatchingSyncStatus()
    stopWatchingActivity?.()
    recovery.reset()
    chrome.runtime.onMessage.removeListener(listener)
    if (refreshWatchedZcashBalance === refresh) refreshWatchedZcashBalance = undefined
    stopWatchingIfIdle()
  }
}

export function portfolioSnapshotKey(scope: PortfolioSnapshotScope): string {
  const account = [scope.network, scope.walletId, scope.accountId, scope.endpointRuntimeKey]
  return JSON.stringify(scope.detailAssetId ? [...account, scope.detailAssetId] : account)
}

function getEntry(key: string, scope?: PortfolioSnapshotScope): Entry | undefined {
  const existing = entries.get(key)
  if (existing || !scope) return existing
  const sharedSnapshot = scope.detailAssetId
    ? entries.get(portfolioSnapshotKey({ ...scope, detailAssetId: undefined }))?.snapshot
    : undefined
  if (scope.detailAssetId) {
    for (const [entryKey, entry] of entries) {
      if (entry.scope.detailAssetId && entry.listeners.size === 0) entries.delete(entryKey)
    }
  }
  const entry: Entry = {
    scope,
    snapshot: sharedSnapshot?.model?.assets.some(row => row.asset.id === scope.detailAssetId)
      ? { ...sharedSnapshot, confidential: emptyConfidentialState }
      : loadingSnapshot,
    listeners: new Set(),
    focusedChains: new Map(),
    refreshes: new Map(),
    initialRefreshes: new Set(),
    confidentialListeners: new Set(),
    confidentialAutoAttempts: new Set(),
    confidentialRefreshes: new Map(),
    confidentialRecovery: new Map(),
    bitcoinBalance: null,
    bitcoinListeners: new Set()
  }
  entries.set(key, entry)
  return entry
}

function publish(
  entry: Entry,
  data: Omit<PortfolioSnapshot, 'initialChainBalancesPending' | 'confidential'> & {
    confidential?: ConfidentialBalanceState
  }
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
      !entry.latestConfidentialRefresh &&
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

function scopeIsActive(entry: Entry): boolean {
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

function hasPortfolioData(model: PortfolioReadModel | null): boolean {
  return Boolean(
    model &&
    (model.status === 'ready' ||
      model.status === 'empty' ||
      model.assets.length ||
      model.confidential?.assets.length)
  )
}

function publishPortfolioModel(entry: Entry, model: PortfolioReadModel): void {
  const hasData = hasPortfolioData(model)
  if (!hasData && hasPortfolioData(entry.snapshot.model)) return
  const status = hasData ? 'ready' : model.status === 'error' ? 'error' : 'loading'
  publish(entry, { model, status, settled: status !== 'loading' })
}

function onPortfolioUpdated(message: unknown, sender: chrome.runtime.MessageSender): void {
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
  if (
    typeof message !== 'object' ||
    !message ||
    (message as { type?: unknown }).type !== 'PORTFOLIO_UPDATED'
  )
    return
  let update: ReturnType<typeof parseTrustedExtensionRuntimeMessage>
  try {
    update = parseTrustedExtensionRuntimeMessage(message)
  } catch {
    return
  }
  const { network, walletId, accountId, channel, epoch, revision } = update
  if (!isBalanceChannel(channel) || typeof epoch !== 'number' || typeof revision !== 'number')
    return
  const subscription = portfolioUpdateListeners.get(JSON.stringify([network, walletId, accountId]))
  if (!subscription || subscription.epoch > epoch) return
  if (subscription.epoch !== epoch) {
    subscription.epoch = epoch
    subscription.revisions.clear()
  }
  if ((subscription.revisions.get(channel) ?? 0) >= revision) return
  subscription.revisions.set(channel, revision)
  const { listeners } = subscription
  listeners.forEach(listener => {
    void Promise.resolve()
      .then(() => {
        if (listeners.has(listener)) return listener(channel)
      })
      .catch(() => {})
  })
}

export function subscribePortfolioUpdates(
  scope: Pick<PortfolioSnapshotScope, 'network' | 'walletId' | 'accountId'>,
  listener: PortfolioUpdateListener
): () => void {
  const key = JSON.stringify([scope.network, scope.walletId, scope.accountId])
  const subscription = portfolioUpdateListeners.get(key) ?? {
    listeners: new Set<PortfolioUpdateListener>(),
    epoch: -1,
    revisions: new Map<BalanceChannel, number>()
  }
  const { listeners } = subscription
  if (portfolioUpdateListeners.size === 0) chrome.runtime.onMessage.addListener(onPortfolioUpdated)
  portfolioUpdateListeners.set(key, subscription)
  listeners.add(listener)
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return
    portfolioUpdateListeners.delete(key)
    if (portfolioUpdateListeners.size === 0)
      chrome.runtime.onMessage.removeListener(onPortfolioUpdated)
  }
}

function watchBalanceVisibility(): () => void {
  let port: chrome.runtime.Port | undefined
  let reconnect: ReturnType<typeof setTimeout> | undefined
  let connected = false
  let watching = true
  const coldPortfolioKeys = () =>
    watching && isWalletPageActive()
      ? [...entries.entries()].flatMap(([key, entry]) =>
          entry.listeners.size &&
          !entry.scope.detailAssetId &&
          scopeIsActive(entry) &&
          !hasPortfolioData(entry.snapshot.model)
            ? [key]
            : []
        )
      : []
  const recovery = new VisibleRecovery(async () => {
    await Promise.all(
      coldPortfolioKeys().map(async key => {
        await readPortfolioSnapshot(key)
        const entry = entries.get(key)
        if (
          entry?.listeners.size &&
          entry.initialRefreshes.size &&
          !entry.snapshot.model &&
          !entry.refreshes.size
        ) {
          await refreshPortfolioSnapshot(key, false, {
            refreshConfidential: entry.initialRefreshes.has(true)
          })
        }
      })
    )
    return coldPortfolioKeys().length > 0
  })
  const scheduleReconnect = () => {
    if (!watching || reconnect || !isWalletPageActive()) return
    reconnect = setTimeout(() => {
      reconnect = undefined
      if (isWalletPageActive()) connect()
    }, 1_000)
  }
  const reportVisibility = () => {
    if (coldPortfolioKeys().length > 0) recovery.schedule()
    else recovery.reset()
    if (!port) {
      scheduleReconnect()
      return
    }
    try {
      const active = [...entries.values()].filter(scopeIsActive)
      const confidential = active.flatMap(entry => [...entry.confidentialRecovery.values()])
      port.postMessage({
        visible: isWalletPageActive(),
        focused: active.flatMap(entry =>
          [...new Set(entry.focusedChains.values())].map(chainId => ({
            walletId: entry.scope.walletId,
            accountId: entry.scope.accountId,
            chainId
          }))
        ),
        confidential:
          confidential.length && active[0]
            ? {
                walletId: active[0].scope.walletId,
                accountId: active[0].scope.accountId,
                authorize: confidential.includes(true)
              }
            : null
      })
    } catch {
      const disconnected = port
      port = undefined
      disconnected.disconnect()
      scheduleReconnect()
    }
  }
  const connect = () => {
    try {
      const connection = chrome.runtime.connect({ name: BALANCE_PORT })
      port = connection
      connection.onDisconnect.addListener(() => {
        void chrome.runtime.lastError
        if (port !== connection) return
        port = undefined
        scheduleReconnect()
      })
      reportVisibility()
      if (connected && port) {
        void refreshWatchedZcashBalance?.()
        for (const [key, entry] of entries) {
          if (entry.listeners.size > 0) void readPortfolioSnapshot(key, true)
          if (entry.bitcoinListeners.size > 0) void readBitcoinBalance(entry, true)
        }
      }
      connected = true
    } catch {
      scheduleReconnect()
    }
  }
  let unsubscribe: (() => void) | undefined
  if (typeof document !== 'undefined') {
    reportBalanceDemand = reportVisibility
    unsubscribe = watchWalletActivity(reportVisibility)
    connect()
  }
  return () => {
    watching = false
    recovery.reset()
    reportBalanceDemand = undefined
    unsubscribe?.()
    clearTimeout(reconnect)
    port?.disconnect()
    port = undefined
  }
}

function stopWatchingIfIdle(): void {
  if (refreshWatchedZcashBalance) return
  if ([...entries.values()].some(entry => entry.listeners.size || entry.bitcoinListeners.size))
    return
  stopWatchingBalances?.()
  stopWatchingBalances = undefined
}

function bitcoinBalanceMatches(entry: Entry, value: BitcoinAddressBalanceCatalogView): boolean {
  return value.walletId === entry.scope.walletId && value.accountId === entry.scope.accountId
}

function publishBitcoinBalance(entry: Entry, value: BitcoinAddressBalanceCatalogView | null): void {
  if (entry.bitcoinBalance === value) return
  entry.bitcoinBalance = value
  entry.bitcoinListeners.forEach(listener => listener())
}

function readBitcoinBalance(entry: Entry, afterUpdate = false): Promise<void> | undefined {
  if (!scopeIsActive(entry)) return
  if (entry.bitcoinWrite) return entry.bitcoinWrite
  if (entry.bitcoinRead) {
    if (afterUpdate) entry.bitcoinDirty = true
    return entry.bitcoinRead
  }
  const operation = Promise.resolve()
    .then(async () => {
      do {
        if (entry.bitcoinRead !== operation || !scopeIsActive(entry)) return
        entry.bitcoinDirty = false
        const value = await bitcoinAddressBalancesClient.getActiveCatalog().catch(() => undefined)
        if (entry.bitcoinRead !== operation || !scopeIsActive(entry)) return
        if (
          !entry.bitcoinDirty &&
          value !== undefined &&
          (!value || bitcoinBalanceMatches(entry, value))
        ) {
          publishBitcoinBalance(entry, value)
        }
      } while (entry.bitcoinDirty && entry.bitcoinListeners.size > 0)
    })
    .finally(() => {
      if (entry.bitcoinRead === operation) entry.bitcoinRead = undefined
    })
  entry.bitcoinRead = operation
  return operation
}

export function getBitcoinBalance(
  scope: PortfolioSnapshotScope
): BitcoinAddressBalanceCatalogView | null {
  if (scope.detailAssetId) return null
  const entry = getEntry(portfolioSnapshotKey(scope), scope)
  return entry && scopeIsActive(entry) ? entry.bitcoinBalance : null
}

export function subscribeBitcoinBalance(
  scope: PortfolioSnapshotScope,
  listener: () => void
): () => void {
  if (scope.detailAssetId) return () => {}
  const entry = getEntry(portfolioSnapshotKey(scope), scope)
  if (!entry) return () => {}
  entry.bitcoinListeners.add(listener)
  entry.unsubscribeBitcoinUpdates ??= subscribePortfolioUpdates(scope, channel => {
    if (channel === 'bitcoin') return readBitcoinBalance(entry, true)
  })
  stopWatchingBalances ??= watchBalanceVisibility()
  void readBitcoinBalance(entry)
  return () => {
    entry.bitcoinListeners.delete(listener)
    if (entry.bitcoinListeners.size) return
    entry.unsubscribeBitcoinUpdates?.()
    entry.unsubscribeBitcoinUpdates = undefined
    stopWatchingIfIdle()
  }
}

export async function setBitcoinBalanceAddressType(
  scope: PortfolioSnapshotScope,
  addressType: BitcoinSupportedAddressType
): Promise<void> {
  const entry = getEntry(portfolioSnapshotKey(scope))
  if (!entry || scope.detailAssetId || !scopeIsActive(entry) || entry.bitcoinWrite)
    throw new Error('Bitcoin account selection unavailable')
  entry.bitcoinRead = undefined
  const write = (async () => {
    const value = await bitcoinAddressBalancesClient.setActiveAddressType({
      walletId: scope.walletId,
      accountId: scope.accountId,
      addressType
    })
    if (!scopeIsActive(entry) || !bitcoinBalanceMatches(entry, value))
      throw new Error('Bitcoin account changed')
    publishBitcoinBalance(entry, value)
  })()
  entry.bitcoinWrite = write
  try {
    await write
  } finally {
    entry.bitcoinWrite = undefined
    if (entry.bitcoinListeners.size > 0) void readBitcoinBalance(entry)
  }
}

export function subscribePortfolioSnapshot(
  key: string,
  listener: () => void,
  options: {
    autoRefresh: boolean
    focusedChainId?: string
    refreshConfidential: boolean
    confidentialAuthorize?: boolean
    retryConfidentialInBackground?: boolean
  }
): () => void {
  const entry = entries.get(key)
  if (!entry) return () => {}
  entry.listeners.add(listener)
  if (options.focusedChainId) entry.focusedChains.set(listener, options.focusedChainId)
  entry.unsubscribeUpdates ??= subscribePortfolioUpdates(entry.scope, () => {
    void readPortfolioSnapshot(key, true)
  })
  if (options.confidentialAuthorize !== undefined) {
    entry.confidentialListeners.add(listener)
    if (options.retryConfidentialInBackground) {
      entry.confidentialRecovery.set(listener, options.confidentialAuthorize)
    }
  }
  stopWatchingBalances ??= watchBalanceVisibility()
  reportBalanceDemand?.()
  void readPortfolioSnapshot(key).then(() => {
    if (!entry.listeners.has(listener) || !scopeIsActive(entry)) return
    if (options.autoRefresh && !entry.initialRefreshes.has(options.refreshConfidential)) {
      entry.initialRefreshes.add(options.refreshConfidential)
      void refreshPortfolioSnapshot(key, false, {
        refreshConfidential: options.refreshConfidential
      })
    }
    const authorize = options.confidentialAuthorize
    if (authorize !== undefined && !entry.confidentialAutoAttempts.has(authorize)) {
      entry.confidentialAutoAttempts.add(authorize)
      if (hasFreshConfidentialBalance(entry.snapshot.model)) {
        publish(entry, {
          ...entry.snapshot,
          confidential: { ...entry.snapshot.confidential, attempted: true }
        })
      } else {
        void refreshConfidentialSnapshot(key, { authorize, automatic: true })
      }
    }
  })
  return () => {
    entry.listeners.delete(listener)
    if (entry.listeners.size === 0) {
      entry.initialRefreshes.clear()
      entry.unsubscribeUpdates?.()
      entry.unsubscribeUpdates = undefined
    }
    if (entry.confidentialListeners.delete(listener) && entry.confidentialListeners.size === 0) {
      entry.confidentialAutoAttempts.clear()
      if (!entry.snapshot.confidential.connecting) {
        publish(entry, { ...entry.snapshot, confidential: emptyConfidentialState })
      }
    }
    const removedFocus = entry.focusedChains.delete(listener)
    if (entry.confidentialRecovery.delete(listener) || removedFocus) reportBalanceDemand?.()
    stopWatchingIfIdle()
  }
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
  return entries.get(key)?.snapshot ?? loadingSnapshot
}

export function getPortfolioSnapshot(
  key: string,
  scope?: PortfolioSnapshotScope
): PortfolioSnapshot {
  if (scope && key !== portfolioSnapshotKey(scope)) return emptySnapshot
  const entry = getEntry(key, scope)
  return entry ? (scopeIsActive(entry) ? entry.snapshot : loadingSnapshot) : emptySnapshot
}

export function readPortfolioSnapshot(
  key: string,
  afterUpdate = false
): Promise<PortfolioReadModel | null> {
  const entry = entries.get(key)
  if (!entry || !scopeIsActive(entry)) return Promise.resolve(null)
  if (entry.read) {
    if (afterUpdate && !entry.queuedRead) {
      const queuedRead = entry.read.then(() => {
        if (entry.queuedRead !== queuedRead) return null
        entry.queuedRead = undefined
        return readPortfolioSnapshot(key)
      })
      entry.queuedRead = queuedRead
    }
    return entry.queuedRead ?? entry.read
  }
  const isCurrent = (): boolean => entry.read === operation && scopeIsActive(entry)
  const invalidate = () => {
    if (scopeIsActive(entry) || entry.read !== operation) return
    entry.read = undefined
    entry.queuedRead = undefined
    unsubscribeWallet()
    unsubscribeSettings()
  }
  const operation: Promise<PortfolioReadModel | null> = withTimeout(
    balanceTransport.getPortfolio('read', {
      expectedWalletId: entry.scope.walletId,
      expectedAccountId: entry.scope.accountId,
      detailAssetId: entry.scope.detailAssetId
    }),
    DEFAULT_REQUEST_TIMEOUT_MS,
    'Portfolio read'
  )
    .then(model => {
      if (!isCurrent()) return null
      if (entry.queuedRead) return entry.snapshot.model
      if (isPortfolioModelForScope(model, entry.scope.walletId, entry.scope.accountId)) {
        publishPortfolioModel(entry, model)
        return model
      }
      return null
    })
    .catch(error => {
      if (!isCurrent()) return null
      console.error('[Portfolio] Cache read failed:', error)
      if (entry.queuedRead) return entry.snapshot.model
      if (!entry.snapshot.model && entry.refreshes.size === 0) {
        publish(entry, { model: null, status: 'error', settled: true })
      }
      return entry.snapshot.model
    })
    .finally(() => {
      unsubscribeWallet()
      unsubscribeSettings()
      if (entry.read === operation) entry.read = undefined
    })
  entry.read = operation
  const unsubscribeWallet = useWalletStore.subscribe(invalidate)
  const unsubscribeSettings = useSettingsStore.subscribe(invalidate)
  return operation
}

export function refreshPortfolioSnapshot(
  key: string,
  force = false,
  options: PortfolioRefreshOptions = {}
): Promise<boolean> {
  return refreshChainBalances(key, force, options).then(Boolean, error => {
    console.error('[Portfolio] Refresh failed:', error)
    return false
  })
}

export function refreshPortfolioForActiveAccount(
  scope: Pick<PortfolioSnapshotScope, 'walletId' | 'accountId'>,
  options: PortfolioRefreshOptions
): Promise<PortfolioReadModel | null> {
  const activeScope = {
    ...scope,
    network: useWalletStore.getState().currentNetwork,
    endpointRuntimeKey: getChainEndpointRuntimeKey(
      useSettingsStore.getState().chainEndpointSettings
    )
  }
  const key = portfolioSnapshotKey(activeScope)
  getEntry(key, activeScope)
  return refreshChainBalances(key, true, options)
}

function refreshChainBalances(
  key: string,
  force: boolean,
  options: PortfolioRefreshOptions
): Promise<PortfolioReadModel | null> {
  const entry = entries.get(key)
  if (!entry || !scopeIsActive(entry)) return Promise.resolve(null)
  const chainIds = [...new Set(options.chainIds)].sort()
  const automatic = !force && !options.forceDiscovery
  if (automatic && !isWalletPageActive()) return Promise.resolve(entry.snapshot.model)
  const requestKey = JSON.stringify([
    automatic,
    !!options.forceDiscovery,
    options.refreshConfidential !== false,
    chainIds
  ])
  const pending = entry.refreshes.get(requestKey)
  if (pending) return pending
  const coversAllChains = chainIds.length === 0
  const run = Promise.resolve().then(async () => {
    if (!scopeIsActive(entry)) return null
    const previous = entry.snapshot.model
    if (!previous && (!automatic || entry.snapshot.status !== 'error')) {
      publish(entry, { ...entry.snapshot, status: 'loading', settled: false })
    }
    const refreshed = await withTimeout(
      balanceTransport.getPortfolio('refresh', {
        expectedWalletId: entry.scope.walletId,
        expectedAccountId: entry.scope.accountId,
        automatic,
        chainIds: coversAllChains ? undefined : chainIds,
        forceDiscovery: options.forceDiscovery,
        refreshConfidential: options.refreshConfidential,
        waitForTokenDiscovery:
          coversAllChains &&
          entry.initialChainBalancesPending === true &&
          !entry.scope.detailAssetId
      }),
      DEFAULT_REQUEST_TIMEOUT_MS,
      'Portfolio refresh'
    )
    if (!scopeIsActive(entry)) return null
    if (!isPortfolioModelForScope(refreshed, entry.scope.walletId, entry.scope.accountId)) {
      throw new Error('Portfolio response does not match the active Account')
    }
    if (
      !entry.scope.detailAssetId &&
      (entry.snapshot.model === previous || !hasPortfolioData(entry.snapshot.model))
    ) {
      publishPortfolioModel(entry, refreshed)
      if (entry.read) void readPortfolioSnapshot(key, true)
      return refreshed
    }
    const model = await readPortfolioSnapshot(key, true)
    if (!scopeIsActive(entry)) return null
    return entry.scope.detailAssetId ? model : refreshed
  })
  const operation = run.finally(() => {
    entry.refreshes.delete(requestKey)
    if (!scopeIsActive(entry)) return
    if (coversAllChains) entry.initialChainBalancesPending = false
    if (!entry.snapshot.model && entry.refreshes.size === 0 && !entry.read) {
      publish(entry, { model: null, status: 'error', settled: true })
    } else if (coversAllChains) {
      publish(entry, entry.snapshot)
    }
  })
  entry.refreshes.set(requestKey, operation)
  return operation
}

function hasFreshConfidentialBalance(model: PortfolioReadModel | null): boolean {
  return model?.confidential?.status === 'ready' && model.confidential.freshness === 'fresh'
}

export function refreshConfidentialSnapshot(
  key: string,
  {
    authorize,
    automatic = false
  }: {
    readonly authorize: boolean
    readonly automatic?: boolean
  }
): Promise<boolean> {
  const entry = entries.get(key)
  if (!entry || !scopeIsActive(entry)) return Promise.resolve(false)
  const requestKey = JSON.stringify([authorize, automatic])
  const pending = entry.confidentialRefreshes.get(requestKey)
  if (pending) return pending

  let failure: ConfidentialBalanceState['failure'] = null
  const operation = Promise.resolve()
    .then(async () => {
      if (!scopeIsActive(entry)) return false
      const refreshed = await balanceTransport.getPortfolio('refresh', {
        channel: 'confidential',
        expectedWalletId: entry.scope.walletId,
        expectedAccountId: entry.scope.accountId,
        authorize,
        automatic
      })
      if (!scopeIsActive(entry)) return false
      if (
        refreshed &&
        !isPortfolioModelForScope(refreshed, entry.scope.walletId, entry.scope.accountId)
      ) {
        throw new ConfidentialBalanceError('Shield balance unavailable', 'account_unavailable')
      }
      let model = await readPortfolioSnapshot(key, true)
      if (scopeIsActive(entry) && !hasFreshConfidentialBalance(model)) {
        model = await readPortfolioSnapshot(key, true)
      }
      if (!scopeIsActive(entry)) return false
      if (!hasFreshConfidentialBalance(model)) {
        throw new ConfidentialBalanceError('Shield balance unavailable', 'balance_unavailable')
      }
      return true
    })
    .catch((error: unknown) => {
      const code =
        error instanceof ConfidentialBalanceError ? error.balanceErrorCode : 'balance_unavailable'
      failure = {
        code,
        message:
          code === 'authorization_required'
            ? 'Connect your Shield account to load balances.'
            : code === 'access_key_unavailable'
              ? error instanceof ConfidentialBalanceError && error.message
                ? error.message
                : 'The active Account has no usable full-access NEAR key'
              : code === 'account_unavailable'
                ? 'Unable to access your Shield account.'
                : 'Unable to load Shield balances.'
      }
      return false
    })
    .finally(() => {
      entry.confidentialRefreshes.delete(requestKey)
      if (entry.latestConfidentialRefresh !== operation) return
      entry.latestConfidentialRefresh = undefined
      publish(entry, {
        ...entry.snapshot,
        confidential:
          entry.confidentialListeners.size && scopeIsActive(entry)
            ? { attempted: true, connecting: false, failure }
            : emptyConfidentialState
      })
    })
  entry.confidentialRefreshes.set(requestKey, operation)
  entry.latestConfidentialRefresh = operation
  publish(entry, {
    ...entry.snapshot,
    confidential: { attempted: true, connecting: true, failure: null }
  })
  return operation
}
