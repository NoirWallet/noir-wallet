import { publishRuntimeHandlers } from '@/background/runtime/all-routes'
import { dappHandler } from '@/background/dapp/shared/dapp-handler'
import { evmDAppOperationStore } from '@/background/dapp/evm/evm-dapp-operation-store'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { needsUnlock } from '@/lib/lock-utils'
import { useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { credentialLifecycle } from '@/background/credentials/credential-lifecycle'
import { credentialSession } from '@/background/wallet/session/credential-session'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'
import { accountContextTransition } from '@/background/account/account-context-transition'
import { WalletDAppConnectionCoordinator } from '@/background/dapp/connections/wallet-dapp-connection'
import {
  CurrentDAppEvmNetworkCoordinator,
  type CurrentDAppEvmNetworkState
} from '@/background/dapp/connections/wallet-dapp-evm-networks'
import { type ParsedEip1193ChainRequest, Eip1193ProviderError } from '@/core/dapp/eip1193'
import { createDAppChainRouter } from '@/background/dapp/shared/chain-router'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import { connectionHasEvmAuthorization, dappManager } from '@/core/dapp/dapp-manager'
import {
  DAppExecutionModeTransitionCoordinator,
  type DAppExecutionModeScope,
  type DAppExecutionModeState
} from '@/core/dapp/dapp-execution-mode'
import {
  dappExecutionModeCoordinator,
  dappExecutionModeRequestGate
} from '@/background/account/dapp-execution-mode'
import { cancelAllLedgerSigning } from '@/background/hardware/ledger-signing-coordinator'
import { EvmDAppNetworkSwitchCoordinator } from '@/background/dapp/evm/evm-dapp-network-switch'
import { createDappConnectionHandlers } from '@/background/dapp/connections/site-connections-messages'
import { createApprovalReviewHandlers } from '@/background/dapp/approvals/approval-review-messages'
import { createWalletChoice } from '@/background/dapp/handlers/wallet-choice'
import { createDappRequestHandlers } from '@/background/dapp/shared/provider-requests-messages'
import { registerEvmDAppSendQueueNotification } from '@/background/dapp/evm/evm-dapp'
import {
  areNearOperationsEnabled,
  areSolanaOperationsEnabled,
  bitcoinFeatureRuntimePolicy,
  evmFeatureRuntimePolicy
} from '@/background/network/shared/chain-feature-runtime'
import type { BackgroundMessageGroups } from '@/background/message-dispatch'
import type { BackgroundRuntimeDependencies } from '@/background/background-context'

export function createBackgroundDappRuntime(deps: BackgroundRuntimeDependencies) {
  const { context, peers } = deps
  const evmDAppNetworkSwitchCoordinator = new EvmDAppNetworkSwitchCoordinator()
  let walletDAppConnection: WalletDAppConnectionCoordinator
  let currentDAppEvmNetworks: CurrentDAppEvmNetworkCoordinator
  let dappExecutionModeTransitionCoordinator: DAppExecutionModeTransitionCoordinator
  let dispatchDAppChainRequest: ReturnType<typeof createDAppChainRouter>

  function createWalletConnection() {
    walletDAppConnection = new WalletDAppConnectionCoordinator({
      getCurrentTabDApp: () => dappManager.getCurrentTabDAppForWallet(),
      getConnection: origin => dappManager.getConnection(origin),
      loadActiveAccount: () =>
        context.multichainRuntime.accountNetworksCoordinator.readActiveAccount(),
      getEvmChainId: async dapp =>
        (await context.multichainRuntime.evmDAppOrigins.get(dapp.origin)).getCaip2ChainId(),
      getZcashChainId: () => getZcashChainId(DEFAULT_NETWORK),
      connectEvm: async origin =>
        (await context.multichainRuntime.evmDAppOrigins.get(origin)).connectCurrentAccountToDApp(
          origin
        ),
      connectZcash: origin => dappHandler.connectCurrentAccountToDApp(origin),
      connectSession: (origin, chainIds, account) =>
        dappManager.addCaip25AuthorizedAccount(origin, chainIds, account),
      notifyChainAccountsChanged: async (origin, chainIds) => {
        const evm = await context.multichainRuntime.evmDAppOrigins.get(origin)
        if (chainIds.includes(evm.getCaip2ChainId())) {
          await evm.notifyAccountsChanged(origin)
        }
        if (chainIds.includes(getBitcoinChainId(DEFAULT_NETWORK))) {
          await context.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged(origin)
        }
        if (
          context.multichainRuntime.solanaDAppHandler &&
          chainIds.includes(resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK).chainId)
        ) {
          await context.multichainRuntime.solanaDAppHandler.notifyAccountsChanged(origin)
        }
        if (
          context.multichainRuntime.nearDAppHandler &&
          chainIds.includes(resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId)
        ) {
          await context.multichainRuntime.nearDAppHandler.notifyAccountsChanged(origin)
        }
      },
      notifySessionChanged: async origin => {
        await context.multichainRuntime.multichainSessionDAppHandler?.notifySessionChanged(origin)
      },
      runActiveOperation: async operation => {
        await rehydrateWalletStore()
        await context.multichainRuntime.ready
        return accountContextTransition.runActiveOperation(operation)
      }
    })
    return walletDAppConnection
  }

  function createCurrentEvmNetworks() {
    currentDAppEvmNetworks = new CurrentDAppEvmNetworkCoordinator({
      read: async (): Promise<CurrentDAppEvmNetworkState | null> => {
        await rehydrateWalletStore()
        const dapp = await dappManager.getCurrentTabDApp()
        if (!dapp) return null
        const wallet = useWalletStore.getState()
        const active =
          await context.multichainRuntime.accountNetworksCoordinator.readActiveAccount()
        const networkState = await dappManager.getEvmNetworkState(dapp.origin)
        if (
          !active ||
          !networkState ||
          !wallet.currentWalletId ||
          !wallet.currentAccountId ||
          wallet.currentNetwork !== DEFAULT_NETWORK ||
          active.reference.walletId !== wallet.currentWalletId ||
          active.reference.accountId !== wallet.currentAccountId
        )
          return null
        const sourceChainId = (
          await context.multichainRuntime.evmDAppOrigins.get(dapp.origin)
        ).getCaip2ChainId()
        if (!active.chainIds.includes(sourceChainId)) return null
        const authorization = await dappManager.getChainAuthorization(dapp.origin, sourceChainId)
        if (
          !authorization?.accounts.some(
            ref =>
              ref.walletId === wallet.currentWalletId && ref.accountId === wallet.currentAccountId
          )
        )
          return null
        const unlockEpoch = await credentialSession.getUnlockEpoch()
        if (!unlockEpoch) return null
        const catalog = resolveEvmNetworkCatalog(
          DEFAULT_NETWORK,
          await peers().network.chainEndpointSettingsCoordinator.read()
        )
        const options = catalog
          .filter(network => active.chainIds.includes(network.chainId))
          .filter(
            network =>
              !dapp.caip25Session ||
              dapp.caip25Session.scopes.some(
                scope =>
                  scope.chainId === network.chainId &&
                  (scope.accounts === undefined ||
                    scope.accounts.some(
                      ref =>
                        ref.walletId === wallet.currentWalletId &&
                        ref.accountId === wallet.currentAccountId
                    ))
              )
          )
          .map(({ chainId, displayName, iconChain }) => ({ chainId, displayName, iconChain }))
        return {
          origin: dapp.origin,
          activeChainId: sourceChainId,
          options,
          selectionContext: {
            origin: dapp.origin,
            walletId: wallet.currentWalletId,
            accountId: wallet.currentAccountId,
            networkMode: DEFAULT_NETWORK,
            activeChainId: sourceChainId,
            authorizationRevision: await dappManager.getAuthorizationRevision(dapp.origin),
            authorizationSnapshot: JSON.stringify(authorization),
            unlockEpoch,
            runtimeKey: context.multichainRuntime.currentDAppEvmRuntimeGeneration
          }
        }
      },
      commit: (chainId, context, validate) =>
        commitEvmDAppActiveChain(
          chainId,
          context.origin,
          true,
          context.activeChainId,
          context.authorizationRevision,
          validate
        )
    })
    return currentDAppEvmNetworks
  }

  async function notifyEvmAccountsChanged(): Promise<void> {
    const connections = await dappManager.getAllConnections()
    await Promise.allSettled(
      connections.filter(connectionHasEvmAuthorization).map(async connection => {
        const handler = await context.multichainRuntime.evmDAppOrigins.get(connection.origin)
        await handler.notifyAccountsChanged(connection.origin)
      })
    )
  }

  async function notifyEvmSiteChainChanged(origin: string, previousChainId: string): Promise<void> {
    const handler = await context.multichainRuntime.evmDAppOrigins.get(origin)
    const chainId = handler.getCaip2ChainId()
    if (chainId === previousChainId) return
    await handler.notifyChainChanged(Number(parseChainId(chainId).reference), origin)
    await handler.notifyAccountsChanged(origin)
  }

  async function requireActiveDAppExecutionModeScope(): Promise<DAppExecutionModeScope> {
    const account = await context.multichainRuntime.accountNetworksCoordinator.readActiveAccount()
    if (!account) throw new Error('No active wallet account')
    return Object.freeze({
      network: DEFAULT_NETWORK,
      keyDomainId: account.reference.walletId,
      accountId: account.reference.accountId
    })
  }

  async function notifyDAppExecutionModeChanged(
    scope: DAppExecutionModeScope,
    state: DAppExecutionModeState
  ): Promise<void> {
    dappHandler.cancelPendingApprovalsForContext(scope.keyDomainId, scope.accountId, 'evm')
    void context.multichainStartupReady
      .then(() => context.multichainRuntime.ready)
      .then(() =>
        accountContextTransition.runActiveOperation(async () => {
          const active = await requireActiveDAppExecutionModeScope()
          if (
            active.network !== scope.network ||
            active.keyDomainId !== scope.keyDomainId ||
            active.accountId !== scope.accountId ||
            (await dappExecutionModeCoordinator.read(scope)).mode !== state.mode
          ) {
            return
          }
          await Promise.allSettled([
            notifyEvmAccountsChanged(),
            context.multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged({
              storedAuthorizationOnly: true
            })
          ])
        })
      )
      .catch(() => {})
  }

  function createExecutionModeTransition() {
    dappExecutionModeTransitionCoordinator = new DAppExecutionModeTransitionCoordinator(
      dappExecutionModeCoordinator,
      {
        count: async scope => {
          const inMemory = dappHandler.countPendingApprovalsForContext(
            scope.keyDomainId,
            scope.accountId,
            'evm'
          )
          const persisted = await evmDAppOperationStore.listForScope(
            scope.keyDomainId,
            scope.accountId
          )
          return Math.max(inMemory, persisted.length)
        },
        cancel: async scope => {
          const inMemory = dappHandler.cancelPendingApprovalsForContext(
            scope.keyDomainId,
            scope.accountId,
            'evm'
          )
          const persisted = await evmDAppOperationStore.listForScope(
            scope.keyDomainId,
            scope.accountId
          )
          for (const operation of persisted) {
            await context.multichainRuntime.evmTransferRouter?.rejectForScope(
              operation.transactionId,
              {
                keyDomainId: parseKeyDomainId(scope.keyDomainId),
                accountId: parseAccountId(scope.accountId)
              }
            )
            await evmDAppOperationStore.delete(operation.transactionId)
          }
          return Math.max(inMemory, persisted.length)
        }
      },
      notifyDAppExecutionModeChanged,
      dappExecutionModeRequestGate
    )
    return dappExecutionModeTransitionCoordinator
  }

  function createChainRouter() {
    dispatchDAppChainRequest = createDAppChainRouter({
      get evm() {
        return context.multichainRuntime.evmDAppOrigins
      },
      get bitcoin() {
        return context.multichainRuntime.bitcoinDAppHandler
      },
      get solana() {
        return context.multichainRuntime.solanaDAppHandler
      },
      get near() {
        return context.multichainRuntime.nearDAppHandler
      },
      notifySessionChanged: origin =>
        context.multichainRuntime.multichainSessionDAppHandler?.notifySessionChanged(origin),
      disconnectZcash: handleDAppDisconnect,
      requestZcash: handleDAppRequest
    })
    return dispatchDAppChainRequest
  }

  async function handleEvmDAppNetworkRequest(
    requested: ParsedEip1193ChainRequest,
    origin: string,
    action: 'switch' | 'add',
    tabInfo: { readonly title?: string; readonly favIconUrl?: string; readonly pageUrl?: string }
  ): Promise<void> {
    const runtime = await context.multichainRuntime.evmDAppOrigins.get(origin)
    const networkState = await dappManager.getEvmNetworkState(origin)
    const account = useWalletStore.getState()
    const accountIdentity = [
      account.currentWalletId,
      account.currentAccountId,
      account.currentNetwork
    ]
    const sourceChainId = runtime.getCaip2ChainId()
    const sourceRuntimeKey = context.multichainRuntime.key
    const sourceRuntimeGeneration = context.multichainRuntime.currentDAppEvmRuntimeGeneration
    const authorizationRevision = await dappManager.getAuthorizationRevision(origin)
    const authorization = JSON.stringify(
      await dappManager.getChainAuthorization(origin, sourceChainId)
    )
    if (action === 'switch') {
      const grant = await dappManager.getChainAuthorization(origin, sourceChainId)
      if (
        !grant?.accounts.some(
          ref =>
            ref.walletId === account.currentWalletId && ref.accountId === account.currentAccountId
        )
      ) {
        throw new Eip1193ProviderError(
          4100,
          'Connect the current EVM account before switching networks.'
        )
      }
    }
    const readUnlockEpoch = async () =>
      account.currentWalletId
        ? (await credentialSession.getCredentialBinding(account.currentWalletId).catch(() => null))
            ?.globalUnlockEpoch
        : undefined
    const unlockEpoch = await readUnlockEpoch()
    const validateRequest = async (): Promise<void> => {
      const current = useWalletStore.getState()
      if (
        sourceRuntimeKey !== context.multichainRuntime.key ||
        sourceRuntimeGeneration !== context.multichainRuntime.currentDAppEvmRuntimeGeneration ||
        sourceChainId !==
          (await context.multichainRuntime.evmDAppOrigins.get(origin)).getCaip2ChainId() ||
        JSON.stringify(networkState) !==
          JSON.stringify(await dappManager.getEvmNetworkState(origin)) ||
        JSON.stringify(accountIdentity) !==
          JSON.stringify([
            current.currentWalletId,
            current.currentAccountId,
            current.currentNetwork
          ]) ||
        authorization !==
          JSON.stringify(await dappManager.getChainAuthorization(origin, sourceChainId)) ||
        unlockEpoch !== (await readUnlockEpoch()) ||
        authorizationRevision !== (await dappManager.getAuthorizationRevision(origin))
      ) {
        throw new Eip1193ProviderError(
          4001,
          'Wallet context changed. Review the network request again.'
        )
      }
    }
    await validateRequest()
    await evmDAppNetworkSwitchCoordinator.run(
      requested,
      origin,
      action,
      JSON.stringify([
        accountIdentity,
        sourceChainId,
        sourceRuntimeKey,
        authorization,
        unlockEpoch
      ]),
      {
        readSettings: () => peers().network.chainEndpointSettingsCoordinator.read(),
        isChainAuthorized: async chainId => {
          const state = await dappManager.getEvmNetworkState(origin)
          return state?.approvedChainIds.includes(chainId) === true
        },
        validateRequest,
        commitCustomNetwork: async network => {
          await context.multichainRuntime.updateChainEndpointSettings(async () => {
            await validateRequest()
            return peers().network.chainEndpointSettingsCoordinator.saveCustomEvmNetwork(
              network,
              undefined,
              validateRequest
            )
          })
        },
        commitActiveChain: (chainId, site, approvedByUser) =>
          commitEvmDAppActiveChain(
            chainId,
            site,
            approvedByUser,
            networkState?.activeChainId ?? null,
            authorizationRevision,
            validateRequest
          ),
        requestApproval: async (approvalOrigin, approvalAction, data) => {
          const executionMode =
            account.currentWalletId && account.currentAccountId
              ? (
                  await dappExecutionModeCoordinator.read({
                    network: DEFAULT_NETWORK,
                    keyDomainId: account.currentWalletId,
                    accountId: account.currentAccountId
                  })
                ).mode
              : 'main'
          await validateRequest()
          return dappHandler.requestExternalApproval(approvalOrigin, approvalAction, {
            ...data,
            executionMode,
            ...(tabInfo.favIconUrl === undefined ? {} : { favicon: tabInfo.favIconUrl }),
            ...(tabInfo.pageUrl === undefined ? {} : { faviconPageUrl: tabInfo.pageUrl })
          })
        }
      }
    )
  }

  function commitEvmDAppActiveChain(
    chainId: string,
    origin: string,
    approvedByUser: boolean,
    expectedActiveChainId: string | null,
    expectedRevision: number,
    validateRequest: () => Promise<void>
  ): Promise<void> {
    return accountContextTransition.runActiveOperation(async () => {
      await validateRequest()
      await dappManager.setEvmActiveChain(origin, chainId, {
        approve: approvedByUser,
        expectedActiveChainId,
        expectedRevision
      })
      context.multichainRuntime.evmDAppOrigins.invalidate(origin)
      dappHandler.cancelPendingApprovals(origin, 'evm')
      const handler = await context.multichainRuntime.evmDAppOrigins.get(origin)
      await handler.notifyChainChanged(Number(parseChainId(chainId).reference), origin)
      await handler.notifyAccountsChanged(origin)
      await context.multichainRuntime.multichainSessionDAppHandler?.notifySessionChanged(origin)
    })
  }

  async function ensureDAppHandlerReady(): Promise<void> {
    // Initialize if not already done (idempotent)
    await dappHandler.initialize()

    // If wallet is locked, clear permission cache and don't restore
    if (backgroundZcashWalletRuntime.isLocked()) {
      dappHandler.clearPermissions()
      return
    }

    // Restore permissions if not already done
    if (!backgroundZcashWalletRuntime.isLocked()) {
      await dappHandler.restorePermissionsFromStorage()
    }
  }

  async function handleDAppRequest(
    request: any,
    origin: string,
    tabInfo: {
      readonly title?: string
      readonly favIconUrl?: string
      readonly pageUrl?: string
    } = {}
  ): Promise<any> {
    try {
      await ensureDAppHandlerReady()

      if (request.method === 'zcash_getAccounts') {
        // This silent read needs only an attested unlock session and persisted
        // public addresses. Avoid restoring WASM here: an existing wallet sync
        // may legitimately hold the core lock while the service worker restarts.
        if (
          backgroundZcashWalletRuntime.isLocked() &&
          !(await credentialSession.hasUnlockSession())
        ) {
          return null
        }
        return dappHandler.getSilentAccounts(origin)
      }

      // Silent methods never trigger unlock
      const silentMethods = [
        'zcash_getAccounts',
        'zcash_getBalance',
        'zcash_getMaxTransfer',
        'zcash_getAddresses',
        'zcash_getPublicKey'
      ]
      const isSilentMethod = silentMethods.includes(request.method)

      if (request.method === 'zcash_requestAccounts') {
        const hasWallet = useWalletStore.getState().wallets.length > 0

        if (!hasWallet && !(await credentialLifecycle.hasActiveWalletSet())) {
          return await dappHandler.handleRequest({
            method: request.method,
            params: request.params,
            origin,
            tabInfo
          })
        }
      }

      // Non-silent methods require unlock
      if (!isSilentMethod) {
        const unlockRequired = await needsUnlock({
          hasUnlockSession: () => credentialSession.hasUnlockSession()
        })

        if (unlockRequired) {
          await peers().wallet.promptUnlock({ restoreZcashRuntime: false })
          // After unlock, continue to process the request (don't throw error)
        }
      }

      if (
        request.method === 'zcash_requestAccounts' &&
        useWalletStore.getState().wallets.length === 0
      ) {
        return dappHandler.handleRequest({
          method: request.method,
          params: request.params,
          origin,
          tabInfo
        })
      }

      // Process request
      return await dappHandler.handleRequest({
        method: request.method,
        params: request.params,
        origin,
        tabInfo
      })
    } catch (error: any) {
      console.warn('[Background] DApp request error:', error)
      throw error
    }
  }

  async function handleDAppDisconnect(origin: string): Promise<boolean> {
    try {
      await cancelAllLedgerSigning('dApp authorization changed. Review this action again.')
      await accountContextTransition.runActiveOperation(() => dappHandler.revokePermission(origin))
      return true
    } catch (error: any) {
      console.warn('Disconnect error:', error)
      throw error
    }
  }

  function createMessageHandlers(): BackgroundMessageGroups {
    return {
      parsed: [
        publishRuntimeHandlers(
          createDappConnectionHandlers({
            currentDAppEvmNetworks,
            dappExecutionModeTransitionCoordinator,
            multichainRuntime: context.multichainRuntime,
            requireActiveDAppExecutionModeScope,
            walletDAppConnection,
            walletSessionLifecycle: context.walletSessionLifecycle
          })
        ),
        publishRuntimeHandlers(createApprovalReviewHandlers()),
        publishRuntimeHandlers(createWalletChoice())
      ],
      handlerValidated: []
    }
  }

  function createProviderHandlers() {
    return publishRuntimeHandlers(
      createDappRequestHandlers({
        areNearOperationsEnabled: areNearOperationsEnabled,
        areSolanaOperationsEnabled: areSolanaOperationsEnabled,
        assertViewingKeyExportAvailable: peers().wallet.assertViewingKeyExportAvailable,
        bitcoinFeatureRuntimePolicy: bitcoinFeatureRuntimePolicy,
        dispatchDAppChainRequest,
        ensureDAppHandlerReady,
        evmFeatureRuntimePolicy: evmFeatureRuntimePolicy,
        multichainRuntime: context.multichainRuntime,
        multichainStartupReady: context.multichainStartupReady,
        notifyEvmSiteChainChanged,
        promptUnlock: peers().wallet.promptUnlock,
        trustedStorageAccessReady: context.trustedStorageAccessReady
      })
    )
  }

  function initialize() {
    createWalletConnection()
    createCurrentEvmNetworks()
    createExecutionModeTransition()
    createChainRouter()
    registerEvmDAppSendQueueNotification()
  }

  return {
    handleEvmDAppNetworkRequest,
    notifyEvmSiteChainChanged,
    notifyEvmAccountsChanged,
    ensureDAppHandlerReady,
    requireActiveDAppExecutionModeScope,
    createChainRouter,
    get dispatchDAppChainRequest() {
      return dispatchDAppChainRequest
    },
    initialize,
    createMessageHandlers,
    createProviderHandlers
  }
}
