import { dappHandler } from './dapp-handler'
import type {
  CurrentDAppEvmNetworkCoordinator,
  CurrentDAppEvmNetworkSelectionContext
} from './wallet-dapp-evm-networks'
import { accountContextTransition } from '../wallet/account-context-transition'
import { rehydrateWalletStore } from '@/store/wallet-store'
import { dappExecutionModeCoordinator, manageAccountIncognitoSetup } from './dapp-execution-mode'
import {
  type DAppExecutionMode,
  type DAppExecutionModeTransitionCoordinator,
  DAppExecutionModeConfirmationRequiredError
} from '@/core/dapp/dapp-execution-mode'
import type { MessageHandlers, MessageHandler } from '../message-dispatch'
import type { createBackgroundDappRuntime } from './background-dapp-runtime'
import type { BackgroundMultichainRuntime } from '../network/multichain-runtime'
import type { WalletDAppConnectionCoordinator } from './wallet-dapp-connection'
import type { WalletSessionLifecycle } from '../wallet/session-lifecycle'

type Dependencies = Pick<
  ReturnType<typeof createBackgroundDappRuntime>,
  'requireActiveDAppExecutionModeScope'
> & {
  currentDAppEvmNetworks: Pick<CurrentDAppEvmNetworkCoordinator, 'get' | 'set'>
  dappExecutionModeTransitionCoordinator: Pick<DAppExecutionModeTransitionCoordinator, 'set'>
  multichainRuntime: Pick<BackgroundMultichainRuntime, 'ready' | 'accountNetworksCoordinator'>
  walletDAppConnection: Pick<
    WalletDAppConnectionCoordinator,
    'getCurrentTabDAppStatus' | 'connectCurrentAccount'
  >
  walletSessionLifecycle: Pick<WalletSessionLifecycle, 'isLockCleanupPending'>
}

export function createDappConnectionHandlers({
  currentDAppEvmNetworks,
  dappExecutionModeTransitionCoordinator,
  multichainRuntime,
  requireActiveDAppExecutionModeScope,
  walletDAppConnection,
  walletSessionLifecycle
}: Dependencies) {
  const readIncognitoSetup: MessageHandler = (message, _sender, sendResponse) => {
    void manageAccountIncognitoSetup({
      requestedScope: message.scope,
      complete: message.type === 'COMPLETE_ACCOUNT_INCOGNITO_SETUP',
      readCatalog: options => multichainRuntime.accountNetworksCoordinator.readCatalog(options),
      walletSessionLifecycle
    })
      .then(setupCompleted => sendResponse({ success: true, setupCompleted }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Unable to open the Incognito address.'
        })
      )
    return true
  }
  return {
    GET_CONNECTED_DAPPS(_message, _sender, sendResponse) {
      dappHandler
        .getAllConnectedDApps()
        .then(dapps => sendResponse({ dapps }))
        .catch(error => sendResponse({ error: error.message }))
      return true
    },
    GET_CURRENT_TAB_DAPP(_message, _sender, sendResponse) {
      walletDAppConnection
        .getCurrentTabDAppStatus()
        .then(status => sendResponse(status))
        .catch(error => sendResponse({ error: error.message }))
      return true
    },
    GET_CURRENT_DAPP_EVM_NETWORKS(_message, _sender, sendResponse) {
      void multichainRuntime.ready
        .then(() => currentDAppEvmNetworks.get())
        .then(state => sendResponse({ state }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Site networks are unavailable'
          })
        )
      return true
    },
    SET_CURRENT_DAPP_EVM_NETWORK(message, _sender, sendResponse) {
      void multichainRuntime.ready
        .then(() =>
          currentDAppEvmNetworks.set(
            message.chainId as string,
            message.selectionContext as unknown as CurrentDAppEvmNetworkSelectionContext
          )
        )
        .then(state => sendResponse({ success: true, state }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Site network could not be selected'
          })
        )
      return true
    },
    GET_DAPP_EXECUTION_MODE(_message, _sender, sendResponse) {
      accountContextTransition
        .runActiveOperation(async () => {
          await rehydrateWalletStore()
          return dappExecutionModeCoordinator.read(await requireActiveDAppExecutionModeScope())
        })
        .then(state => sendResponse({ success: true, state }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Unable to read dApp execution mode'
          })
        )
      return true
    },
    GET_ACCOUNT_INCOGNITO_SETUP: readIncognitoSetup,
    COMPLETE_ACCOUNT_INCOGNITO_SETUP: readIncognitoSetup,
    SET_DAPP_EXECUTION_MODE(message, _sender, sendResponse) {
      accountContextTransition
        .runActiveOperation(async () => {
          await rehydrateWalletStore()
          const scope = await requireActiveDAppExecutionModeScope()
          return dappExecutionModeTransitionCoordinator.set(
            scope,
            message.mode as DAppExecutionMode,
            {
              ...(message.confirmPrivateSetup === true ? { confirmPrivateSetup: true } : {}),
              ...(message.confirmAffectedOperations === true
                ? { confirmAffectedOperations: true }
                : {})
            }
          )
        })
        .then(state => sendResponse({ success: true, state }))
        .catch(error => {
          if (error instanceof DAppExecutionModeConfirmationRequiredError) {
            sendResponse({ error: error.message, code: error.code, impact: error.impact })
            return
          }
          sendResponse({
            error: error instanceof Error ? error.message : 'Unable to change dApp execution mode'
          })
        })
      return true
    },
    CONNECT_CURRENT_ACCOUNT_TO_DAPP(message, _sender, sendResponse) {
      Promise.resolve()
        .then(() => walletDAppConnection.connectCurrentAccount(message.origin))
        .then(() => sendResponse({ success: true }))
        .catch(error => sendResponse({ error: error.message }))
      return true
    },
    DISCONNECT_DAPP(message, _sender, sendResponse) {
      accountContextTransition
        .runActiveOperation(() => dappHandler.revokeAllPermissions(message.origin))
        .then(() => sendResponse({ success: true }))
        .catch(error => sendResponse({ error: error.message }))
      return true
    }
  } satisfies MessageHandlers
}
