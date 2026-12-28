import { respondToAction } from '../types'
import { backgroundState } from '../../bootstrap/runtime-state'
import { backgroundServices } from '../../bootstrap/services'
import {
  currentDAppEvmNetworks,
  dappExecutionModeTransitionCoordinator,
  requireActiveDAppExecutionModeScope
} from '../../dapp/dapp-network'
import { prepareBoundIncognito } from '../../hardware/private-account'
import { dappHandler } from '../../dapp/dapp-handler'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { isSidePanelPromptSender } from '../../surface/extension-prompt-surface'
import { getApprovalContext, estimateApprovalFee } from '../../surface/approval-context'
import { rehydrateWalletStore } from '@/store/wallet-store'
import { getActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { credentialSession } from '../../wallet/credential-session'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import { accountContextTransition } from '../../account/account-context-transition'
import { type CurrentDAppEvmNetworkSelectionContext } from '../../dapp/wallet-dapp-evm-networks'
import {
  DAppExecutionModeConfirmationRequiredError,
  parseDAppExecutionModeScope,
  type DAppExecutionMode
} from '@/core/dapp/dapp-execution-mode'
import {
  dappExecutionModeCoordinator,
  readAccountIncognitoSetup,
  readDAppExecutionModeState
} from '../../dapp/dapp-execution-mode'
import { rememberAccountIncognitoSetup } from '../../wallet/incognito-setup-retention'
import { runWithSigningHost } from '../../hardware/signing-host'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

function respondWithIncognitoSetup(
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
  operation: Promise<unknown>
) {
  void operation
    .then(async result => {
      if (typeof result !== 'function') return result
      const completed = await runWithSigningHost(sender, () => result())
      void backgroundServices.balanceStore
        .refreshActive(undefined, { automatic: true })
        .catch(() => {})
      return completed
    })
    .then(setupCompleted => sendResponse({ success: true, setupCompleted }))
    .catch(error =>
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to open the Incognito address.'
      })
    )
}

async function assertIncognitoSetupScope(message: { scope: unknown }) {
  const scope = parseDAppExecutionModeScope(message.scope)
  if (scope.network !== DEFAULT_NETWORK) {
    throw new Error('Wallet network changed. Open Addresses again.')
  }
  if (backgroundState.walletLockCleanupPending || !(await credentialSession.hasUnlockSession())) {
    throw new Error('Unlock the wallet to manage Incognito addresses.')
  }
  return scope
}

const handleCompleteAccountIncognitoSetup: RuntimeHandler = (message, sender, sendResponse) => {
  respondWithIncognitoSetup(
    sender,
    sendResponse,
    accountContextTransition.runActiveOperation(async () => {
      const scope = await assertIncognitoSetupScope(message)
      const catalog = await backgroundState.accountNetworksCoordinator.readCatalog({
        deriveMissingAddresses: true
      })
      const account = catalog?.accounts.find(
        candidate =>
          candidate.walletId === scope.keyDomainId && candidate.accountId === scope.accountId
      )
      if (!account || !backgroundState.accountNetworksCoordinator.canSetupIncognito(account)) {
        throw new Error('Incognito is unavailable for this account.')
      }
      if (
        backgroundState.walletLockCleanupPending ||
        !(await credentialSession.hasUnlockSession())
      ) {
        throw new Error('Unlock the wallet to manage Incognito addresses.')
      }
      const targets = backgroundState.accountNetworksCoordinator.bindingTargets(account)
      if (targets.size) {
        return prepareBoundIncognito(
          scope,
          catalog,
          targets,
          () => !backgroundState.walletLockCleanupPending && !backgroundState.networkRestartRequired
        )
      }
      await dappExecutionModeCoordinator.completePrivateSetup(scope)
      await rememberAccountIncognitoSetup(scope)
      return true
    })
  )
  return true
}

const handleSetDappExecutionMode: RuntimeHandler = (message, _sender, sendResponse) => {
  accountContextTransition
    .runActiveOperation(async () => {
      await rehydrateWalletStore()
      const scope = await requireActiveDAppExecutionModeScope()
      const state = await dappExecutionModeTransitionCoordinator.set(
        scope,
        message.mode as DAppExecutionMode,
        {
          ...(message.confirmPrivateSetup === true ? { confirmPrivateSetup: true } : {}),
          ...(message.confirmAffectedOperations === true ? { confirmAffectedOperations: true } : {})
        }
      )
      if (message.confirmPrivateSetup === true && state.privateSetupCompleted) {
        await rememberAccountIncognitoSetup(scope)
      }
      return state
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
}

export const dapp_connectionsHandlers: RuntimeHandlerMap = {
  GET_CONNECTED_DAPPS: (_message, _sender, sendResponse) => {
    dappHandler
      .getAllConnectedDApps()
      .then(dapps => sendResponse({ dapps }))
      .catch(error => sendResponse({ error: error.message }))
    return true
  },
  GET_CURRENT_TAB_DAPP: (_message, _sender, sendResponse) => {
    backgroundServices.walletDAppConnection
      .getCurrentTabDAppStatus()
      .then(status => sendResponse(status))
      .catch(error => sendResponse({ error: error.message }))
    return true
  },
  GET_CURRENT_DAPP_EVM_NETWORKS: (_message, _sender, sendResponse) => {
    void backgroundState.multichainRuntimeReady
      .then(() => currentDAppEvmNetworks.get())
      .then(state => sendResponse({ state }))
      .catch(error =>
        sendResponse({
          error: error instanceof Error ? error.message : 'Site networks are unavailable'
        })
      )
    return true
  },
  SET_CURRENT_DAPP_EVM_NETWORK: (message, _sender, sendResponse) =>
    respondToAction(
      sendResponse,
      backgroundState.multichainRuntimeReady.then(() =>
        currentDAppEvmNetworks.set(
          message.chainId as string,
          message.selectionContext as unknown as CurrentDAppEvmNetworkSelectionContext
        )
      ),
      'Site network could not be selected',
      state => ({ success: true, state })
    ),
  GET_DAPP_EXECUTION_MODE: (_message, _sender, sendResponse) =>
    respondToAction(
      sendResponse,
      accountContextTransition.runActiveOperation(async () => {
        await rehydrateWalletStore()
        return readDAppExecutionModeState(
          await requireActiveDAppExecutionModeScope(),
          resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
        )
      }),
      'Unable to read dApp execution mode',
      state => ({ success: true, state })
    ),
  GET_ACCOUNT_INCOGNITO_SETUP: (message, sender, sendResponse) => {
    respondWithIncognitoSetup(
      sender,
      sendResponse,
      accountContextTransition.runActiveOperation(async () => {
        const scope = await assertIncognitoSetupScope(message)
        if (await dappExecutionModeCoordinator.readPrivateSetup(scope)) {
          await rememberAccountIncognitoSetup(scope)
        }
        return readAccountIncognitoSetup(
          scope,
          resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
        )
      })
    )
    return true
  },
  COMPLETE_ACCOUNT_INCOGNITO_SETUP: handleCompleteAccountIncognitoSetup,
  SET_DAPP_EXECUTION_MODE: handleSetDappExecutionMode,
  CONNECT_CURRENT_ACCOUNT_TO_DAPP: (message, _sender, sendResponse) => {
    Promise.resolve()
      .then(() => backgroundServices.walletDAppConnection.connectCurrentAccount(message.origin))
      .then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ error: error.message }))
    return true
  },
  DISCONNECT_DAPP: (message, _sender, sendResponse) => {
    accountContextTransition
      .runActiveOperation(async () => {
        // Task authorizations go first: if that fails, the site stays listed for a retry.
        await backgroundServices.taskAuthorizations.revokeOrigin(message.origin)
        await dappHandler.revokeAllPermissions(message.origin)
      })
      .then(() => sendResponse({ success: true }))
      .catch(error => sendResponse({ error: error.message }))
    return true
  },
  GET_PENDING_REQUEST: (message, _sender, sendResponse) => {
    getApprovalContext(message.requestId)
      .then(request => sendResponse({ request }))
      .catch(error => sendResponse({ error: error.message }))
    return true
  },
  ESTIMATE_APPROVAL_FEE: (message, sender, sendResponse) => {
    if (
      !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/approval') &&
      !isSidePanelPromptSender(sender, `/approval?requestId=${message.requestId}`)
    ) {
      sendResponse({ error: 'Unauthorized approval fee request' })
      return true
    }
    estimateApprovalFee(message.requestId, {
      marginalFeeZats: message.marginalFeeZats,
      feeQuoteId: message.feeQuoteId,
      feeTier: message.feeTier
    })
      .then(result => sendResponse(result))
      .catch(error => sendResponse({ error: error.message }))
    return true
  }
}
