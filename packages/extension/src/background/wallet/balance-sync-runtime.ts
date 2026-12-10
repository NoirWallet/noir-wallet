import { FOREGROUND_ZCASH_PROBE_PORT } from '@/config/extension'
import { WALLET_CONFIG } from '@/config/wallet'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { fetchZcashChainTip } from '@/infrastructure/chains/zcash/zcash-chain-tip'
import { DedupPromise } from '@/lib/async-utils'
import { hasWalletDb } from '@/lib/indexed-db'
import { DEFAULT_NETWORK, getNetworkConfig, getZcashRpcPoolKey } from '@/lib/runtime-network'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { useAccountDataStore } from '@/store/account-data-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types'
import { credentialSession } from './credentials/credential-session'
import { refreshZcashReceiveConfirmations } from '../transactions/zcash-receive-confirmations'
import { computePassiveSyncDelayMinutes, shouldRequestPeriodicSync } from './passive-sync-policy'
import { syncScheduler, SYNC_KEEPALIVE_ALARM } from './sync-scheduler'

const BALANCE_SYNC_ALARM = 'wallet-balance-sync'
const BALANCE_SYNC_SCHEDULE_STATE_KEY = 'wallet-balance-sync-schedule'

async function ensureBalanceSyncAlarm(probeFailed?: boolean): Promise<void> {
  const stored = await chrome.storage.session.get(BALANCE_SYNC_SCHEDULE_STATE_KEY)
  const previous = Number(stored[BALANCE_SYNC_SCHEDULE_STATE_KEY]?.failureCount ?? 0)
  let failureCount = previous
  if (probeFailed === true) failureCount = Math.min(previous + 1, 8)
  if (probeFailed === false) failureCount = 0
  const periodInMinutes = computePassiveSyncDelayMinutes({
    baseMinutes: WALLET_CONFIG.SYNC.BACKGROUND_POLL_MINUTES,
    maxMinutes: WALLET_CONFIG.SYNC.BACKGROUND_POLL_MAX_BACKOFF_MINUTES,
    failureCount
  })
  if (failureCount !== previous) {
    await chrome.storage.session.set({ [BALANCE_SYNC_SCHEDULE_STATE_KEY]: { failureCount } })
  }
  const existing = await chrome.alarms.get(BALANCE_SYNC_ALARM)
  if (existing?.periodInMinutes !== periodInMinutes) {
    await chrome.alarms.create(BALANCE_SYNC_ALARM, {
      delayInMinutes: periodInMinutes,
      periodInMinutes
    })
  }
}

function routineLagKey(network: Network, walletId: string): string {
  return `zcash-routine-lag:${network}:${walletId}`
}

export function initializeWalletBalanceSync(): void {
  syncScheduler.onPassiveSyncOutcome = (status, network, walletId) => {
    if (status === 'aborted' || status === 'skipped') return
    if (status === 'completed') {
      void chrome.storage.session.remove(routineLagKey(network, walletId)).catch(() => {})
    }
    void ensureBalanceSyncAlarm(status === 'failed').catch(error => {
      console.warn('[Background] Failed to schedule next balance sync after scan:', error)
    })
  }

  ensureBalanceSyncAlarm().catch(error => {
    console.warn('[Background] Failed to schedule balance sync alarm:', error)
  })

  syncScheduler.onRoutineYielded = () => {
    void requestPeriodicBalanceSync().catch(() => {})
  }
}

async function checkOffscreenHealth(): Promise<void> {
  if (!chrome.offscreen?.hasDocument) return
  try {
    const alive = await chrome.offscreen.hasDocument()
    if (!alive) {
      console.warn(
        '%c[Background] Offscreen Document disappeared during sync!',
        'background: #FF4444; color: #fff; font-weight: bold; padding: 4px 8px; border-radius: 4px;'
      )
    }
  } catch (err) {
    console.warn('[Background] Offscreen health check error:', err)
  }
}

const routineTipProbes = new Map<string, DedupPromise<number>>()
let routineTip: { key: string; height: number; observedAt: number } | undefined

async function requestPeriodicBalanceSync(
  homeSignal?: AbortSignal
): Promise<'scheduled' | 'idle' | 'skipped' | 'probe-failed'> {
  if (homeSignal?.aborted || syncScheduler.isRunning() || syncScheduler.isTxPaused())
    return 'skipped'
  await Promise.all([rehydrateWalletStore(), useAccountDataStore.persist.rehydrate()])
  const { currentWalletId, currentNetwork, currentAccountId } = useWalletStore.getState()
  if (!currentWalletId || homeSignal?.aborted) return 'skipped'
  const currentAccount = currentAccountId
    ? useWalletStore.getState().getAccount(currentWalletId, currentAccountId)
    : null
  if (!currentAccount || !isAccountNetworkEnabled(currentAccount, currentNetwork, 'zcash')) {
    return 'skipped'
  }

  const rpcConfig = getNetworkConfig(currentNetwork)
  const rpcPoolKey = getZcashRpcPoolKey(rpcConfig)
  const isCurrent = () => {
    const state = useWalletStore.getState()
    const account = state.getAccount(currentWalletId, currentAccount.id)
    return (
      !homeSignal?.aborted &&
      !syncScheduler.isRunning() &&
      !syncScheduler.isTxPaused() &&
      state.currentNetwork === currentNetwork &&
      state.currentWalletId === currentWalletId &&
      state.currentAccountId === currentAccountId &&
      getZcashRpcPoolKey(getNetworkConfig(currentNetwork)) === rpcPoolKey &&
      !!account &&
      isAccountNetworkEnabled(account, currentNetwork, 'zcash')
    )
  }
  const [hasUnlockSession, snapshot] = await Promise.all([
    credentialSession.hasUnlockSession(),
    hasWalletDb(`${currentNetwork}_${currentWalletId}`)
  ])
  if (!isCurrent() || (!hasUnlockSession && (homeSignal || !snapshot))) return 'skipped'
  const key = `${currentNetwork}:${currentWalletId}:${rpcPoolKey}`
  let networkHeight: number
  try {
    if (
      routineTip?.key === key &&
      Date.now() - routineTip.observedAt < WALLET_CONFIG.SYNC.ROUTINE_TIP_CACHE_MS
    ) {
      networkHeight = routineTip.height
    } else {
      let probe = routineTipProbes.get(key)
      if (!probe) {
        probe = new DedupPromise<number>()
        routineTipProbes.set(key, probe)
      }
      try {
        networkHeight = await probe.run(
          () => fetchZcashChainTip(currentNetwork, rpcConfig),
          height => {
            routineTip = { key, height, observedAt: Date.now() }
          }
        )
      } finally {
        if (routineTipProbes.get(key) === probe) routineTipProbes.delete(key)
      }
    }
  } catch {
    return isCurrent() ? 'probe-failed' : 'skipped'
  }
  if (!isCurrent()) return 'skipped'
  const { currentHeight } = useAccountDataStore
    .getState()
    .getWalletSyncState(currentNetwork, currentWalletId)
  const lagKey = routineLagKey(currentNetwork, currentWalletId)
  const now = Date.now()
  const stored = (await chrome.storage.session.get(lagKey))[lagKey]
  if (!isCurrent()) return 'skipped'
  if (networkHeight <= currentHeight) {
    if (typeof stored === 'number') await chrome.storage.session.remove(lagKey)
    return 'idle'
  }
  const lagObservedAt = typeof stored === 'number' && stored <= now ? stored : now
  if (lagObservedAt !== stored) await chrome.storage.session.set({ [lagKey]: lagObservedAt })
  if (!isCurrent() || (homeSignal && !(await credentialSession.hasUnlockSession())))
    return 'skipped'
  if (
    !shouldRequestPeriodicSync({
      isSchedulerRunning: syncScheduler.isRunning(),
      isWalletLocked: !hasUnlockSession,
      hasPersistedSnapshot: snapshot,
      currentHeight,
      networkHeight,
      lagObservedAt,
      now,
      minBlockGap: WALLET_CONFIG.SYNC.BACKGROUND_MIN_GAP_BLOCKS,
      maxLagMs: WALLET_CONFIG.SYNC.ROUTINE_MAX_LAG_MS
    })
  ) {
    return 'idle'
  }

  return isCurrent() && syncScheduler.requestPassiveSync() ? 'scheduled' : 'skipped'
}

export function handleForegroundZcashProbe(port: chrome.runtime.Port): void {
  if (port.name !== FOREGROUND_ZCASH_PROBE_PORT) return
  if (
    !port.sender ||
    getOwnExtensionSenderContext(port.sender, chrome.runtime.id) !== 'extension-page'
  ) {
    port.disconnect()
    return
  }
  const controller = new AbortController()
  port.onDisconnect.addListener(() => controller.abort())
  void requestPeriodicBalanceSync(controller.signal)
    .catch(() => {})
    .finally(() => port.disconnect())
}

export async function runPeriodicBalanceSync(): Promise<void> {
  refreshActiveZcashReceiveConfirmations()
  const result = await requestPeriodicBalanceSync().catch(error => {
    console.warn('[Background] Periodic balance sync request failed:', error)
    return 'probe-failed' as const
  })
  if (result === 'idle' || result === 'probe-failed') {
    await ensureBalanceSyncAlarm(result === 'probe-failed').catch(error => {
      console.warn('[Background] Failed to schedule next balance sync probe:', error)
    })
  }
}

function refreshActiveZcashReceiveConfirmations(): void {
  const { currentWalletId, currentAccountId } = useWalletStore.getState()
  if (currentWalletId && currentAccountId) {
    void refreshZcashReceiveConfirmations(DEFAULT_NETWORK, currentWalletId, currentAccountId).catch(
      () => {}
    )
  }
}

export function handleWalletBalanceSyncAlarm(name: string): void {
  if (name === BALANCE_SYNC_ALARM) {
    void runPeriodicBalanceSync()
  }
  if (name === SYNC_KEEPALIVE_ALARM) {
    if (syncScheduler.isRunning()) {
      refreshActiveZcashReceiveConfirmations()
      checkOffscreenHealth().catch(err => {
        console.warn('[Background] Offscreen health check failed:', err)
      })
    } else {
      chrome.alarms.clear(SYNC_KEEPALIVE_ALARM)
    }
  }
}
