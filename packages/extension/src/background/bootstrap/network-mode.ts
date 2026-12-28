import type { Network } from '@/types'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { backgroundState } from './runtime-state'
import { prepareSoftwareWalletNetworkMetadata } from '../wallet/software-network-metadata'
import { NETWORK_MODE_RESTART_ALARM, confidentialFundingStore } from './context'
import { cancelDeviceInteractions } from './device-interactions'
import { performWalletLockState } from '../wallet/session-transitions'
import { credentialSession } from '../wallet/credential-session'
import { useWalletStore, flushWalletStore } from '@/store/wallet-store'
import {
  SETTINGS_STORAGE_KEY,
  updatePersistedWalletSettings,
  withWalletSettingsLock
} from '@/infrastructure/persistence/wallet-settings-storage'
import { selectProjectedAccountForNetworkSwitch } from '../account/account-switch'
import { pendingRequestsManager } from '../surface/pending-requests'
import { dappManager } from '../dapp/dapp-runtime'
import { ChromeWorkbenchConnectionStore } from '../dapp/workbench/workbench-connections'
import { clearAllSwapApprovalContinuations } from '../swap/swap-approval-continuation'
import { registeredRuntimes } from './chain-runtime'
import { accountContextTransition } from '../account/account-context-transition'
import { syncScheduler } from '../sync/sync-scheduler'

export async function persistNetworkMode(target: Network): Promise<void> {
  await withWalletSettingsLock(async () => {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    const raw = stored[SETTINGS_STORAGE_KEY]
    await chrome.storage.local.set({
      [SETTINGS_STORAGE_KEY]: updatePersistedWalletSettings(raw, { networkMode: target })
    })
  })
}

export async function assertNoSignedTransfersForNetworkSwitch(): Promise<void> {
  const pending = await Promise.all(
    registeredRuntimes.flatMap(({ pending }) =>
      pending ? [pending.store.list().then(items => ({ items, label: pending.label }))] : []
    )
  )
  for (const { items, label } of pending) {
    if (items.some(item => item.phase === 'signed')) {
      throw new Error(
        `Broadcast or recover the signed ${label} transaction before switching networks`
      )
    }
  }
}

export async function switchGlobalNetworkMode(target: Network): Promise<{ restartRequired: true }> {
  if (backgroundState.networkRestartRequired)
    throw new Error('A wallet restart is already required')
  if (target === DEFAULT_NETWORK) throw new Error('The requested network mode is already active')
  if (!(await credentialSession.hasUnlockSession())) {
    throw new Error('Unlock the wallet before switching networks')
  }
  await backgroundState.swapActions?.invalidate()
  await cancelDeviceInteractions('Network mode changed. Review this action again.')
  for (const runtime of registeredRuntimes) runtime.cancelWork?.()
  await assertNoSignedTransfersForNetworkSwitch()

  return accountContextTransition.runActiveOperation(async () => {
    syncScheduler.pauseForTx()
    syncScheduler.abortSync()
    let targetProjectionPrepared = false
    let targetModePersisted = false
    let restoreSelection: (() => Promise<unknown>) | undefined
    try {
      const idle = await syncScheduler.waitForActiveSyncIdle(30_000)
      if (!idle) throw new Error('Wallet sync did not stop before network switch')
      await prepareSoftwareWalletNetworkMetadata(target)
      targetProjectionPrepared = true
      restoreSelection = await selectProjectedAccountForNetworkSwitch()
      pendingRequestsManager.cancelAll()
      await Promise.all(
        registeredRuntimes.map(runtime => runtime.controller?.()?.cancelAllAwaitingApprovals())
      )
      await dappManager.clearConnections()
      await confidentialFundingStore.clearShieldSiteGrants()
      await new ChromeWorkbenchConnectionStore().clear()
      await performWalletLockState()
      backgroundState.networkRestartRequired = true
      await persistNetworkMode(target)
      targetModePersisted = true
      await clearAllSwapApprovalContinuations()
      await chrome.alarms.create(NETWORK_MODE_RESTART_ALARM, { when: Date.now() + 500 })
      return { restartRequired: true as const }
    } catch (error) {
      backgroundState.networkRestartRequired = false
      if (targetModePersisted) {
        try {
          await persistNetworkMode(DEFAULT_NETWORK)
        } catch {
          backgroundState.networkRestartRequired = true
          chrome.runtime.reload()
          throw new Error('Network mode recovery failed; Noir Wallet is restarting')
        }
      }
      if (
        targetProjectionPrepared ||
        useWalletStore.getState().currentNetwork !== DEFAULT_NETWORK
      ) {
        useWalletStore.getState().setCurrentNetwork(DEFAULT_NETWORK)
        await restoreSelection?.()
        await flushWalletStore()
      }
      throw error
    } finally {
      if (!backgroundState.networkRestartRequired) {
        syncScheduler.resumeAfterTx()
      }
    }
  })
}
