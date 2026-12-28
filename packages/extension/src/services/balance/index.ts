import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import type { PortfolioReadModel } from '@/core/portfolio'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { withTimeout } from '@/lib/async-utils'
import { parseTrustedExtensionRuntimeMessage } from '@/lib/runtime-message-security'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { buildWalletKey, waitForAccountDataHydration } from '@/store/account-data-store'
import type { SyncStateSnapshot } from '@/core/zcash/sync-state'
import { useSettingsStore } from '@/store/settings-store'
import { RetryScheduler } from '@/lib/retry-scheduler'
import { isWalletPageActive, watchWalletActivity } from '@/store/wallet-activity'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types/wallet'
import { bitcoinAddressBalancesClient } from './bitcoin-addresses'
import type { BitcoinAddressBalanceCatalogView } from '@/store/balance/bitcoin-address-view'
import { getRecoveryDelayMs, isPortfolioModelForScope } from '@/core/portfolio/recovery'
import { balanceTransport, ConfidentialBalanceError } from './transport'
import { isBalanceChannel, type BalanceChannel } from '@/core/portfolio/balance-channel'
import {
  applySyncState,
  emptyConfidentialState,
  getPortfolioEntry,
  getZcashBalanceStatus,
  getZcashSyncStatus,
  hasFreshConfidentialBalance,
  mirrorZcashBalance,
  portfolioEntries,
  portfolioSnapshotKey,
  publishBitcoinBalance,
  publishPortfolioSnapshot,
  readZcashBalance,
  scopeIsActive,
  setBalanceReadState,
  setSyncReadState,
  subscribeZcashSyncStatus,
  type ConfidentialBalanceState,
  type PortfolioEntry,
  type PortfolioSnapshotScope
} from '@/store/balance'

const BALANCE_PORT = 'noir:balances'
let reportBalanceDemand: (() => void) | undefined

export interface PortfolioRefreshOptions {
  readonly chainIds?: readonly string[]
  readonly forceDiscovery?: boolean
  readonly refreshConfidential?: boolean
}

interface EntryRuntime {
  readonly focusedChains: Map<() => void, string>
  read?: Promise<PortfolioReadModel | null>
  queuedRead?: Promise<PortfolioReadModel | null>
  readonly refreshes: Map<string, Promise<PortfolioReadModel | null>>
  readonly initialRefreshes: Set<boolean>
  readonly confidentialAutoAttempts: Set<boolean>
  readonly confidentialRefreshes: Map<string, Promise<boolean>>
  latestConfidentialRefresh?: Promise<boolean>
  readonly confidentialRecovery: Map<() => void, boolean>
  bitcoinRead?: Promise<void>
  bitcoinWrite?: Promise<void>
  bitcoinDirty?: boolean
  unsubscribeBitcoinUpdates?: () => void
  unsubscribeUpdates?: () => void
}

const runtimeByEntry = new WeakMap<PortfolioEntry, EntryRuntime>()

function entryRuntime(entry: PortfolioEntry): EntryRuntime {
  let runtime = runtimeByEntry.get(entry)
  if (!runtime) {
    runtime = {
      focusedChains: new Map(),
      refreshes: new Map(),
      initialRefreshes: new Set(),
      confidentialAutoAttempts: new Set(),
      confidentialRefreshes: new Map(),
      confidentialRecovery: new Map()
    }
    runtimeByEntry.set(entry, runtime)
  }
  return runtime
}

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

const balanceReads = new Map<string, Promise<void>>()
const balancePushRevisions = new Map<string, number>()
const syncPushRevisions = new Map<string, number>()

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
        const { scope: currentScope, status } = getZcashBalanceStatus()
        if (currentScope === scope && status !== 'available') setBalanceReadState(scope, 'error')
        return
      }
      mirrorZcashBalance(network, walletId, accountId, snapshot.balance)
      setBalanceReadState(scope, 'available')
    })
    .catch(() => {
      if (!isCurrent()) return
      if (
        (syncPushRevisions.get(walletKey) ?? 0) === syncRevision &&
        getZcashSyncStatus().scope === scope
      )
        setSyncReadState(scope, 'error')
      const { scope: currentScope, status } = getZcashBalanceStatus()
      if (
        (balancePushRevisions.get(scope) ?? 0) === pushRevision &&
        currentScope === scope &&
        status !== 'available'
      )
        setBalanceReadState(scope, 'error')
    })
    .finally(release)
  balanceReads.set(scope, request)
  const unsubscribe = useWalletStore.subscribe(() => {
    if (!isActive()) release()
  })
  if (showLoading || getZcashBalanceStatus().scope !== scope) setBalanceReadState(scope, 'loading')
  if (isCurrent() && (showLoading || getZcashSyncStatus().scope !== scope))
    setSyncReadState(scope, 'loading')
  return request
}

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
      getZcashSyncStatus().scope === scope &&
      getZcashSyncStatus().status === 'error'
    )
  }
  const recovery = new RetryScheduler(async () => {
    if (!needsRecovery()) return false
    await refresh()
    return needsRecovery()
  }, getRecoveryDelayMs)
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

function publish(
  entry: PortfolioEntry,
  snapshot: Parameters<typeof publishPortfolioSnapshot>[1]
): void {
  publishPortfolioSnapshot(entry, snapshot, Boolean(entryRuntime(entry).latestConfidentialRefresh))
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

function publishPortfolioModel(entry: PortfolioEntry, model: PortfolioReadModel): void {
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
      ? [...portfolioEntries.entries()].flatMap(([key, entry]) =>
          entry.listeners.size &&
          !entry.scope.detailAssetId &&
          scopeIsActive(entry) &&
          !hasPortfolioData(entry.snapshot.model)
            ? [key]
            : []
        )
      : []
  const recovery = new RetryScheduler(async () => {
    await Promise.all(
      coldPortfolioKeys().map(async key => {
        await readPortfolioSnapshot(key)
        const entry = portfolioEntries.get(key)
        if (
          entry?.listeners.size &&
          entryRuntime(entry).initialRefreshes.size &&
          !entry.snapshot.model &&
          !entryRuntime(entry).refreshes.size
        ) {
          await refreshPortfolioSnapshot(key, false, {
            refreshConfidential: entryRuntime(entry).initialRefreshes.has(true)
          })
        }
      })
    )
    return coldPortfolioKeys().length > 0
  }, getRecoveryDelayMs)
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
      const active = [...portfolioEntries.values()].filter(scopeIsActive)
      const confidential = active.flatMap(entry => [
        ...entryRuntime(entry).confidentialRecovery.values()
      ])
      port.postMessage({
        visible: isWalletPageActive(),
        focused: active.flatMap(entry =>
          [...new Set(entryRuntime(entry).focusedChains.values())].map(chainId => ({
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
        for (const [key, entry] of portfolioEntries) {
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
  if (
    [...portfolioEntries.values()].some(
      entry => entry.listeners.size || entry.bitcoinListeners.size
    )
  )
    return
  stopWatchingBalances?.()
  stopWatchingBalances = undefined
}

function bitcoinBalanceMatches(
  entry: PortfolioEntry,
  value: BitcoinAddressBalanceCatalogView
): boolean {
  return value.walletId === entry.scope.walletId && value.accountId === entry.scope.accountId
}

function readBitcoinBalance(entry: PortfolioEntry, afterUpdate = false): Promise<void> | undefined {
  if (!scopeIsActive(entry)) return
  const runtime = entryRuntime(entry)
  if (runtime.bitcoinWrite) return runtime.bitcoinWrite
  if (runtime.bitcoinRead) {
    if (afterUpdate) runtime.bitcoinDirty = true
    return runtime.bitcoinRead
  }
  const operation = Promise.resolve()
    .then(async () => {
      do {
        if (runtime.bitcoinRead !== operation || !scopeIsActive(entry)) return
        runtime.bitcoinDirty = false
        const value = await bitcoinAddressBalancesClient.getActiveCatalog().catch(() => undefined)
        if (runtime.bitcoinRead !== operation || !scopeIsActive(entry)) return
        if (
          !runtime.bitcoinDirty &&
          value !== undefined &&
          (!value || bitcoinBalanceMatches(entry, value))
        ) {
          publishBitcoinBalance(entry, value)
        }
      } while (runtime.bitcoinDirty && entry.bitcoinListeners.size > 0)
    })
    .finally(() => {
      if (runtime.bitcoinRead === operation) runtime.bitcoinRead = undefined
    })
  runtime.bitcoinRead = operation
  return operation
}

export function subscribeBitcoinBalance(
  scope: PortfolioSnapshotScope,
  listener: () => void
): () => void {
  if (scope.detailAssetId) return () => {}
  const entry = getPortfolioEntry(portfolioSnapshotKey(scope), scope)
  if (!entry) return () => {}
  const runtime = entryRuntime(entry)
  entry.bitcoinListeners.add(listener)
  runtime.unsubscribeBitcoinUpdates ??= subscribePortfolioUpdates(scope, channel => {
    if (channel === 'bitcoin') return readBitcoinBalance(entry, true)
  })
  stopWatchingBalances ??= watchBalanceVisibility()
  void readBitcoinBalance(entry)
  return () => {
    entry.bitcoinListeners.delete(listener)
    if (entry.bitcoinListeners.size) return
    runtime.unsubscribeBitcoinUpdates?.()
    runtime.unsubscribeBitcoinUpdates = undefined
    stopWatchingIfIdle()
  }
}

export async function setBitcoinBalanceAddressType(
  scope: PortfolioSnapshotScope,
  addressType: BitcoinSupportedAddressType
): Promise<void> {
  const entry = getPortfolioEntry(portfolioSnapshotKey(scope))
  if (!entry || scope.detailAssetId || !scopeIsActive(entry) || entryRuntime(entry).bitcoinWrite)
    throw new Error('Bitcoin account selection unavailable')
  const runtime = entryRuntime(entry)
  runtime.bitcoinRead = undefined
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
  runtime.bitcoinWrite = write
  try {
    await write
  } finally {
    runtime.bitcoinWrite = undefined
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
  const entry = portfolioEntries.get(key)
  if (!entry) return () => {}
  const runtime = entryRuntime(entry)
  entry.listeners.add(listener)
  if (options.focusedChainId) runtime.focusedChains.set(listener, options.focusedChainId)
  runtime.unsubscribeUpdates ??= subscribePortfolioUpdates(entry.scope, () => {
    void readPortfolioSnapshot(key, true)
  })
  if (options.confidentialAuthorize !== undefined) {
    entry.confidentialListeners.add(listener)
    if (options.retryConfidentialInBackground) {
      runtime.confidentialRecovery.set(listener, options.confidentialAuthorize)
    }
  }
  stopWatchingBalances ??= watchBalanceVisibility()
  reportBalanceDemand?.()
  void readPortfolioSnapshot(key).then(() => {
    if (!entry.listeners.has(listener) || !scopeIsActive(entry)) return
    if (options.autoRefresh && !runtime.initialRefreshes.has(options.refreshConfidential)) {
      runtime.initialRefreshes.add(options.refreshConfidential)
      void refreshPortfolioSnapshot(key, false, {
        refreshConfidential: options.refreshConfidential
      })
    }
    const authorize = options.confidentialAuthorize
    if (authorize !== undefined && !runtime.confidentialAutoAttempts.has(authorize)) {
      runtime.confidentialAutoAttempts.add(authorize)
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
      runtime.initialRefreshes.clear()
      runtime.unsubscribeUpdates?.()
      runtime.unsubscribeUpdates = undefined
    }
    if (entry.confidentialListeners.delete(listener) && entry.confidentialListeners.size === 0) {
      runtime.confidentialAutoAttempts.clear()
      if (!entry.snapshot.confidential.connecting) {
        publish(entry, { ...entry.snapshot, confidential: emptyConfidentialState })
      }
    }
    const removedFocus = runtime.focusedChains.delete(listener)
    if (runtime.confidentialRecovery.delete(listener) || removedFocus) reportBalanceDemand?.()
    stopWatchingIfIdle()
  }
}

export function readPortfolioSnapshot(
  key: string,
  afterUpdate = false
): Promise<PortfolioReadModel | null> {
  const entry = portfolioEntries.get(key)
  if (!entry || !scopeIsActive(entry)) return Promise.resolve(null)
  const runtime = entryRuntime(entry)
  if (runtime.read) {
    if (afterUpdate && !runtime.queuedRead) {
      const queuedRead = runtime.read.then(() => {
        if (runtime.queuedRead !== queuedRead) return null
        runtime.queuedRead = undefined
        return readPortfolioSnapshot(key)
      })
      runtime.queuedRead = queuedRead
    }
    return runtime.queuedRead ?? runtime.read
  }
  const isCurrent = (): boolean => runtime.read === operation && scopeIsActive(entry)
  const invalidate = () => {
    if (scopeIsActive(entry) || runtime.read !== operation) return
    runtime.read = undefined
    runtime.queuedRead = undefined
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
      if (runtime.queuedRead) return entry.snapshot.model
      if (isPortfolioModelForScope(model, entry.scope.walletId, entry.scope.accountId)) {
        publishPortfolioModel(entry, model)
        return model
      }
      return null
    })
    .catch(error => {
      if (!isCurrent()) return null
      console.error('[Portfolio] Cache read failed:', error)
      if (runtime.queuedRead) return entry.snapshot.model
      if (!entry.snapshot.model && runtime.refreshes.size === 0) {
        publish(entry, { model: null, status: 'error', settled: true })
      }
      return entry.snapshot.model
    })
    .finally(() => {
      unsubscribeWallet()
      unsubscribeSettings()
      if (runtime.read === operation) runtime.read = undefined
    })
  runtime.read = operation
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
  getPortfolioEntry(key, activeScope)
  return refreshChainBalances(key, true, options)
}

function refreshChainBalances(
  key: string,
  force: boolean,
  options: PortfolioRefreshOptions
): Promise<PortfolioReadModel | null> {
  const entry = portfolioEntries.get(key)
  if (!entry || !scopeIsActive(entry)) return Promise.resolve(null)
  const runtime = entryRuntime(entry)
  const chainIds = [...new Set(options.chainIds)].sort()
  const automatic = !force && !options.forceDiscovery
  if (automatic && !isWalletPageActive()) return Promise.resolve(entry.snapshot.model)
  const requestKey = JSON.stringify([
    automatic,
    !!options.forceDiscovery,
    options.refreshConfidential !== false,
    chainIds
  ])
  const pending = runtime.refreshes.get(requestKey)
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
      if (runtime.read) void readPortfolioSnapshot(key, true)
      return refreshed
    }
    const model = await readPortfolioSnapshot(key, true)
    if (!scopeIsActive(entry)) return null
    return entry.scope.detailAssetId ? model : refreshed
  })
  const operation = run.finally(() => {
    runtime.refreshes.delete(requestKey)
    if (!scopeIsActive(entry)) return
    if (coversAllChains) entry.initialChainBalancesPending = false
    if (!entry.snapshot.model && runtime.refreshes.size === 0 && !runtime.read) {
      publish(entry, { model: null, status: 'error', settled: true })
    } else if (coversAllChains) {
      publish(entry, entry.snapshot)
    }
  })
  runtime.refreshes.set(requestKey, operation)
  return operation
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
  const entry = portfolioEntries.get(key)
  if (!entry || !scopeIsActive(entry)) return Promise.resolve(false)
  const runtime = entryRuntime(entry)
  const requestKey = JSON.stringify([authorize, automatic])
  const pending = runtime.confidentialRefreshes.get(requestKey)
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
      runtime.confidentialRefreshes.delete(requestKey)
      if (runtime.latestConfidentialRefresh !== operation) return
      runtime.latestConfidentialRefresh = undefined
      publish(entry, {
        ...entry.snapshot,
        confidential:
          entry.confidentialListeners.size && scopeIsActive(entry)
            ? { attempted: true, connecting: false, failure }
            : emptyConfidentialState
      })
    })
  runtime.confidentialRefreshes.set(requestKey, operation)
  runtime.latestConfidentialRefresh = operation
  publish(entry, {
    ...entry.snapshot,
    confidential: { attempted: true, connecting: true, failure: null }
  })
  return operation
}
