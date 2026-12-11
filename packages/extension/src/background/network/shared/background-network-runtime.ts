import { publishRuntimeHandlers } from '@/background/runtime/all-routes'
import { getNearNetworkConfig } from '@/config/networks'
import { createExtensionNearIdentityPinStore } from '../near/near-identity-pin'
import {
  cancelNearAccessKeyWork as cancelRegisteredNearAccessKeyWork,
  registerNearAccessKeyCancellation
} from '../near/access-key-lifecycle'
import { cancelNearAccessKeyWork, resumeNearAccessKeyWork } from '../near/near-access-key-messages'
import { resumeNearAccountCreation } from '../near/near-account-messages'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { clearAllSwapApprovalContinuations } from '@/services/swap/dispatch'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { pendingRequestsManager } from '@/background/dapp/approvals/pending-requests'
import { useWalletStore, rehydrateWalletStore, flushWalletStore } from '@/store/wallet-store'
import { syncScheduler } from '@/background/network/zcash/sync-scheduler'
import type { Network } from '@/types'
import {
  SETTINGS_STORAGE_KEY,
  updatePersistedWalletSettings,
  withWalletSettingsLock
} from '@/lib/wallet-settings-storage'
import { type ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { credentialLifecycle } from '@/background/credentials/credential-lifecycle'
import { credentialSession } from '@/background/wallet/session/credential-session'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'
import { accountContextTransition } from '@/background/account/account-context-transition'
import type { NetworkAccountMetadataInput } from '@/infrastructure/keyring/network-account-metadata-coordinator'
import {
  deriveSoftwareEd25519NetworkMetadata,
  softwareNearAccountPresence
} from '@/background/credentials/software-ed25519-metadata'
import { dappManager } from '@/core/dapp/dapp-manager'
import { hasKeystoneWalletMissingNetworkProjection } from '@/store/wallet-network-projection'
import { cancelAllLedgerSigning } from '@/background/hardware/ledger-signing-coordinator'
import { cancelAllKeystoneEvmSigning } from '@/background/hardware/keystone-evm-message-signing'
import {
  BackgroundMultichainRuntime,
  type ShieldRuntimeDependencies
} from '@/background/network/shared/multichain-runtime'
import {
  areNearOperationsEnabled,
  areSolanaOperationsEnabled,
  bitcoinFeatureRuntimePolicy,
  evmFeatureRuntimePolicy,
  nearBetaEnabled,
  solanaBetaEnabled
} from '@/background/network/shared/chain-feature-runtime'
import type { BackgroundRuntimeDependencies } from '@/background/background-context'
import { formatLogError, logger } from '@/lib/logger'
import { EVM_TRANSACTION_MONITOR_ALARM } from '@/background/network/evm/evm-transaction-monitor'
import { BITCOIN_TRANSACTION_MONITOR_ALARM } from '@/background/network/bitcoin/bitcoin-transaction-monitor'
import {
  NEAR_TRANSACTION_MONITOR_ALARM,
  SOLANA_TRANSACTION_MONITOR_ALARM
} from '@/core/transactions/monitor-alarms'
import { ChainEndpointSettingsCoordinator } from '@/background/network/shared/chain-endpoint-settings'
import { BitcoinMultichainDerivationClient } from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { ChromeSessionEvmPendingTransferStore } from '@/infrastructure/chains/evm'
import { ChromeSessionBitcoinPendingTransferStore } from '@/infrastructure/chains/bitcoin'
import { ChromeSessionSolanaPendingTransferStore } from '@/infrastructure/chains/solana'
import { ChromeSessionNearPendingTransferStore } from '@/infrastructure/chains/near'
import { createSolanaTransferHandlers } from '@/background/network/solana/solana-transfer-messages'
import { createNearTransferHandlers } from '@/background/network/near/near-transfer-messages'
import { createBitcoinTransferHandlers } from '@/background/network/bitcoin/bitcoin-transfer-messages'
import { createEvmTransferHandlers } from '@/background/network/evm/evm-transfer-messages'
import { createNearAccountHandlers } from '@/background/network/near/messages'
import { createNetworkSettingsHandlers } from '@/background/network/shared/network-settings-messages'
import { createEvmConfirmationEstimateHandlers } from '@/background/network/evm/evm-confirmation-estimate-messages'
import type { BackgroundMessageGroups } from '@/background/message-dispatch'

export const NETWORK_MODE_RESTART_ALARM = 'network-mode-restart'

export function createBackgroundNetworkRuntime(deps: BackgroundRuntimeDependencies) {
  const { context, peers } = deps
  const chainEndpointSettingsCoordinator = new ChainEndpointSettingsCoordinator()
  const networkSwitchBitcoinDerivation = new BitcoinMultichainDerivationClient({
    credentials: credentialSession
  })
  const accountNetworksPeaDerivation = new EvmMultichainSigningClient({
    credentials: credentialSession
  })
  const networkSwitchEvmPending = new ChromeSessionEvmPendingTransferStore()
  const networkSwitchBitcoinPending = new ChromeSessionBitcoinPendingTransferStore()
  const networkSwitchSolanaPending = new ChromeSessionSolanaPendingTransferStore()
  const networkSwitchNearPending = new ChromeSessionNearPendingTransferStore()
  function createMultichainRuntime(shieldRuntime: ShieldRuntimeDependencies) {
    const multichainRuntime: BackgroundMultichainRuntime = new BackgroundMultichainRuntime(
      context.runtimeNetworkReady,
      {
        ...shieldRuntime,
        areSolanaOperationsEnabled: areSolanaOperationsEnabled,
        areNearOperationsEnabled: areNearOperationsEnabled,
        assetPriceStore: peers().portfolio.assetPriceStore,
        evmFeatureRuntimePolicy: evmFeatureRuntimePolicy,
        bitcoinFeatureRuntimePolicy: bitcoinFeatureRuntimePolicy,
        balanceStore: context.balanceStore,
        readDirectoryNearPrivateExecutionAddress:
          peers().swap.readDirectoryNearPrivateExecutionAddress,
        activityNotifications: peers().activity.notifications,
        networkSwitchBitcoinDerivation: networkSwitchBitcoinDerivation,
        accountNetworksPeaDerivation: accountNetworksPeaDerivation,
        requireCurrentPrivateSwapQuote: peers().swap.requireCurrentPrivateSwapQuote,
        confidentialFundingStore: peers().swap.confidentialFundingStore,
        rheaSwapService: peers().swap.rheaSwapService,
        handleEvmDAppNetworkRequest: peers().dapp.handleEvmDAppNetworkRequest,
        rheaSwapEvmSignatureCoordinator: peers().swap.rheaSwapEvmSignatureCoordinator,
        readTokenDisplayPolicy: peers().portfolio.readTokenDisplayPolicy,
        dispatchDAppChainRequest: (...args) => peers().dapp.dispatchDAppChainRequest(...args),
        chainEndpointSettingsCoordinator: chainEndpointSettingsCoordinator,
        notifyEvmSiteChainChanged: peers().dapp.notifyEvmSiteChainChanged,
        isRestartRequired: () => context.restart.isRequired(),
        protocolCatalog: {
          get assets() {
            return peers().swap.readSnapshot().assets
          },
          get tokens() {
            return peers().swap.readSnapshot().tokens
          },
          get priceMappings() {
            return peers().swap.readSnapshot().priceMappings
          }
        }
      }
    )
    return multichainRuntime
  }

  function applyChainEndpointSettings(
    settings: unknown,
    expectedSettings?: unknown
  ): Promise<ChainEndpointSettings> {
    return context.multichainRuntime.updateChainEndpointSettings(() =>
      chainEndpointSettingsCoordinator.apply(settings, expectedSettings)
    )
  }

  async function prepareSoftwareWalletNetworkMetadata(target: Network): Promise<void> {
    await rehydrateWalletStore()
    const wallets = useWalletStore
      .getState()
      .wallets.filter(wallet => !isZcashHardwareKeySource(wallet.keySource))
    const metadata: NetworkAccountMetadataInput[] = []
    const nearChainId = getNearNetworkConfig(target).chainId
    const nearChainsByAccount = nearBetaEnabled
      ? await credentialLifecycle.readNearChainIdsByAccount()
      : new Map<string, readonly string[]>()
    const nearIdentityPins =
      nearBetaEnabled && target === 'mainnet' ? createExtensionNearIdentityPinStore() : null

    for (const wallet of wallets) {
      if (!(await credentialSession.bindZcashCredential(wallet.id))) {
        throw new Error('The Wallet credential session expired. Unlock and try again.')
      }
      const zcashAddresses = await backgroundZcashWalletRuntime.deriveSoftwareWalletAddresses(
        wallet.id,
        target
      )
      for (const account of wallet.accounts) {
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
        const nearPresence = softwareNearAccountPresence(
          nearChainsByAccount.get(`${wallet.id}:${account.id}`) ?? [],
          nearChainId
        )
        const nearIdentityPin = nearIdentityPins
          ? await nearIdentityPins.read({
              network: 'mainnet',
              walletId: wallet.id,
              accountId: account.id
            })
          : null
        const ed25519 = await deriveSoftwareEd25519NetworkMetadata({
          keyDomainId: wallet.id,
          accountIndex: account.derivationIndex,
          network: target,
          solanaEnabled: solanaBetaEnabled,
          nearEnabled: nearBetaEnabled && (nearPresence !== 'current' || nearIdentityPin !== null),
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
        useWalletStore.getState().updateAccountInWallets(wallet.id, account.id, {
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
    if (metadata.length > 0) {
      await credentialLifecycle.synchronizeNetworkAccountMetadata(metadata)
    }
    useWalletStore.getState().setCurrentNetwork(target)
    await flushWalletStore()
  }

  async function synchronizeCurrentSoftwareWalletNetworkMetadata(): Promise<void> {
    if (nearBetaEnabled) {
      await credentialLifecycle.reconcileImportedNearAccounts(DEFAULT_NETWORK)
    }
    if (!solanaBetaEnabled && !nearBetaEnabled) return
    await prepareSoftwareWalletNetworkMetadata(DEFAULT_NETWORK)
    const currentWalletId = useWalletStore.getState().currentWalletId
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

  async function persistNetworkMode(target: Network): Promise<void> {
    await withWalletSettingsLock(async () => {
      const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
      const raw = stored[SETTINGS_STORAGE_KEY]
      await chrome.storage.local.set({
        [SETTINGS_STORAGE_KEY]: updatePersistedWalletSettings(raw, { networkMode: target })
      })
    })
  }

  async function switchGlobalNetworkMode(target: Network): Promise<{ restartRequired: true }> {
    if (context.restart.isRequired()) throw new Error('A wallet restart is already required')
    if (target === DEFAULT_NETWORK) throw new Error('The requested network mode is already active')
    if (!(await credentialSession.hasUnlockSession())) {
      throw new Error('Unlock the wallet before switching networks')
    }
    cancelAllKeystoneEvmSigning('Network mode changed. Review this action again.')
    await cancelAllLedgerSigning('Network mode changed. Review this action again.')
    const hardwareMissingTargetMetadata = hasKeystoneWalletMissingNetworkProjection(
      useWalletStore.getState().wallets,
      target
    )
    if (hardwareMissingTargetMetadata) {
      throw new Error(
        'Reconnect the hardware wallet for the target network before switching networks'
      )
    }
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
      throw new Error(
        'Broadcast or recover the signed Bitcoin transaction before switching networks'
      )
    }
    if (solanaPending.some(item => item.phase === 'signed')) {
      throw new Error(
        'Broadcast or recover the signed Solana transaction before switching networks'
      )
    }
    if (nearPending.some(item => item.phase === 'signed')) {
      throw new Error('Broadcast or recover the signed NEAR transaction before switching networks')
    }

    cancelRegisteredNearAccessKeyWork()
    return accountContextTransition.runActiveOperation(async () => {
      syncScheduler.pauseForTx()
      syncScheduler.abortSync()
      let targetProjectionPrepared = false
      let targetModePersisted = false
      try {
        const idle = await syncScheduler.waitForActiveSyncIdle(30_000)
        if (!idle) throw new Error('Wallet sync did not stop before network switch')
        await prepareSoftwareWalletNetworkMetadata(target)
        targetProjectionPrepared = true
        pendingRequestsManager.cancelAll()
        await Promise.all([
          context.multichainRuntime.evmTransferRouter?.cancelAllAwaitingApprovals(),
          context.multichainRuntime.bitcoinTransferController?.cancelAllAwaitingApprovals(),
          context.multichainRuntime.solanaTransferController?.cancelAllAwaitingApprovals(),
          context.multichainRuntime.nearTransferController?.cancelAllAwaitingApprovals()
        ])
        await dappManager.clearConnections()
        await peers().swap.confidentialFundingStore.clearShieldSiteGrants()
        await context.walletSessionLifecycle.lockRuntimeState()
        context.restart.markRequired(true)
        await persistNetworkMode(target)
        targetModePersisted = true
        await clearAllSwapApprovalContinuations()
        await chrome.alarms.create(NETWORK_MODE_RESTART_ALARM, { when: Date.now() + 500 })
        return { restartRequired: true as const }
      } catch (error) {
        context.restart.markRequired(false)
        if (targetModePersisted) {
          try {
            await persistNetworkMode(DEFAULT_NETWORK)
          } catch {
            context.restart.markRequired(true)
            chrome.runtime.reload()
            throw new Error('Network mode recovery failed; Noir Wallet is restarting')
          }
        }
        if (
          targetProjectionPrepared ||
          useWalletStore.getState().currentNetwork !== DEFAULT_NETWORK
        ) {
          useWalletStore.getState().setCurrentNetwork(DEFAULT_NETWORK)
          await flushWalletStore()
        }
        throw error
      } finally {
        if (!context.restart.isRequired()) {
          syncScheduler.resumeAfterTx()
        }
      }
    })
  }

  function registerTransferControllers() {
    accountContextTransition.registerTransferControllers(
      () => context.multichainRuntime.evmTransferRouter,
      () => context.multichainRuntime.nearTransferController,
      () => context.multichainRuntime.solanaTransferController,
      () => context.multichainRuntime.bitcoinTransferController
    )
  }

  function createMessageHandlers(): BackgroundMessageGroups {
    return {
      parsed: [
        publishRuntimeHandlers(
          createSolanaTransferHandlers(() => context.multichainRuntime.solanaTransferController)
        ),
        publishRuntimeHandlers(
          createNearTransferHandlers(() => context.multichainRuntime.nearTransferController)
        ),
        publishRuntimeHandlers(
          createBitcoinTransferHandlers(() => context.multichainRuntime.bitcoinTransferController)
        ),
        publishRuntimeHandlers(
          createEvmTransferHandlers({
            getRouter: () => context.multichainRuntime.evmTransferRouter,
            readCatalog: () => context.multichainRuntime.accountNetworksCoordinator.readCatalog()
          })
        ),
        publishRuntimeHandlers(
          createNearAccountHandlers(synchronizeCurrentSoftwareWalletNetworkMetadata)
        ),
        publishRuntimeHandlers(
          createNetworkSettingsHandlers({
            applyChainEndpointSettings,
            chainEndpointSettingsCoordinator,
            multichainRuntime: context.multichainRuntime,
            getNetworkRestartRequired: () => context.restart.isRequired(),
            switchGlobalNetworkMode
          })
        ),
        publishRuntimeHandlers(createEvmConfirmationEstimateHandlers({ evmFeatureRuntimePolicy }))
      ],
      handlerValidated: []
    }
  }

  function initialize() {
    registerNearAccessKeyCancellation(cancelNearAccessKeyWork)
    context.provideMultichainRuntime(
      createMultichainRuntime({
        swapShieldRuntime: peers().swap.swapShieldRuntime,
        assertActiveAccountScope: (...args) =>
          peers().zcash.transactionAccountRuntime.assertActiveAccount(...args),
        prepareWalletCore: async (walletId, accountId) => {
          await peers().zcash.prepareWalletCoreForTx(walletId, accountId)
        },
        executeZcashTransaction: params =>
          peers().zcash.executeShield(params, {
            withAccountOperation: peers().zcash.withZcashAccountOperation,
            getConfidentialFundingCoordinator: () =>
              context.multichainRuntime.confidentialFundingCoordinator,
            rheaMonitoringEnabled: Boolean(peers().swap.rheaSwapTransactionMonitor)
          })
      })
    )
    registerTransferControllers()
    void resumeNearAccountCreation()
    void resumeNearAccessKeyWork()
  }

  function onSuspend() {
    cancelNearAccessKeyWork()
  }

  function handleEarlyAlarm(name: string): boolean {
    if (name !== NETWORK_MODE_RESTART_ALARM) return false
    void chrome.alarms.clear(NETWORK_MODE_RESTART_ALARM).finally(() => chrome.runtime.reload())
    return true
  }

  function handleAlarm(name: string): boolean {
    if (name === EVM_TRANSACTION_MONITOR_ALARM) {
      context.multichainRuntime.evmTransactionMonitor?.handleAlarm().catch(error => {
        console.warn('[EVM Transaction Monitor] Poll failed:', error)
      })
      return true
    }
    if (name === BITCOIN_TRANSACTION_MONITOR_ALARM) {
      context.multichainRuntime.bitcoinTransactionMonitor?.handleAlarm().catch(error => {
        const { currentWalletId, currentAccountId } = useWalletStore.getState()
        logger.warn(
          `Bitcoin transaction monitor failed: ${formatLogError(error)}`,
          currentWalletId ?? undefined,
          currentAccountId ?? undefined
        )
      })
      return true
    }
    if (name === SOLANA_TRANSACTION_MONITOR_ALARM) {
      context.multichainRuntime.solanaTransactionMonitor?.handleAlarm().catch(error => {
        console.warn('[Solana Transaction Monitor] Poll failed:', error)
      })
      return true
    }
    if (name === NEAR_TRANSACTION_MONITOR_ALARM) {
      context.multichainRuntime.nearTransactionMonitor?.handleAlarm().catch(error => {
        console.warn('[NEAR Transaction Monitor] Poll failed:', error)
      })
      return true
    }
    return false
  }

  return {
    synchronizeCurrentSoftwareWalletNetworkMetadata,
    applyChainEndpointSettings,
    switchGlobalNetworkMode,
    chainEndpointSettingsCoordinator,
    initialize,
    onSuspend,
    handleEarlyAlarm,
    handleAlarm,
    createMessageHandlers
  }
}
