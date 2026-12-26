import type { Network } from '@/types'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { backgroundState } from './runtime-state'
import { backgroundOperations } from './operations'
import {
  NETWORK_MODE_RESTART_ALARM,
  confidentialFundingStore,
  networkSwitchBitcoinDerivation,
  networkSwitchBitcoinPending,
  networkSwitchEvmPending,
  networkSwitchNearPending,
  networkSwitchSolanaPending
} from './context'
import { nearBetaEnabled, solanaBetaEnabled } from './feature-flags'
import { cancelDeviceInteractions } from './device-interactions'
import { performWalletLockState } from '../wallet/session-transitions'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { credentialLifecycle } from '../wallet/credential-lifecycle'
import { credentialSession } from '../wallet/credential-session'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { rehydrateWalletStore, useWalletStore, flushWalletStore } from '@/store/wallet-store'
import { getNearNetworkConfig } from '@/config/networks'
import { createExtensionNearIdentityPinStore } from '../chains/near/near-identity-pin'
import {
  deriveSoftwareEd25519NetworkMetadata,
  softwareNearAccountPresence
} from '../wallet/software-ed25519-metadata'
import type { NetworkAccountMetadataInput } from '@/infrastructure/keyring/network-account-metadata-coordinator'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'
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

export async function prepareSoftwareWalletNetworkMetadata(
  target: Network
): Promise<string | undefined> {
  await rehydrateWalletStore()
  const wallets = useWalletStore
    .getState()
    .wallets.filter(wallet => !isZcashHardwareKeySource(wallet.keySource))
  const nearChainId = getNearNetworkConfig(target).chainId
  const switching =
    target !== DEFAULT_NETWORK || target !== useWalletStore.getState().currentNetwork
  if (!wallets.length) {
    if (switching) {
      useWalletStore.getState().setCurrentNetwork(target)
      await flushWalletStore()
    }
    return
  }
  const inventory = await credentialLifecycle.readNetworkMetadataInventory(target)
  const nearIdentityPins =
    nearBetaEnabled && target === 'mainnet' ? createExtensionNearIdentityPinStore() : null
  const metadata: NetworkAccountMetadataInput[] = []
  let boundWalletId: string | undefined
  let projectionChanged = switching

  for (const wallet of wallets) {
    const pending = []
    for (const account of wallet.accounts) {
      const { nearChainIds, complete } = inventory(wallet.id, account)
      const nearEnabled = nearBetaEnabled && isAccountNetworkEnabled(account, target, 'near')
      const nearIdentityPin =
        nearEnabled && nearIdentityPins
          ? await nearIdentityPins.read({
              network: 'mainnet',
              walletId: wallet.id,
              accountId: account.id
            })
          : null
      if (!switching && complete(solanaBetaEnabled, nearEnabled, nearIdentityPin)) continue
      const nearPresence = softwareNearAccountPresence(nearChainIds, nearChainId)
      pending.push({ account, nearPresence, nearIdentityPin, nearEnabled })
    }
    if (!pending.length) continue
    if (!(await credentialSession.bindZcashCredential(wallet.id))) {
      throw new Error('The Wallet credential session expired. Unlock and try again.')
    }
    boundWalletId = wallet.id
    const zcashAddresses = await backgroundZcashWalletRuntime.deriveSoftwareWalletAddresses(
      wallet.id,
      target,
      new Set(pending.map(item => item.account.id))
    )
    for (const { account, nearPresence, nearIdentityPin, nearEnabled } of pending) {
      const zcash = zcashAddresses[account.id]
      if (!zcash) throw new Error('Unable to derive the target Zcash Account')
      const bitcoin = await networkSwitchBitcoinDerivation.deriveAddress(
        parseKeyDomainId(wallet.id),
        {
          chainId: parseChainId(getBitcoinChainId(target)).id,
          addressType: 'p2wpkh',
          accountIndex: account.derivationIndex,
          change: false,
          addressIndex: 0
        }
      )
      const ed25519 = await deriveSoftwareEd25519NetworkMetadata({
        keyDomainId: wallet.id,
        accountIndex: account.derivationIndex,
        network: target,
        solanaEnabled: solanaBetaEnabled,
        nearEnabled: nearEnabled && (nearPresence !== 'current' || nearIdentityPin !== null),
        nearAccountPresence: nearPresence,
        nearIdentityPin
      })
      metadata.push({
        keyDomainId: parseKeyDomainId(wallet.id),
        accountId: parseAccountId(account.id),
        accountIndex: account.derivationIndex,
        zcashNetwork: target,
        zcashChainId: getZcashChainId(target),
        zcashAddresses: zcash,
        bitcoin,
        ...ed25519
      })
    }
  }
  if (metadata.length > 0) {
    const result = await credentialLifecycle.synchronizeNetworkAccountMetadata(metadata)
    if (result.status === 'storage-v2-inactive') throw new Error('Storage V2 is not active')
    for (const { keyDomainId, accountId, accountIndex, zcashAddresses: zcash } of metadata) {
      const account = useWalletStore.getState().getAccount(keyDomainId, accountId)
      if (!account || account.derivationIndex !== accountIndex)
        throw new Error('Wallet account changed during metadata synchronization')
      const existing = account.networkAddresses?.[target]
      if (
        existing &&
        existing.fullUnified === zcash.fullUnified &&
        existing.shielded === zcash.shielded &&
        existing.transparent === zcash.transparent &&
        existing.transparentAddressIndex === zcash.transparentAddressIndex &&
        existing.bonsai === zcash.bonsai &&
        account.networkBirthdayHeights?.[target] !== undefined
      )
        continue
      projectionChanged = true
      useWalletStore.getState().updateAccountInWallets(keyDomainId, accountId, {
        networkAddresses: {
          ...account.networkAddresses,
          [target]: zcash
        },
        networkBirthdayHeights: {
          ...account.networkBirthdayHeights,
          [target]: account.networkBirthdayHeights?.[target] ?? 0
        }
      })
    }
  }
  if (projectionChanged) {
    useWalletStore.getState().setCurrentNetwork(target)
    await flushWalletStore()
  }
  return boundWalletId
}

export async function synchronizeCurrentSoftwareWalletNetworkMetadata(): Promise<void> {
  if (nearBetaEnabled) {
    await credentialLifecycle.reconcileImportedNearAccounts(DEFAULT_NETWORK)
  }
  if (!solanaBetaEnabled && !nearBetaEnabled) return
  const boundWalletId = await prepareSoftwareWalletNetworkMetadata(DEFAULT_NETWORK)
  const currentWalletId = useWalletStore.getState().currentWalletId
  if (!boundWalletId || boundWalletId === currentWalletId) return
  const currentWallet = currentWalletId
    ? useWalletStore.getState().getWallet(currentWalletId)
    : null
  if (
    currentWalletId &&
    !isZcashHardwareKeySource(currentWallet?.keySource) &&
    !(await credentialSession.bindZcashCredential(currentWalletId))
  ) {
    throw new Error('Unable to restore the active Zcash credential binding')
  }
}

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

backgroundOperations.synchronizeCurrentSoftwareWalletNetworkMetadata =
  synchronizeCurrentSoftwareWalletNetworkMetadata
