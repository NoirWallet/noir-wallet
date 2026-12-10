import { dappHandler } from '@/background/dapp/dapp-handler'
import { evmDAppOperationStore } from '@/background/dapp/evm-dapp-operation-store'
import { backgroundZcashWalletRuntime } from '@/background/wallet/zcash-wallet-runtime'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { needsUnlock } from '@/lib/lock-utils'
import { useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { credentialLifecycle } from '@/background/wallet/credentials/credential-lifecycle'
import { credentialSession } from '@/background/wallet/credentials/credential-session'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'
import { accountContextTransition } from '@/background/wallet/account-context-transition'
import { WalletDAppConnectionCoordinator } from '@/background/dapp/wallet-dapp-connection'
import {
  CurrentDAppEvmNetworkCoordinator,
  type CurrentDAppEvmNetworkState
} from '@/background/dapp/wallet-dapp-evm-networks'
import { type ParsedEip1193ChainRequest, Eip1193ProviderError } from '@/core/dapp/eip1193'
import { createDAppChainRouter } from '@/background/dapp/chain-router'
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
} from '@/background/dapp/dapp-execution-mode'
import { cancelAllLedgerSigning } from '@/background/hardware/ledger-signing-coordinator'

interface Dependencies {
  readonly chainEndpointSettingsCoordinator: import('@/background/network/chain-endpoint-settings').ChainEndpointSettingsCoordinator
  readonly evmDAppNetworkSwitchCoordinator: import('@/background/dapp/evm-dapp-network-switch').EvmDAppNetworkSwitchCoordinator
  readonly multichainRuntime: import('@/background/network/multichain-runtime').BackgroundMultichainRuntime
  readonly multichainStartupReady: Promise<void>
  readonly promptUnlock: (options?: { readonly restoreZcashRuntime?: boolean }) => Promise<void>
}

export function createBackgroundDappRuntime(deps: Dependencies) {
  function createWalletConnection() {
    const walletDAppConnection = new WalletDAppConnectionCoordinator({
      getCurrentTabDApp: () => dappManager.getCurrentTabDAppForWallet(),
      getConnection: origin => dappManager.getConnection(origin),
      loadActiveAccount: () =>
        deps.multichainRuntime.accountNetworksCoordinator.readActiveAccount(),
      getEvmChainId: async dapp =>
        (await deps.multichainRuntime.evmDAppOrigins.get(dapp.origin)).getCaip2ChainId(),
      getZcashChainId: () => getZcashChainId(DEFAULT_NETWORK),
      connectEvm: async origin =>
        (await deps.multichainRuntime.evmDAppOrigins.get(origin)).connectCurrentAccountToDApp(
          origin
        ),
      connectZcash: origin => dappHandler.connectCurrentAccountToDApp(origin),
      connectSession: (origin, chainIds, account) =>
        dappManager.addCaip25AuthorizedAccount(origin, chainIds, account),
      notifyChainAccountsChanged: async (origin, chainIds) => {
        const evm = await deps.multichainRuntime.evmDAppOrigins.get(origin)
        if (chainIds.includes(evm.getCaip2ChainId())) {
          await evm.notifyAccountsChanged(origin)
        }
        if (chainIds.includes(getBitcoinChainId(DEFAULT_NETWORK))) {
          await deps.multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged(origin)
        }
        if (
          deps.multichainRuntime.solanaDAppHandler &&
          chainIds.includes(resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK).chainId)
        ) {
          await deps.multichainRuntime.solanaDAppHandler.notifyAccountsChanged(origin)
        }
        if (
          deps.multichainRuntime.nearDAppHandler &&
          chainIds.includes(resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId)
        ) {
          await deps.multichainRuntime.nearDAppHandler.notifyAccountsChanged(origin)
        }
      },
      notifySessionChanged: async origin => {
        await deps.multichainRuntime.multichainSessionDAppHandler?.notifySessionChanged(origin)
      },
      runActiveOperation: async operation => {
        await rehydrateWalletStore()
        await deps.multichainRuntime.ready
        return accountContextTransition.runActiveOperation(operation)
      }
    })
    return walletDAppConnection
  }

  function createCurrentEvmNetworks() {
    const currentDAppEvmNetworks = new CurrentDAppEvmNetworkCoordinator({
      read: async (): Promise<CurrentDAppEvmNetworkState | null> => {
        await rehydrateWalletStore()
        const dapp = await dappManager.getCurrentTabDApp()
        if (!dapp) return null
        const wallet = useWalletStore.getState()
        const active = await deps.multichainRuntime.accountNetworksCoordinator.readActiveAccount()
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
          await deps.multichainRuntime.evmDAppOrigins.get(dapp.origin)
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
          await deps.chainEndpointSettingsCoordinator.read()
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
            runtimeKey: deps.multichainRuntime.currentDAppEvmRuntimeGeneration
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
        const handler = await deps.multichainRuntime.evmDAppOrigins.get(connection.origin)
        await handler.notifyAccountsChanged(connection.origin)
      })
    )
  }

  async function notifyEvmSiteChainChanged(origin: string, previousChainId: string): Promise<void> {
    const handler = await deps.multichainRuntime.evmDAppOrigins.get(origin)
    const chainId = handler.getCaip2ChainId()
    if (chainId === previousChainId) return
    await handler.notifyChainChanged(Number(parseChainId(chainId).reference), origin)
    await handler.notifyAccountsChanged(origin)
  }

  async function requireActiveDAppExecutionModeScope(): Promise<DAppExecutionModeScope> {
    const account = await deps.multichainRuntime.accountNetworksCoordinator.readActiveAccount()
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
    void deps.multichainStartupReady
      .then(() => deps.multichainRuntime.ready)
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
            deps.multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged({
              storedAuthorizationOnly: true
            })
          ])
        })
      )
      .catch(() => {})
  }

  function createExecutionModeTransition() {
    const dappExecutionModeTransitionCoordinator = new DAppExecutionModeTransitionCoordinator(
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
            await deps.multichainRuntime.evmTransferRouter?.rejectForScope(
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
    const dispatchDAppChainRequest = createDAppChainRouter({
      get evm() {
        return deps.multichainRuntime.evmDAppOrigins
      },
      get bitcoin() {
        return deps.multichainRuntime.bitcoinDAppHandler
      },
      get solana() {
        return deps.multichainRuntime.solanaDAppHandler
      },
      get near() {
        return deps.multichainRuntime.nearDAppHandler
      },
      notifySessionChanged: origin =>
        deps.multichainRuntime.multichainSessionDAppHandler?.notifySessionChanged(origin),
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
    const runtime = await deps.multichainRuntime.evmDAppOrigins.get(origin)
    const networkState = await dappManager.getEvmNetworkState(origin)
    const account = useWalletStore.getState()
    const accountIdentity = [
      account.currentWalletId,
      account.currentAccountId,
      account.currentNetwork
    ]
    const sourceChainId = runtime.getCaip2ChainId()
    const sourceRuntimeKey = deps.multichainRuntime.key
    const sourceRuntimeGeneration = deps.multichainRuntime.currentDAppEvmRuntimeGeneration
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
        sourceRuntimeKey !== deps.multichainRuntime.key ||
        sourceRuntimeGeneration !== deps.multichainRuntime.currentDAppEvmRuntimeGeneration ||
        sourceChainId !==
          (await deps.multichainRuntime.evmDAppOrigins.get(origin)).getCaip2ChainId() ||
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
    await deps.evmDAppNetworkSwitchCoordinator.run(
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
        readSettings: () => deps.chainEndpointSettingsCoordinator.read(),
        isChainAuthorized: async chainId => {
          const state = await dappManager.getEvmNetworkState(origin)
          return state?.approvedChainIds.includes(chainId) === true
        },
        validateRequest,
        commitCustomNetwork: async network => {
          await deps.multichainRuntime.updateChainEndpointSettings(async () => {
            await validateRequest()
            return deps.chainEndpointSettingsCoordinator.saveCustomEvmNetwork(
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
      deps.multichainRuntime.evmDAppOrigins.invalidate(origin)
      dappHandler.cancelPendingApprovals(origin, 'evm')
      const handler = await deps.multichainRuntime.evmDAppOrigins.get(origin)
      await handler.notifyChainChanged(Number(parseChainId(chainId).reference), origin)
      await handler.notifyAccountsChanged(origin)
      await deps.multichainRuntime.multichainSessionDAppHandler?.notifySessionChanged(origin)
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
          await deps.promptUnlock({ restoreZcashRuntime: false })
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

  return {
    handleEvmDAppNetworkRequest,
    notifyEvmSiteChainChanged,
    notifyEvmAccountsChanged,
    ensureDAppHandlerReady,
    requireActiveDAppExecutionModeScope,
    createWalletConnection,
    createCurrentEvmNetworks,
    createExecutionModeTransition,
    createChainRouter
  }
}
