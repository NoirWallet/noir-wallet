import type { Network } from '@/types'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { backgroundState } from './runtime-state'
import { prepareSoftwareWalletNetworkMetadata } from '../wallet/software-network-metadata'
import {
  NETWORK_MODE_RESTART_ALARM,
  confidentialFundingStore,
  networkSwitchBitcoinPending,
  networkSwitchEvmPending,
  networkSwitchNearPending,
  networkSwitchSolanaPending
} from './context'
import { cancelDeviceInteractions } from './device-interactions'
import { performWalletLockState } from '../wallet/session-transitions'
import { credentialSession } from '../wallet/credential-session'
import { useWalletStore, flushWalletStore } from '@/store/wallet-store'
import {
  SETTINGS_STORAGE_KEY,
  updatePersistedWalletSettings,
  withWalletSettingsLock
} from '@/lib/wallet-settings-storage'
import { selectProjectedAccountForNetworkSwitch } from '../account/account-switch'
import { pendingRequestsManager } from '../surface/pending-requests'
import { dappManager } from '@/core/dapp/dapp-manager'
import { ChromeWorkbenchConnectionStore } from '../dapp/workbench/workbench-connections'
import { clearAllSwapApprovalContinuations } from '../swap/swap-approval-continuation'
import { cancelNearAccessKeyWork } from '../chains/near/near-access-key-messages'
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

export async function switchGlobalNetworkMode(target: Network): Promise<{ restartRequired: true }> {
  if (backgroundState.networkRestartRequired)
    throw new Error('A wallet restart is already required')
  if (target === DEFAULT_NETWORK) throw new Error('The requested network mode is already active')
  if (!(await credentialSession.hasUnlockSession())) {
    throw new Error('Unlock the wallet before switching networks')
  }
  await backgroundState.swapActions?.invalidate()
  await cancelDeviceInteractions('Network mode changed. Review this action again.')
  cancelNearAccessKeyWork()
  const [evmPending, bitcoinPending, solanaPending, nearPending] = await Promise.all([
    networkSwitchEvmPending.list(),
    networkSwitchBitcoinPending.list(),
    networkSwitchSolanaPending.list(),
    networkSwitchNearPending.list()
  ])
  if (evmPending.some(item => item.phase === 'signed')) {
    throw new Error('Broadcast or recover the signed EVM transaction before switching networks')
  }
  if (bitcoinPending.some(item => item.phase === 'signed')) {
    throw new Error('Broadcast or recover the signed Bitcoin transaction before switching networks')
  }
  if (solanaPending.some(item => item.phase === 'signed')) {
    throw new Error('Broadcast or recover the signed Solana transaction before switching networks')
  }
  if (nearPending.some(item => item.phase === 'signed')) {
    throw new Error('Broadcast or recover the signed NEAR transaction before switching networks')
  }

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
      await Promise.all([
        backgroundState.evmTransferRouter?.cancelAllAwaitingApprovals(),
        backgroundState.bitcoinTransferController?.cancelAllAwaitingApprovals(),
        backgroundState.solanaTransferController?.cancelAllAwaitingApprovals(),
        backgroundState.nearTransferController?.cancelAllAwaitingApprovals()
      ])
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
