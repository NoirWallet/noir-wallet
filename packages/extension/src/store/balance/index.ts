import { shouldRefreshPortfolioFromNetwork, type PortfolioReadModel } from '@/core/portfolio'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import {
  getOwnExtensionSenderContext,
  parseTrustedExtensionRuntimeMessage
} from '@/lib/runtime-message-security'
import { useAccountDataStore, type SyncState } from '@/store/account-data-store'
import type { SyncStateSnapshot } from '@/background/sync-scheduler'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types/wallet'
import {
  bitcoinAddressBalancesClient,
  type BitcoinAddressBalanceCatalogView
} from '@/store/balance/bitcoin-addresses'
import { isPortfolioModelForScope } from '@/popup/services/portfolio-presentation'
import {
  getPortfolioRecoveryDelayMs,
  hasPortfolioBalanceRefreshIssue
} from '@/popup/services/portfolio-recovery'
import {
  balanceTransport,
  ConfidentialBalanceError,
  type ConfidentialBalanceErrorCode
} from '@/store/balance/transport'
import { isBalanceChannel, type BalanceChannel } from './updates'

export { BITCOIN_ACCOUNT_TYPE_LABELS, BITCOIN_ACCOUNT_TYPE_ORDER } from './bitcoin-addresses'

const BALANCE_PORT = 'noir:balances'
const CONFIDENTIAL_RECOVERY_DELAY_MS = 30_000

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
  readonly additionalChainIds?: readonly string[]
  readonly forceDiscovery?: boolean
  readonly refreshConfidential?: boolean
}

interface Entry {
  readonly scope: PortfolioSnapshotScope
  snapshot: PortfolioSnapshot
  initialChainBalancesPending?: boolean
  readonly listeners: Set<() => void>
  read?: Promise<PortfolioReadModel | null>
  queuedRead?: Promise<PortfolioReadModel | null>
  readonly refreshes: Map<string, Promise<PortfolioReadModel | null>>
  readonly initialRefreshes: Set<boolean>
  readonly confidentialListeners: Set<() => void>
  readonly confidentialAutoAttempts: Set<boolean>
  readonly confidentialRefreshes: Map<string, Promise<boolean>>
  latestConfidentialRefresh?: Promise<boolean>
  confidentialRecovery?: {
    readonly consumers: Map<() => void, boolean>
    timer?: ReturnType<typeof setTimeout>
  }
  bitcoinBalance: BitcoinAddressBalanceCatalogView | null
  readonly bitcoinListeners: Set<() => void>
  bitcoinRead?: Promise<void>
  bitcoinWrite?: Promise<void>
  bitcoinDirty?: boolean
  unsubscribeBitcoinUpdates?: () => void
  unsubscribeUpdates?: () => void
  recovery?: {
    readonly consumers: Map<() => void, boolean>
    attempt: number
    timer?: ReturnType<typeof setTimeout>
  }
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
  walletId: string,
  accountId: string
): boolean {
  const current = useWalletStore.getState()
  if (
    current.currentNetwork !== network ||
    current.currentWalletId !== walletId ||
    current.currentAccountId !== accountId ||
    snapshot.network !== network ||
    snapshot.walletId !== walletId ||
    (snapshot.accountId !== undefined && snapshot.accountId !== accountId)
  )
    return false
  const patch: Partial<SyncState> = {}
  if (typeof snapshot.isSyncing === 'boolean') patch.isSyncing = snapshot.isSyncing
  if (typeof snapshot.syncProgress === 'number') patch.syncProgress = snapshot.syncProgress
  if (typeof snapshot.currentHeight === 'number') patch.currentHeight = snapshot.currentHeight
  if (typeof snapshot.latestHeight === 'number') patch.latestHeight = snapshot.latestHeight
  if (snapshot.etaMs === null || typeof snapshot.etaMs === 'number') patch.etaMs = snapshot.etaMs
  if (snapshot.syncReason === null || typeof snapshot.syncReason === 'string')
    patch.syncReason = snapshot.syncReason
  if (Object.keys(patch).length === 0) return false
  useAccountDataStore.getState().setWalletSyncStateFor(network, walletId, patch)
  if (typeof snapshot.isSyncing === 'boolean')
    setSyncReadState(`${network}:${walletId}:${accountId}`, 'available')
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
  const existing = balanceReads.get(scope)
  if (existing) return existing
  const pushRevision = balancePushRevisions.get(scope) ?? 0
  const syncRevision = syncPushRevisions.get(scope) ?? 0
  if (showLoading || balanceReadState.scope !== scope) setBalanceReadState(scope, 'loading')
  if (showLoading || syncReadState.scope !== scope) setSyncReadState(scope, 'loading')
  const request = chrome.runtime
    .sendMessage({ type: 'GET_SYNC_STATE', walletId, accountId })
    .then((snapshot: Partial<SyncStateSnapshot>) => {
      const current = useWalletStore.getState()
      if (
        current.currentNetwork !== network ||
        current.currentWalletId !== walletId ||
        current.currentAccountId !== accountId
      )
        return
      if ((syncPushRevisions.get(scope) ?? 0) === syncRevision) {
        if (
          snapshot.accountId !== accountId ||
          typeof snapshot.isSyncing !== 'boolean' ||
          !applySyncState(snapshot, network, walletId, accountId)
        )
          setSyncReadState(scope, 'error')
      }
      if ((balancePushRevisions.get(scope) ?? 0) !== pushRevision) return
      if (
        snapshot.network !== network ||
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
      if ((syncPushRevisions.get(scope) ?? 0) === syncRevision && syncReadState.scope === scope)
        setSyncReadState(scope, 'error')
      if (
        (balancePushRevisions.get(scope) ?? 0) === pushRevision &&
        balanceReadState.scope === scope &&
        balanceReadState.status !== 'available'
      )
        setBalanceReadState(scope, 'error')
    })
    .finally(() => balanceReads.delete(scope))
  balanceReads.set(scope, request)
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
    const scope = `${network}:${walletId}:${accountId}`
    if (message.accountId !== undefined && message.accountId !== accountId) return
    applySyncState(message, network, walletId, accountId)
    if (typeof message.isSyncing === 'boolean')
      syncPushRevisions.set(scope, (syncPushRevisions.get(scope) ?? 0) + 1)
    if (message.balance) applyBalance(message)
  }

  chrome.runtime.onMessage.addListener(listener)
  const scope = `${network}:${walletId}:${accountId}`
  if (readZcashBalance(network, walletId, accountId)) {
    setBalanceReadState(scope, 'available')
  }
  const refresh = () => requestZcashBalance(network, walletId, accountId)
  refreshWatchedZcashBalance = refresh
  stopWatchingBalances ??= watchBalanceVisibility()
  void refresh()
  return () => {
    cancelled = true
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
      : {
          ...emptySnapshot,
          status: 'loading',
          settled: false,
          initialChainBalancesPending: true
        },
    listeners: new Set(),
    refreshes: new Map(),
    initialRefreshes: new Set(),
    confidentialListeners: new Set(),
    confidentialAutoAttempts: new Set(),
    confidentialRefreshes: new Map(),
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
    confidential: entry.snapshot.confidential,
    ...data,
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
  scheduleBalanceRecovery(entry)
  scheduleConfidentialRecovery(entry)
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

function scheduleConfidentialRecovery(entry: Entry): void {
  const recovery = entry.confidentialRecovery
  if (!recovery || typeof document === 'undefined') return
  const { model, confidential } = entry.snapshot
  const failure = confidential.failure?.code
  const authorize =
    failure === 'authorization_required' && [...recovery.consumers.values()].includes(true)
  const retryable =
    failure === 'balance_unavailable' ||
    authorize ||
    (!failure && model?.confidential?.freshness === 'stale')
  if (
    !retryable ||
    !confidential.attempted ||
    entry.latestConfidentialRefresh ||
    hasFreshConfidentialBalance(model) ||
    !scopeIsActive(entry) ||
    document.visibilityState !== 'visible'
  ) {
    clearTimeout(recovery.timer)
    recovery.timer = undefined
    return
  }
  if (recovery.timer) return
  recovery.timer = setTimeout(() => {
    recovery.timer = undefined
    if (!scopeIsActive(entry) || document.visibilityState !== 'visible') return
    void refreshConfidentialSnapshot(portfolioSnapshotKey(entry.scope), {
      authorize,
      automatic: true,
      quiet: true
    })
  }, CONFIDENTIAL_RECOVERY_DELAY_MS)
}

export function needsPortfolioBalanceRecovery(
  model: PortfolioReadModel | null,
  status: PortfolioSnapshot['status']
): boolean {
  return (
    status === 'error' ||
    (model !== null &&
      hasPortfolioBalanceRefreshIssue(model.chains) &&
      shouldRefreshPortfolioFromNetwork(model))
  )
}

function scheduleBalanceRecovery(entry: Entry): void {
  const recovery = entry.recovery
  if (!recovery || typeof document === 'undefined') return
  const { model, status, initialChainBalancesPending } = entry.snapshot
  const needsRecovery = !initialChainBalancesPending && needsPortfolioBalanceRecovery(model, status)
  const canRecover = scopeIsActive(entry) && document.visibilityState === 'visible'
  if (!canRecover || status === 'loading' || entry.refreshes.size > 0 || !needsRecovery) {
    clearTimeout(recovery.timer)
    recovery.timer = undefined
    if (!needsRecovery && status !== 'loading') recovery.attempt = 0
    return
  }
  if (recovery.timer) return
  recovery.timer = setTimeout(() => {
    recovery.timer = undefined
    if (entry.refreshes.size || !scopeIsActive(entry) || document.visibilityState !== 'visible')
      return
    recovery.attempt++
    void refreshPortfolioSnapshot(portfolioSnapshotKey(entry.scope), false, {
      refreshConfidential: [...recovery.consumers.values()].includes(true)
    }).then(() => scheduleBalanceRecovery(entry))
  }, getPortfolioRecoveryDelayMs(recovery.attempt))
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
  const scheduleReconnect = () => {
    if (!watching || reconnect || document.visibilityState !== 'visible') return
    reconnect = setTimeout(() => {
      reconnect = undefined
      if (document.visibilityState === 'visible') connect()
    }, 1_000)
  }
  const reportVisibility = () => {
    for (const entry of entries.values()) {
      scheduleBalanceRecovery(entry)
      scheduleConfidentialRecovery(entry)
    }
    if (!port) {
      scheduleReconnect()
      return
    }
    try {
      port.postMessage(document.visibilityState === 'visible')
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
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', reportVisibility)
    connect()
  }
  return () => {
    watching = false
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', reportVisibility)
    }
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
    refreshConfidential: boolean
    confidentialAuthorize?: boolean
    retryConfidentialInBackground?: boolean
  }
): () => void {
  const entry = entries.get(key)
  if (!entry) return () => {}
  entry.listeners.add(listener)
  if (options.autoRefresh && !entry.scope.detailAssetId) {
    const recovery = (entry.recovery ??= { consumers: new Map(), attempt: 0 })
    recovery.consumers.set(listener, options.refreshConfidential)
  }
  entry.unsubscribeUpdates ??= subscribePortfolioUpdates(entry.scope, () => {
    void readPortfolioSnapshot(key, true)
  })
  if (options.confidentialAuthorize !== undefined) {
    entry.confidentialListeners.add(listener)
    if (options.retryConfidentialInBackground) {
      const recovery = (entry.confidentialRecovery ??= { consumers: new Map() })
      recovery.consumers.set(listener, options.confidentialAuthorize)
    }
  }
  stopWatchingBalances ??= watchBalanceVisibility()
  scheduleBalanceRecovery(entry)
  scheduleConfidentialRecovery(entry)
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
    if (entry.recovery?.consumers.delete(listener) && entry.recovery.consumers.size === 0) {
      clearTimeout(entry.recovery.timer)
      entry.recovery = undefined
    }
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
    if (entry.confidentialRecovery?.consumers.delete(listener)) {
      clearTimeout(entry.confidentialRecovery.timer)
      entry.confidentialRecovery.timer = undefined
      if (!entry.confidentialRecovery.consumers.size) entry.confidentialRecovery = undefined
      else scheduleConfidentialRecovery(entry)
    }
    stopWatchingIfIdle()
  }
}

export function getPortfolioSnapshot(
  key: string,
  scope?: PortfolioSnapshotScope
): PortfolioSnapshot {
  return getEntry(key, scope)?.snapshot ?? emptySnapshot
}

export function readPortfolioSnapshot(
  key: string,
  afterUpdate = false
): Promise<PortfolioReadModel | null> {
  const entry = entries.get(key)
  if (!entry || !scopeIsActive(entry)) return Promise.resolve(null)
  if (entry.read) {
    if (afterUpdate) {
      entry.queuedRead ??= entry.read.then(() => {
        entry.queuedRead = undefined
        return readPortfolioSnapshot(key)
      })
    }
    return entry.queuedRead ?? entry.read
  }
  const operation: Promise<PortfolioReadModel | null> = balanceTransport
    .getPortfolio('read', {
      expectedWalletId: entry.scope.walletId,
      expectedAccountId: entry.scope.accountId,
      detailAssetId: entry.scope.detailAssetId
    })
    .then(model => {
      if (!scopeIsActive(entry)) return null
      if (entry.queuedRead) return entry.snapshot.model
      if (isPortfolioModelForScope(model, entry.scope.walletId, entry.scope.accountId)) {
        publish(entry, { model, status: 'ready', settled: true })
        return model
      }
      if (!entry.snapshot.model && entry.refreshes.size === 0) {
        publish(entry, { model: null, status: 'ready', settled: true })
      }
      return null
    })
    .catch(() => {
      if (!scopeIsActive(entry)) return null
      if (entry.queuedRead) return entry.snapshot.model
      if (!entry.snapshot.model && entry.refreshes.size === 0) {
        publish(entry, { model: null, status: 'error', settled: true })
      }
      return entry.snapshot.model
    })
    .finally(() => {
      if (entry.read === operation) entry.read = undefined
    })
  entry.read = operation
  return operation
}

export function refreshPortfolioSnapshot(
  key: string,
  force = false,
  options: PortfolioRefreshOptions = {}
): Promise<boolean> {
  return refreshChainBalances(key, force, options).then(Boolean, () => false)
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
  const chainIds = [
    ...new Set([...(options.chainIds ?? []), ...(options.additionalChainIds ?? [])])
  ].sort()
  const automatic = !force && !options.forceDiscovery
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
    if (!entry.snapshot.model) {
      publish(entry, { ...entry.snapshot, status: 'loading', settled: false })
    }
    const refreshed = await balanceTransport.getPortfolio('refresh', {
      expectedWalletId: entry.scope.walletId,
      expectedAccountId: entry.scope.accountId,
      automatic,
      chainIds: coversAllChains ? undefined : chainIds,
      forceDiscovery: options.forceDiscovery,
      refreshConfidential: options.refreshConfidential,
      waitForTokenDiscovery:
        coversAllChains && entry.initialChainBalancesPending === true && !entry.scope.detailAssetId
    })
    if (!scopeIsActive(entry)) return null
    if (!isPortfolioModelForScope(refreshed, entry.scope.walletId, entry.scope.accountId)) {
      throw new Error('Portfolio response does not match the active Account')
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
    scheduleBalanceRecovery(entry)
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
    automatic = false,
    quiet = false
  }: {
    readonly authorize: boolean
    readonly automatic?: boolean
    readonly quiet?: boolean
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
      failure = {
        message: error instanceof Error ? error.message : 'Shield balance unavailable',
        code:
          error instanceof ConfidentialBalanceError ? error.balanceErrorCode : 'balance_unavailable'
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
  if (quiet) scheduleConfidentialRecovery(entry)
  else {
    publish(entry, {
      ...entry.snapshot,
      confidential: { attempted: true, connecting: true, failure: null }
    })
  }
  return operation
}
