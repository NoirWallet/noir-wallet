import { WALLET_CONFIG } from '@/config/wallet'
import { SecureStorage } from '@/infrastructure/keyring/secure-storage'
import {
  SETTINGS_STORAGE_KEY,
  resolvePersistedAutoLockMs
} from '@/infrastructure/persistence/wallet-settings-storage'
import { backgroundState } from '../bootstrap/runtime-state'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { AutoLockCoordinator, WALLET_AUTO_LOCK_ALARM } from './auto-lock'
import { credentialSession } from './credential-session'
import {
  beginWalletLockQuiesce,
  completeWalletLock,
  enqueueWalletSessionTransition
} from './session-transitions'

const readAutoLockDuration = async () => {
  const settings = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  return resolvePersistedAutoLockMs(
    settings[SETTINGS_STORAGE_KEY],
    WALLET_CONFIG.SECURITY.AUTO_LOCK.DEFAULT_MS,
    WALLET_CONFIG.SECURITY.AUTO_LOCK.OPTIONS.map(option => option.value)
  )
}

export function createAutoLockCoordinator(): AutoLockCoordinator {
  return new AutoLockCoordinator({
    readLastActivityTime: () => SecureStorage.getLastActivityTime(),
    readAutoLockMs: readAutoLockDuration,
    hasUnlockSession: () => credentialSession.hasUnlockSession(),
    hasUnlockedRuntime: () =>
      !backgroundZcashWalletRuntime.isLocked() || backgroundState.walletLockCleanupPending,
    lockOrphanedRuntime: () =>
      enqueueWalletSessionTransition(async () => {
        // Check again after that transition to avoid locking a completed unlock.
        if (await credentialSession.hasUnlockSession()) return 'active' as const
        if (!backgroundZcashWalletRuntime.isLocked() || backgroundState.walletLockCleanupPending) {
          await completeWalletLock(beginWalletLockQuiesce())
        }
        return 'locked' as const
      }),
    lock: () =>
      enqueueWalletSessionTransition(async () => {
        const [hasSession, lastActivityTime, autoLockMs] = await Promise.all([
          credentialSession.hasUnlockSession(),
          SecureStorage.getLastActivityTime(),
          readAutoLockDuration()
        ])
        if (
          hasSession &&
          (autoLockMs === 0 ||
            (lastActivityTime !== null && lastActivityTime + autoLockMs > Date.now()))
        ) {
          return 'active' as const
        }
        if (
          hasSession ||
          !backgroundZcashWalletRuntime.isLocked() ||
          backgroundState.walletLockCleanupPending
        ) {
          await completeWalletLock(beginWalletLockQuiesce())
        }
        return 'locked' as const
      }),
    scheduleAlarm: async when => {
      await chrome.alarms.create(WALLET_AUTO_LOCK_ALARM, { when })
    },
    clearAlarm: async () => {
      await chrome.alarms.clear(WALLET_AUTO_LOCK_ALARM)
    }
  })
}
