import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { isNewWalletFamilyEnabled } from '@/core/chains/feature-runtime-policy'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import {
  createBuildFeatureGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import {
  isAccountNetworkEnabled,
  parseSelectedChainIds,
  parseSelectedNetworkFamilies
} from '@/core/wallet/account-network-selection'
import { setAccountNetworkSelection } from '@/lib/wallet-metadata-storage'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { pendingRequestsManager } from '@/background/dapp/approvals/pending-requests'
import { syncScheduler } from '@/background/network/zcash/sync-scheduler'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'
import { credentialSession } from '@/background/wallet/session/credential-session'
import { credentialLifecycle } from '@/background/credentials/credential-lifecycle'
import { cancelAllKeystoneEvmSigning } from '@/background/hardware/keystone-evm-message-signing'
import { cancelAllLedgerSigning } from '@/background/hardware/ledger-signing-coordinator'
import { accountContextTransition } from '@/background/account/account-context-transition'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createSelection(deps: AccountMessageHandlerDeps) {
  const { balanceStore, chainEndpointSettingsCoordinator, handleAccountSwitched } = deps
  return {
    'network/selection||'(message, _sender, sendResponse) {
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
    }
  } satisfies Record<string, MessageHandler>
}

export const selectionRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'network/selection',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'network/selection||',
    parsed: true,
    keepPayloadAction: false
  }
]
