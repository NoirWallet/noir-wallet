import { backgroundState, runtimeNetworkReady } from '../../bootstrap/runtime-state'
import { backgroundServices } from '../../bootstrap/services'
import { switchGlobalNetworkMode } from '../../bootstrap/network-mode'
import { getZcashAccountScopes, silentInitializeWasm } from '../../bootstrap/startup'
import { evmSigningConformanceClient } from '../../bootstrap/context'
import { SecureStorage } from '../../../core/wallet/secure-storage'
import { zcashTxMonitor } from '../../chains/zcash/zcash-tx-monitor'
import { loadTransactions } from '@/lib/indexed-db'
import { transactionRecorder } from '../../transactions/transaction-recorder'
import type { Network } from '@/types'
import {
  forwardKeyringRpcToOffscreen,
  forwardTransportPrivateFetchToOffscreen
} from '@/core/worker/client'
import { PRIVATE_TRANSPORT } from '@/config/private-transport'
import {
  handleTransportRelayMessage,
  type TransportRelayReply
} from '@/core/transport/private-fetch-relay'
import { encodeWorkerRpcError } from '@/core/worker/rpc-errors'
import { credentialSession } from '../../wallet/credential-session'
import {
  hasExactRuntimeKeys,
  isRuntimeRecord,
  parseWorkerRpcRuntimeMessage
} from '@/lib/runtime-message-security'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { authorizeMultichainExtensionCommand } from '../../settings/multichain-rpc-policy'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  computeEvmSigningPayloadFingerprint,
  type EvmSigningPreparePayload
} from '@/infrastructure/chains/evm'
import { accountContextTransition } from '../../account/account-context-transition'
import {
  applyExtensionDisplayMode,
  enqueueExtensionDisplayModeUpdate,
  getAppliedSidePanelMode,
  persistSidePanelMode
} from '../../settings/extension-display-mode'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

const MULTICHAIN_WORKER_RPC_METHODS = new Set(['multichain.execute', 'multichain.abort'])
if (__MULTICHAIN_CONFORMANCE_RPC_ENABLED__) {
  MULTICHAIN_WORKER_RPC_METHODS.add('multichain.conformance-execute')
  MULTICHAIN_WORKER_RPC_METHODS.add('multichain.conformance-restart')
}

const handleTransportPrivateFetch: RuntimeHandler = (message, sender, sendResponse) => {
  if (!PRIVATE_TRANSPORT.available) return false
  const reply = (value: TransportRelayReply) => sendResponse(value)
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
    reply({ ok: false, error: 'Unauthorized private request sender' })
    return true
  }
  void handleTransportRelayMessage(message, forwardTransportPrivateFetchToOffscreen).then(
    sendResponse
  )
  return true
}

const handleWorkerRpc: RuntimeHandler = (message, sender, sendResponse) => {
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
    sendResponse({ error: 'Unauthorized Worker RPC sender' })
    return true
  }
  let rpcMessage
  try {
    rpcMessage = parseWorkerRpcRuntimeMessage(message)
  } catch {
    sendResponse({ error: 'Invalid Worker RPC message' })
    return true
  }

  if (rpcMessage.method === 'zeroIndexer.setOptions') {
    sendResponse({ error: 'Privacy broadcast settings are Background-only' })
    return true
  }

  if (
    rpcMessage.method === 'wallet.exportViewingKey' ||
    rpcMessage.method === 'wallet.createAccount' ||
    rpcMessage.method === 'wallet.createAccountFromSession' ||
    rpcMessage.method === 'wallet.processTransparentHistory' ||
    rpcMessage.method === 'wallet.cancelTransparentHistory'
  ) {
    sendResponse({ error: 'Wallet Worker RPC is Background-only' })
    return true
  }

  if (rpcMessage.method.startsWith('multichain.')) {
    if (!MULTICHAIN_WORKER_RPC_METHODS.has(rpcMessage.method)) {
      sendResponse({ error: 'Unsupported Multichain Worker RPC method' })
      return true
    }
    if (rpcMessage.method === 'multichain.execute') {
      const authorization = authorizeMultichainExtensionCommand(rpcMessage.payload.command)
      if (!authorization.allowed) {
        sendResponse({
          error:
            authorization.reason === 'invalid-command'
              ? 'Invalid Multichain Worker command'
              : 'Multichain capability is Background-only'
        })
        return true
      }
    }
    let forwardedMethod = rpcMessage.method
    if (
      __MULTICHAIN_CONFORMANCE_RPC_ENABLED__ &&
      (rpcMessage.method === 'multichain.conformance-execute' ||
        rpcMessage.method === 'multichain.conformance-restart')
    ) {
      forwardedMethod =
        rpcMessage.method === 'multichain.conformance-execute'
          ? 'multichain.execute'
          : 'multichain.restart'
    }
    void forwardKeyringRpcToOffscreen(forwardedMethod, rpcMessage.payload)
      .then(result => sendResponse({ result }))
      .catch(error => {
        sendResponse({
          error: error instanceof Error ? error.message : 'Worker RPC routing failed'
        })
      })
    return true
  }

  if (
    __MULTICHAIN_CONFORMANCE_RPC_ENABLED__ &&
    rpcMessage.method.startsWith('session.conformance-')
  ) {
    const forwardedMethod =
      rpcMessage.method === 'session.conformance-unlock'
        ? 'session.unlock'
        : rpcMessage.method === 'session.conformance-attest'
          ? 'session.attest'
          : rpcMessage.method === 'session.conformance-lock'
            ? 'session.lock'
            : null
    if (!forwardedMethod) {
      sendResponse({ error: 'Unsupported credential session conformance method' })
      return true
    }
    void forwardKeyringRpcToOffscreen(forwardedMethod, rpcMessage.payload)
      .then(result => sendResponse({ result }))
      .catch(error => {
        sendResponse({
          error: error instanceof Error ? error.message : 'Credential session routing failed'
        })
      })
    return true
  }

  if (__MULTICHAIN_CONFORMANCE_RPC_ENABLED__ && rpcMessage.method === 'evm.conformance-poll') {
    if (!backgroundState.evmTransactionMonitor) {
      sendResponse({ error: 'EVM transaction monitor is unavailable' })
      return true
    }
    void backgroundState.evmTransactionMonitor
      .pollConformanceScopes(rpcMessage.payload.scopes)
      .then(result => sendResponse({ result }))
      .catch(error => {
        sendResponse({
          error: error instanceof Error ? error.message : 'EVM monitor poll failed'
        })
      })
    return true
  }

  if (__MULTICHAIN_CONFORMANCE_RPC_ENABLED__ && rpcMessage.method === 'evm.conformance-sign') {
    if (
      !evmSigningConformanceClient ||
      !hasExactRuntimeKeys(rpcMessage.payload, ['keyDomainId', 'signingPayload']) ||
      typeof rpcMessage.payload.keyDomainId !== 'string' ||
      !isRuntimeRecord(rpcMessage.payload.signingPayload)
    ) {
      sendResponse({ error: 'Invalid EVM signing conformance request' })
      return true
    }
    const keyDomainId = parseKeyDomainId(rpcMessage.payload.keyDomainId)
    const signingPayload = rpcMessage.payload.signingPayload as unknown as EvmSigningPreparePayload
    const conformanceClient = evmSigningConformanceClient
    void Promise.all([
      conformanceClient.prepare(keyDomainId, signingPayload),
      computeEvmSigningPayloadFingerprint(signingPayload.transaction)
    ])
      .then(async ([prepared, hostFingerprint]) => ({
        prepared,
        signed: await conformanceClient.confirm(keyDomainId, prepared.commandId),
        hostFingerprint
      }))
      .then(result => sendResponse({ result }))
      .catch(error => {
        sendResponse({
          error: error instanceof Error ? error.message : 'EVM signing conformance failed'
        })
      })
    return true
  }

  if (rpcMessage.method === 'noir-identity.sign') {
    sendResponse({ error: 'Account signing is Background-only' })
    return true
  }

  if (rpcMessage.method.startsWith('session.') || rpcMessage.method.startsWith('credential.')) {
    sendResponse({ error: 'Credential session RPC is Background-only' })
    return true
  }

  if (rpcMessage.method === 'wallet.commitSyncCheckpoint') {
    sendResponse({ error: 'Worker RPC is Background-only' })
    return true
  }

  void forwardKeyringRpcToOffscreen(rpcMessage.method, rpcMessage.payload)
    .then(result => sendResponse({ result }))
    .catch(error => {
      sendResponse(encodeWorkerRpcError(error))
    })
  return true
}

const handleKeyringWorkerRpc: RuntimeHandler = (_message, _sender, _sendResponse) => {
  return false
}

const handleZcashTransactionOutcome: RuntimeHandler = (message, sender, sendResponse) => {
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'offscreen-document') {
    sendResponse({ error: 'Unauthorized transaction outcome sender' })
    return true
  }
  void backgroundServices.multichainStartupReady
    .then(() =>
      accountContextTransition.runActiveOperation(async () => {
        const scope = getZcashAccountScopes().find(item => item.accountKey === message.accountKey)
        if (!scope || typeof message.transactionId !== 'string') return
        const transaction = (await loadTransactions(scope.accountKey)).find(
          item => item.id === message.transactionId
        )
        if (!transaction?.txHash) return
        transactionRecorder.publishBackgroundCompletion(scope.accountKey, transaction)
        void chrome.runtime
          .sendMessage({ type: 'TRANSACTION_UPDATED', accountKey: scope.accountKey })
          .catch(() => {})
        await zcashTxMonitor.restoreStuckWithdrawals([scope])
        if (transaction.type === 'swap') {
          await backgroundServices.rheaSwapTransactionMonitor?.restorePendingZcashSwaps([scope])
        }
      })
    )
    .then(() => sendResponse({ success: true }))
    .catch(() => sendResponse({ error: 'Transaction monitoring deferred' }))
  return true
}

const handleOffscreenReady: RuntimeHandler = (_message, sender, sendResponse) => {
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'offscreen-document') {
    sendResponse({ error: 'Unauthorized Offscreen ready sender' })
    return true
  }
  return false
}

const handlePortfolioUpdated: RuntimeHandler = (_message, _sender, _sendResponse) => {
  return false
}

const handleSetExtensionDisplayMode: RuntimeHandler = (message, _sender, sendResponse) => {
  if (typeof message.sidePanelMode !== 'boolean') {
    sendResponse({ success: false, error: 'Invalid extension display mode' })
    return true
  }

  const updateDisplayMode = async () => {
    // Chrome can destroy the side-panel page as soon as it is disabled, so
    // renew activity in Background instead of relying on the page's event handler.
    const lastUserActivityAt = Date.now()
    await credentialSession.touch(lastUserActivityAt)
    await chrome.storage.local.set({
      [SecureStorage.LAST_ACTIVITY_KEY]: lastUserActivityAt
    })

    const previousMode = getAppliedSidePanelMode()
    if (message.sidePanelMode) {
      await applyExtensionDisplayMode(true)
      try {
        await persistSidePanelMode(true)
      } catch (error) {
        await applyExtensionDisplayMode(previousMode).catch(() => {})
        throw error
      }
      return
    }

    // Disabling the panel can destroy the sender page immediately. Persist
    // first so the next toolbar click reliably restores popup mode.
    await persistSidePanelMode(false)
    try {
      await applyExtensionDisplayMode(false)
    } catch (error) {
      await Promise.allSettled([
        persistSidePanelMode(previousMode),
        applyExtensionDisplayMode(previousMode)
      ])
      throw error
    }
  }

  enqueueExtensionDisplayModeUpdate(updateDisplayMode)
    .then(() => sendResponse({ success: true, sidePanelMode: getAppliedSidePanelMode() }))
    .catch(error => {
      sendResponse({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to change extension display mode'
      })
    })
  return true
}

const handleGetExtensionDisplayMode: RuntimeHandler = (_message, _sender, sendResponse) => {
  enqueueExtensionDisplayModeUpdate(async () => getAppliedSidePanelMode())
    .then(sidePanelMode => sendResponse({ success: true, sidePanelMode }))
    .catch(error => {
      sendResponse({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read extension display mode'
      })
    })
  return true
}

const handleGetBackgroundInitializationState: RuntimeHandler = (
  _message,
  _sender,
  sendResponse
) => {
  silentInitializeWasm()
    .then(() => sendResponse({ ready: true }))
    .catch(() => sendResponse({ ready: false }))
  return true
}

const handleGetNetworkMode: RuntimeHandler = (_message, _sender, sendResponse) => {
  void runtimeNetworkReady.then(
    networkMode =>
      sendResponse({
        result: { networkMode, restartRequired: backgroundState.networkRestartRequired }
      }),
    () => sendResponse({ error: 'Wallet network initialization failed' })
  )
  return true
}

const handleSwitchNetworkMode: RuntimeHandler = (message, _sender, sendResponse) => {
  void switchGlobalNetworkMode(message.networkMode as Network)
    .then(result => sendResponse({ result }))
    .catch(error => {
      sendResponse({
        error:
          error instanceof Error && error.message.length <= 256
            ? error.message
            : 'Network mode could not be switched'
      })
    })
  return true
}

export const platformExtensionHandlers: RuntimeHandlerMap = {
  TRANSPORT_PRIVATE_FETCH: handleTransportPrivateFetch,
  WORKER_RPC: handleWorkerRpc,
  KEYRING_WORKER_RPC: handleKeyringWorkerRpc,
  ZCASH_TRANSACTION_OUTCOME: handleZcashTransactionOutcome,
  OFFSCREEN_READY: handleOffscreenReady,
  PORTFOLIO_UPDATED: handlePortfolioUpdated
}

export const platformHandlers: RuntimeHandlerMap = {
  SET_EXTENSION_DISPLAY_MODE: handleSetExtensionDisplayMode,
  GET_EXTENSION_DISPLAY_MODE: handleGetExtensionDisplayMode,
  GET_BACKGROUND_INITIALIZATION_STATE: handleGetBackgroundInitializationState,
  GET_NETWORK_MODE: handleGetNetworkMode,
  SWITCH_NETWORK_MODE: handleSwitchNetworkMode
}
