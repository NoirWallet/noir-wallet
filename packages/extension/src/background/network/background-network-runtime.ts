import { getNearNetworkConfig } from '@/config/networks'
import { createExtensionNearIdentityPinStore } from '../near/near-identity-pin'
import { cancelNearAccessKeyWork } from '../near/access-key-lifecycle'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { clearAllSwapApprovalContinuations } from '@/services/swap/background/approval-continuation'
import { backgroundZcashWalletRuntime } from '@/background/wallet/zcash-wallet-runtime'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { pendingRequestsManager } from '@/background/approvals/pending-requests'
import { useWalletStore, rehydrateWalletStore, flushWalletStore } from '@/store/wallet-store'
import { syncScheduler } from '@/background/wallet/sync-scheduler'
import type { Network } from '@/types'
import {
  SETTINGS_STORAGE_KEY,
  updatePersistedWalletSettings,
  withWalletSettingsLock
} from '@/lib/wallet-settings-storage'
import { type ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { credentialLifecycle } from '@/background/wallet/credentials/credential-lifecycle'
import { credentialSession } from '@/background/wallet/credentials/credential-session'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'
import { accountContextTransition } from '@/background/wallet/account-context-transition'
import type { NetworkAccountMetadataInput } from '@/infrastructure/keyring/network-account-metadata-coordinator'
import {
  deriveSoftwareEd25519NetworkMetadata,
  softwareNearAccountPresence
} from '@/background/wallet/credentials/software-ed25519-metadata'
import { dappManager } from '@/core/dapp/dapp-manager'
import { hasKeystoneWalletMissingNetworkProjection } from '@/store/wallet-network-projection'
import { cancelAllLedgerSigning } from '@/background/hardware/ledger-signing-coordinator'
import { cancelAllKeystoneEvmSigning } from '@/background/hardware/keystone-evm-message-signing'
import {
  BackgroundMultichainRuntime,
  type ShieldRuntimeDependencies
} from '@/background/network/multichain-runtime'

interface Dependencies {
  readonly accountNetworksPeaDerivation: import('@/infrastructure/keyring/multichain/evm-signing-client').EvmMultichainSigningClient
  readonly activityNotifications: import('@/background/activity/activity-notifications').ActivityNotifications
  readonly areNearOperationsEnabled: () => boolean
  readonly areSolanaOperationsEnabled: () => boolean
  readonly assetPriceStore: Promise<import('@/store/price/background').AssetPriceStore>
  readonly balanceStore: import('@/store/balance/background').BalanceStore
  readonly bitcoinFeatureRuntimePolicy: import('@/core/chains/feature-runtime-policy').BitcoinFeatureRuntimePolicy
  readonly chainEndpointSettingsCoordinator: import('@/background/network/chain-endpoint-settings').ChainEndpointSettingsCoordinator
  readonly confidentialFundingStore: import('@/services/shield/providers/near-confidential/background/store').ChromeConfidentialFundingStore
  readonly dispatchDAppChainRequest: (
    family: 'solana' | 'near' | 'zcash' | 'evm' | 'bitcoin',
    request: {
      readonly method: string
      readonly params?: readonly unknown[] | Readonly<Record<string, unknown>>
    },
    origin: string,
    tabInfo: import('@/background/dapp/multichain-session-dapp-handler').MultichainSessionTabInfo,
    expectedChainId?: string
  ) => Promise<unknown>
  readonly evmFeatureRuntimePolicy: import('@/core/chains/feature-runtime-policy').EvmFeatureRuntimePolicy
  readonly handleEvmDAppNetworkRequest: (
    requested: import('@/core/dapp/eip1193').ParsedEip1193ChainRequest,
    origin: string,
    action: 'switch' | 'add',
    tabInfo: { readonly title?: string; readonly favIconUrl?: string; readonly pageUrl?: string }
  ) => Promise<void>
  intentsFullCatalogTokens: readonly import('@/core/portfolio/swap-catalog-token').SwapCatalogToken[]
  intentsProtocolAssets: readonly import('@/core/chains/registry/asset-registry').AssetDefinitionInput[]
  intentsProtocolPriceMappings: readonly import('@/services/clients/near-intents/types/wallet-asset').IntentsProtocolAssetPriceMapping[]
  readonly multichainRuntime: import('@/background/network/multichain-runtime').BackgroundMultichainRuntime
  readonly nearBetaEnabled: boolean
  readonly NETWORK_MODE_RESTART_ALARM: string
  networkRestartRequired: boolean
  readonly networkSwitchBitcoinDerivation: import('@/infrastructure/keyring/multichain/bitcoin-derivation-client').BitcoinMultichainDerivationClient
  readonly networkSwitchBitcoinPending: import('@/infrastructure/chains/bitcoin/bitcoin-pending-transfer-store').ChromeSessionBitcoinPendingTransferStore
  readonly networkSwitchEvmPending: import('@/infrastructure/chains/evm/evm-pending-transfer-store').ChromeSessionEvmPendingTransferStore
  readonly networkSwitchNearPending: import('@/infrastructure/chains/near/near-pending-transfer-store').ChromeSessionNearPendingTransferStore
  readonly networkSwitchSolanaPending: import('@/infrastructure/chains/solana/solana-pending-transfer-store').ChromeSessionSolanaPendingTransferStore
  readonly notifyEvmSiteChainChanged: (origin: string, previousChainId: string) => Promise<void>
  readonly readDirectoryNearPrivateExecutionAddress: (
    keyDomainId: string,
    accountId: string,
    chainId: string
  ) => Promise<string | null>
  readonly readTokenDisplayPolicy: () => Promise<
    import('@/core/portfolio/portfolio-visibility').TokenDisplayPolicy
  >
  readonly requireCurrentPrivateSwapQuote: (
    quoteHandle: string,
    executionMode?: 'main' | 'private',
    binding?: import('@/core/transactions/domain/protocol').RheaSwapTransactionBinding,
    executionAccount?: import('@/infrastructure/chains/evm/evm-transaction-builder').PeaEvmExecutionAccount
  ) => Promise<import('@/core/transactions/domain/protocol').RheaSwapTransactionBinding | undefined>
  readonly rheaSwapEvmSignatureCoordinator:
    | import('@/services/swap/providers/rhea/background/evm-signature').RheaSwapEvmSignatureCoordinator
    | null
  readonly rheaSwapService:
    | import('@/services/swap/providers/rhea/background/service').RheaSwapService
    | null
  readonly runtimeNetworkReady: Promise<import('@/types/wallet').Network>
  readonly solanaBetaEnabled: boolean
  readonly walletSessionLifecycle: import('@/background/wallet/session-lifecycle').WalletSessionLifecycle
}

export function createBackgroundNetworkRuntime(deps: Dependencies) {
  function createMultichainRuntime(shieldRuntime: ShieldRuntimeDependencies) {
    const multichainRuntime: BackgroundMultichainRuntime = new BackgroundMultichainRuntime(
      deps.runtimeNetworkReady,
      {
        ...shieldRuntime,
        areSolanaOperationsEnabled: deps.areSolanaOperationsEnabled,
        areNearOperationsEnabled: deps.areNearOperationsEnabled,
        assetPriceStore: deps.assetPriceStore,
        evmFeatureRuntimePolicy: deps.evmFeatureRuntimePolicy,
        bitcoinFeatureRuntimePolicy: deps.bitcoinFeatureRuntimePolicy,
        balanceStore: deps.balanceStore,
        readDirectoryNearPrivateExecutionAddress: deps.readDirectoryNearPrivateExecutionAddress,
        activityNotifications: deps.activityNotifications,
        networkSwitchBitcoinDerivation: deps.networkSwitchBitcoinDerivation,
        accountNetworksPeaDerivation: deps.accountNetworksPeaDerivation,
        requireCurrentPrivateSwapQuote: deps.requireCurrentPrivateSwapQuote,
        confidentialFundingStore: deps.confidentialFundingStore,
        rheaSwapService: deps.rheaSwapService,
        handleEvmDAppNetworkRequest: deps.handleEvmDAppNetworkRequest,
        rheaSwapEvmSignatureCoordinator: deps.rheaSwapEvmSignatureCoordinator,
        readTokenDisplayPolicy: deps.readTokenDisplayPolicy,
        dispatchDAppChainRequest: (...args) => deps.dispatchDAppChainRequest(...args),
        chainEndpointSettingsCoordinator: deps.chainEndpointSettingsCoordinator,
        notifyEvmSiteChainChanged: deps.notifyEvmSiteChainChanged,
        isRestartRequired: () => deps.networkRestartRequired,
        protocolCatalog: {
          get assets() {
            return deps.intentsProtocolAssets
          },
          get tokens() {
            return deps.intentsFullCatalogTokens
          },
          get priceMappings() {
            return deps.intentsProtocolPriceMappings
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
    return deps.multichainRuntime.updateChainEndpointSettings(() =>
      deps.chainEndpointSettingsCoordinator.apply(settings, expectedSettings)
    )
  }

  async function prepareSoftwareWalletNetworkMetadata(target: Network): Promise<void> {
    await rehydrateWalletStore()
    const wallets = useWalletStore
      .getState()
      .wallets.filter(wallet => !isZcashHardwareKeySource(wallet.keySource))
    const metadata: NetworkAccountMetadataInput[] = []
    const nearChainId = getNearNetworkConfig(target).chainId
    const nearChainsByAccount = deps.nearBetaEnabled
      ? await credentialLifecycle.readNearChainIdsByAccount()
      : new Map<string, readonly string[]>()
    const nearIdentityPins =
      deps.nearBetaEnabled && target === 'mainnet' ? createExtensionNearIdentityPinStore() : null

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
        const bitcoin = await deps.networkSwitchBitcoinDerivation.deriveAddress(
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
          solanaEnabled: deps.solanaBetaEnabled,
          nearEnabled:
            deps.nearBetaEnabled && (nearPresence !== 'current' || nearIdentityPin !== null),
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
    if (deps.nearBetaEnabled) {
      await credentialLifecycle.reconcileImportedNearAccounts(DEFAULT_NETWORK)
    }
    if (!deps.solanaBetaEnabled && !deps.nearBetaEnabled) return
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
    if (deps.networkRestartRequired) throw new Error('A wallet restart is already required')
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
      deps.networkSwitchEvmPending.list(),
      deps.networkSwitchBitcoinPending.list(),
      deps.networkSwitchSolanaPending.list(),
      deps.networkSwitchNearPending.list()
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

    cancelNearAccessKeyWork()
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
          deps.multichainRuntime.evmTransferRouter?.cancelAllAwaitingApprovals(),
          deps.multichainRuntime.bitcoinTransferController?.cancelAllAwaitingApprovals(),
          deps.multichainRuntime.solanaTransferController?.cancelAllAwaitingApprovals(),
          deps.multichainRuntime.nearTransferController?.cancelAllAwaitingApprovals()
        ])
        await dappManager.clearConnections()
        await deps.confidentialFundingStore.clearShieldSiteGrants()
        await deps.walletSessionLifecycle.lockRuntimeState()
        deps.networkRestartRequired = true
        await persistNetworkMode(target)
        targetModePersisted = true
        await clearAllSwapApprovalContinuations()
        await chrome.alarms.create(deps.NETWORK_MODE_RESTART_ALARM, { when: Date.now() + 500 })
        return { restartRequired: true as const }
      } catch (error) {
        deps.networkRestartRequired = false
        if (targetModePersisted) {
          try {
            await persistNetworkMode(DEFAULT_NETWORK)
          } catch {
            deps.networkRestartRequired = true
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
        if (!deps.networkRestartRequired) {
          syncScheduler.resumeAfterTx()
        }
      }
    })
  }

  function registerTransferControllers() {
    accountContextTransition.registerTransferControllers(
      () => deps.multichainRuntime.evmTransferRouter,
      () => deps.multichainRuntime.nearTransferController,
      () => deps.multichainRuntime.solanaTransferController,
      () => deps.multichainRuntime.bitcoinTransferController
    )
  }

  return {
    synchronizeCurrentSoftwareWalletNetworkMetadata,
    applyChainEndpointSettings,
    switchGlobalNetworkMode,
    createMultichainRuntime,
    registerTransferControllers
  }
}
