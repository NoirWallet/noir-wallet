import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { mapBitcoinWalletRuntimeError } from '../transactions/transfer/bitcoin-wallet-runtime-error'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { accountContextTransition } from './account-context-transition'
import { notifyBalanceChanged } from '@/store/balance/updates'
import {
  parseSelectedNetworkFamilies,
  parseSelectedChainIds,
  isAccountNetworkEnabled
} from '@/core/wallet/account-network-selection'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  createBuildFeatureGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import {
  isNewWalletFamilyEnabled,
  type BitcoinFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { credentialSession } from './credentials/credential-session'
import { pendingRequestsManager } from '../approvals/pending-requests'
import { cancelAllKeystoneEvmSigning } from '../hardware/keystone-evm-message-signing'
import { cancelAllLedgerSigning } from '../hardware/ledger-signing-coordinator'
import { syncScheduler } from './sync-scheduler'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import { credentialLifecycle } from './credentials/credential-lifecycle'
import { setAccountNetworkSelection } from '@/lib/wallet-metadata-storage'
import type { MessageHandlers } from '../message-dispatch'
import type { BalanceStore } from '@/store/balance/background'
import type { BackgroundMultichainRuntime } from '../network/multichain-runtime'
import type { createAccountSwitchHandlers } from './account-switch'
import type { createBackgroundWalletRuntime } from './background-wallet-runtime'
import type { ChainEndpointSettingsCoordinator } from '../network/chain-endpoint-settings'
import type { WalletCleanupCoordinator } from './wallet-cleanup'
import type { createZcashAccountOperations } from './zcash-account-operations'

type Dependencies = Pick<
  ReturnType<typeof createBackgroundWalletRuntime>,
  'handleAccountSwitched' | 'handleWalletCreated'
> &
  Pick<
    ReturnType<typeof createAccountSwitchHandlers>,
    'handleAccountSwitchedMessage' | 'handleSwitchWalletAccount'
  > &
  Pick<
    ReturnType<typeof createZcashAccountOperations>,
    'handleAddWalletAccount' | 'handleInspectNextZcashAccountHistory'
  > & {
    balanceStore: Pick<BalanceStore, 'setBitcoinAddressType' | 'refreshActive'>
    bitcoinFeatureRuntimePolicy: BitcoinFeatureRuntimePolicy
    chainEndpointSettingsCoordinator: Pick<ChainEndpointSettingsCoordinator, 'read'>
    multichainRuntime: Pick<
      BackgroundMultichainRuntime,
      | 'bitcoinDAppHandler'
      | 'additionalReceiveTargetsCoordinator'
      | 'accountNetworksCoordinator'
      | 'multichainSessionDAppHandler'
      | 'scheduleReload'
    >
    walletCleanupCoordinator: WalletCleanupCoordinator
  }

export function createWalletAccountHandlers({
  balanceStore,
  bitcoinFeatureRuntimePolicy,
  chainEndpointSettingsCoordinator,
  handleAccountSwitched,
  handleAccountSwitchedMessage,
  handleAddWalletAccount,
  handleInspectNextZcashAccountHistory,
  handleSwitchWalletAccount,
  handleWalletCreated,
  multichainRuntime,
  walletCleanupCoordinator
}: Dependencies) {
  return {
    GET_BITCOIN_WALLET_IDENTITY(_message, _sender, sendResponse) {
      if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
        sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
        return true
      }
      void multichainRuntime.bitcoinDAppHandler
        .getActiveWalletIdentity()
        .then(result => sendResponse({ result }))
        .catch(error => sendResponse({ error: mapBitcoinWalletRuntimeError(error) }))
      return true
    },
    GET_ADDITIONAL_RECEIVE_TARGETS(message, _sender, sendResponse) {
      void multichainRuntime.additionalReceiveTargetsCoordinator
        .readActive({
          keyDomainId: parseKeyDomainId(message.walletId),
          accountId: parseAccountId(message.accountId)
        })
        .then(result => sendResponse({ result }))
        .catch(error => {
          console.warn(
            '[Background] Receive targets request failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
          sendResponse({ error: 'Receive targets unavailable' })
        })
      return true
    },
    GET_ACCOUNT_NETWORKS(message, _sender, sendResponse) {
      void multichainRuntime.accountNetworksCoordinator
        .readCatalog({ deriveMissingAddresses: message.deriveMissingAddresses })
        .then(result => sendResponse({ result }))
        .catch(error => {
          console.warn(
            '[Background] Account networks request failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
          sendResponse({ error: 'Account networks unavailable' })
        })
      return true
    },
    SET_ACTIVE_BITCOIN_ADDRESS_TYPE(message, _sender, sendResponse) {
      if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
        sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
        return true
      }
      void accountContextTransition
        .runActiveOperation(async () => {
          const result = await balanceStore.setBitcoinAddressType({
            walletId: message.walletId,
            accountId: message.accountId,
            addressType: message.addressType
          })
          await multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged()
          await multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged()
          await notifyBalanceChanged(
            { keyDomainId: message.walletId, accountId: message.accountId },
            'bitcoin'
          )
          return result
        })
        .then(result => sendResponse({ result }))
        .catch(error => {
          console.warn(
            '[Background] Bitcoin account selection failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
          sendResponse({ error: 'Bitcoin account selection failed' })
        })
      return true
    },
    WALLET_CREATED(message, _sender, sendResponse) {
      handleWalletCreated(message.password)
        .then(credentials => sendResponse({ success: true, credentialStatus: credentials.status }))
        .catch(error => {
          console.warn('[Background] Wallet credential provisioning failed:', error)
          sendResponse({
            error: error instanceof Error ? error.message : 'Wallet credential provisioning failed'
          })
        })
      return true
    },
    INSPECT_NEXT_ZCASH_ACCOUNT_HISTORY(message, _sender, sendResponse) {
      handleInspectNextZcashAccountHistory(message.walletId)
        .then(result => sendResponse({ success: true, ...result }))
        .catch(error =>
          sendResponse({
            error:
              error instanceof Error ? error.message : 'Unable to inspect Zcash account history'
          })
        )
      return true
    },
    ADD_ACCOUNT(message, _sender, sendResponse) {
      accountContextTransition
        .runActiveOperation(() =>
          handleAddWalletAccount(message.walletId, message.accountName, {
            ...(message.birthdayHeight === undefined
              ? {}
              : { birthdayHeight: message.birthdayHeight }),
            ...(message.expectedDerivationIndex === undefined
              ? {}
              : { expectedDerivationIndex: message.expectedDerivationIndex })
          })
        )
        .then(result => {
          sendResponse({ success: true, ...result })
          // Inventory reconciliation advances the generation and invalidates active portfolio caches.
          void balanceStore.refreshActive().catch(error => {
            console.warn(
              '[Portfolio] Account inventory refresh failed:',
              error instanceof Error ? error.name : 'UnknownError'
            )
          })
        })
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Account setup failed'
          })
        )
      return true
    },
    SET_ACCOUNT_NETWORK_SELECTION(message, _sender, sendResponse) {
      const walletId = message.walletId as string
      const accountId = message.accountId as string
      accountContextTransition
        .runScopedMutation([{ walletId, accountId }], async () => {
          const families = parseSelectedNetworkFamilies(message.families)
          const selectedChainIds = parseSelectedChainIds(message.chainIds)
          const customEvmNetworks = resolveEvmNetworkCatalog(
            DEFAULT_NETWORK,
            await chainEndpointSettingsCoordinator.read()
          ).filter(network => network.source === 'custom')
          const availableChains = createBuildFeatureGatedChainRegistry(
            createInitialProductChainRegistry(DEFAULT_NETWORK, customEvmNetworks)
          ).list()
          const selectedChains = selectedChainIds.map(chainId =>
            availableChains.find(chain => chain.id === chainId)
          )
          if (
            selectedChains.some(chain => !chain) ||
            selectedChains.some(chain => chain && !families.includes(chain.family)) ||
            families.some(family => !selectedChains.some(chain => chain?.family === family))
          ) {
            throw new Error('Selected chain is unavailable')
          }
          if (
            !families.every(family =>
              isNewWalletFamilyEnabled(family, __ENABLED_CHAIN_FEATURE_FLAGS__)
            )
          ) {
            throw new Error('Selected network is unavailable')
          }
          await rehydrateWalletStore()
          const state = useWalletStore.getState()
          if (state.currentWalletId !== walletId || state.currentAccountId !== accountId) {
            throw new Error('Active account changed. Review this action again.')
          }
          const wallet = state.getWallet(walletId)
          const account = wallet?.accounts.find(candidate => candidate.id === accountId)
          if (!account || (wallet?.keySource !== undefined && wallet.keySource !== 'software')) {
            throw new Error('Software wallet account is unavailable')
          }
          if (!(await credentialSession.hasUnlockSession())) {
            throw new Error('Wallet is locked. Please unlock and try again.')
          }

          const zcashWasEnabled = isAccountNetworkEnabled(account, DEFAULT_NETWORK, 'zcash')
          const enableZcash = !zcashWasEnabled && families.includes('zcash')
          const disableZcash = zcashWasEnabled && !families.includes('zcash')
          const existingBirthday = account.networkBirthdayHeights?.[DEFAULT_NETWORK] ?? 0
          const zcashHistoryConfigured =
            existingBirthday > 0 ||
            account.networkZcashHistoryConfigured?.[DEFAULT_NETWORK] === true
          if (message.birthdayHeight !== undefined && (!enableZcash || zcashHistoryConfigured)) {
            throw new Error('Zcash birthday height is only used when first enabling Zcash')
          }

          pendingRequestsManager.cancelContext(walletId, accountId)
          cancelAllKeystoneEvmSigning('Account network changed. Review this action again.')
          await cancelAllLedgerSigning('Account network changed. Review this action again.')
          syncScheduler.pauseForTx()
          try {
            if (disableZcash || enableZcash) {
              if (!(await syncScheduler.quiesceWalletForMutation(walletId))) {
                throw new Error('Wallet sync did not stop before changing networks')
              }
            }
            const birthdayHeight = enableZcash
              ? zcashHistoryConfigured
                ? undefined
                : message.birthdayHeight === undefined
                  ? await backgroundZcashWalletRuntime.resolveNewZcashBirthdayHeight()
                  : (message.birthdayHeight as number)
              : undefined
            if (selectedChainIds.some(chainId => chainId.startsWith('eip155:'))) {
              await credentialLifecycle.synchronizeEvmNetworkMetadata(
                await chainEndpointSettingsCoordinator.read()
              )
            }
            await setAccountNetworkSelection(
              walletId,
              accountId,
              DEFAULT_NETWORK,
              families,
              birthdayHeight,
              selectedChainIds
            )
            await rehydrateWalletStore()
            if (disableZcash) syncScheduler.onZcashAccountUnavailable()
            if (enableZcash) syncScheduler.onRequestSync()
            void handleAccountSwitched({ refreshPortfolio: false }).catch(error => {
              console.warn('[Background] Account network notification failed:', error)
            })
            void balanceStore.refreshActive().catch(error => {
              console.warn('[Portfolio] Account network refresh failed:', error)
            })
            return { families }
          } finally {
            syncScheduler.resumeAfterTx()
          }
        })
        .then(result => sendResponse({ success: true, ...result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Unable to update account networks'
          })
        )
      return true
    },
    SWITCH_ACCOUNT(message, _sender, sendResponse) {
      handleSwitchWalletAccount(message.walletId, message.accountId)
        .then(result => sendResponse({ success: true, ...result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Account switch failed'
          })
        )
      return true
    },
    REMOVE_ACCOUNT(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .removeAccount(message.walletId, message.accountId, message.verification)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Account cleanup failed'
          })
        )
      return true
    },
    RENAME_ACCOUNT(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .renameAccount(message.walletId, message.accountId, message.displayName)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Account rename failed'
          })
        )
      return true
    },
    SET_ACCOUNT_PINNED(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .setAccountPinned(message.walletId, message.accountId, message.pinned)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Account preference update failed'
          })
        )
      return true
    },
    SET_ACCOUNT_HIDDEN(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .setAccountHidden(message.walletId, message.accountId, message.hidden)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Account preference update failed'
          })
        )
      return true
    },
    RENAME_WALLET(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .renameNativeWallet(message.walletId, message.displayName)
        .then(result => sendResponse({ success: true, result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Wallet rename failed'
          })
        )
      return true
    },
    REMOVE_WALLET(message, _sender, sendResponse) {
      walletCleanupCoordinator
        .removeWallet(message.walletId, message.verification)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Wallet cleanup failed'
          })
        )
      return true
    },
    RESET_WALLET_DATA(_message, _sender, sendResponse) {
      walletCleanupCoordinator
        .reset()
        .then(async () => {
          await multichainRuntime.scheduleReload(undefined, true, false).catch(() => {
            console.warn('[Multichain Runtime] Reload after wallet reset failed')
          })
          sendResponse({ success: true })
        })
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Wallet reset failed'
          })
        )
      return true
    },
    ACCOUNT_SWITCHED(message, _sender, sendResponse) {
      handleAccountSwitchedMessage(message.walletId, message.accountId)
        .then(() => sendResponse({ success: true }))
        .catch(error => sendResponse({ error: error.message }))
      return true
    }
  } satisfies MessageHandlers
}
