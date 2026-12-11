import {
  getOwnExtensionSenderContext,
  parseWorkerRpcRuntimeMessage,
  hasExactRuntimeKeys,
  isRuntimeRecord
} from '@/lib/runtime-message-security'
import { authorizeMultichainExtensionCommand } from '../wallet/multichain-rpc-policy'
import { forwardKeyringRpcToOffscreen } from '@/core/worker/client'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  type EvmSigningPreparePayload,
  computeEvmSigningPayloadFingerprint
} from '@/infrastructure/chains/evm'
import { encodeWorkerRpcError } from '@/core/worker/rpc-errors'
import { accountContextTransition } from '../account/account-context-transition'
import { loadTransactions } from '@/lib/indexed-db'
import { zcashTxMonitor } from '../network/zcash/zcash-tx-monitor'
import type { MessageHandlers, MessageHandler } from '../message-dispatch'
import type { AccountScope } from '@/core/wallet/account-scope'
import type { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import type { BackgroundMultichainRuntime } from '../network/shared/multichain-runtime'
import type { RheaSwapTransactionMonitor } from '@/services/swap/dispatch'

interface Dependencies {
  MULTICHAIN_WORKER_RPC_METHODS: ReadonlySet<string>
  evmSigningConformanceClient: Pick<EvmMultichainSigningClient, 'prepare' | 'confirm'> | null
  getZcashAccountScopes: () => readonly AccountScope[]
  multichainRuntime: Pick<BackgroundMultichainRuntime, 'evmTransactionMonitor'>
  multichainStartupReady: Promise<void>
  rheaSwapTransactionMonitor: Pick<RheaSwapTransactionMonitor, 'restorePendingZcashSwaps'> | null
}

export function createWorkerHandlers({
  MULTICHAIN_WORKER_RPC_METHODS,
  evmSigningConformanceClient,
  getZcashAccountScopes,
  multichainRuntime,
  multichainStartupReady,
  rheaSwapTransactionMonitor
}: Dependencies) {
  const passToListener: MessageHandler = (_message, _sender, _sendResponse) => {
    return false
  }
  return {
    'platform/worker/rpc||'(message, sender, sendResponse) {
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

      if (rpcMessage.method === 'wallet.exportViewingKey') {
        sendResponse({ error: 'Viewing key Worker RPC is Background-only' })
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
        if (!multichainRuntime.evmTransactionMonitor) {
          sendResponse({ error: 'EVM transaction monitor is unavailable' })
          return true
        }
        void multichainRuntime.evmTransactionMonitor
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
        const signingPayload = rpcMessage.payload
          .signingPayload as unknown as EvmSigningPreparePayload
        void Promise.all([
          evmSigningConformanceClient.prepare(keyDomainId, signingPayload),
          computeEvmSigningPayloadFingerprint(signingPayload.transaction)
        ])
          .then(async ([prepared, hostFingerprint]) => ({
            prepared,
            signed: await evmSigningConformanceClient.confirm(keyDomainId, prepared.commandId),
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

      if (rpcMessage.method.startsWith('session.') || rpcMessage.method.startsWith('credential.')) {
        sendResponse({ error: 'Credential session RPC is Background-only' })
        return true
      }

      void forwardKeyringRpcToOffscreen(rpcMessage.method, rpcMessage.payload)
        .then(result => sendResponse({ result }))
        .catch(error => {
          sendResponse(encodeWorkerRpcError(error))
        })
      return true
    },
    'platform/keyring/rpc||'(_message, _sender, _sendResponse) {
      return false
    },
    'platform/worker/tx-outcome||zcash'(message, sender, sendResponse) {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'offscreen-document') {
        sendResponse({ error: 'Unauthorized transaction outcome sender' })
        return true
      }
      void multichainStartupReady
        .then(() =>
          accountContextTransition.runActiveOperation(async () => {
            const scope = getZcashAccountScopes().find(
              item => item.accountKey === message.accountKey
            )
            if (!scope || typeof message.transactionId !== 'string') return
            const transaction = (await loadTransactions(scope.accountKey)).find(
              item => item.id === message.transactionId
            )
            if (!transaction?.txHash) return
            void chrome.runtime
              .sendMessage({
                type: 'activity/completed',
                chain: 'zcash',
                accountKey: scope.accountKey,
                transactionId: transaction.id,
                txHash: transaction.txHash
              })
              .catch(() => {})
            void chrome.runtime
              .sendMessage({ type: 'activity/updated', accountKey: scope.accountKey })
              .catch(() => {})
            await zcashTxMonitor.restoreStuckWithdrawals([scope])
            if (transaction.type === 'swap') {
              await rheaSwapTransactionMonitor?.restorePendingZcashSwaps([scope])
            }
          })
        )
        .then(() => sendResponse({ success: true }))
        .catch(() => sendResponse({ error: 'Transaction monitoring deferred' }))
      return true
    },
    'platform/offscreen/ready||'(_message, sender, sendResponse) {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'offscreen-document') {
        sendResponse({ error: 'Unauthorized Offscreen ready sender' })
        return true
      }
      return false
    },
    'account/assets/updated||'(_message, _sender, _sendResponse) {
      return false
    },
    'dapp/approval-result||': passToListener,
    'dapp/fee|tier|': passToListener,
    'dapp/fee|selection|evm': passToListener,
    'dapp/fee|previews|evm': passToListener,
    'dapp/fee|privacy|evm': passToListener,
    'hardware/sign-result||': passToListener,
    'wallet/unlock-success||': passToListener,
    'wallet/clear-init||': passToListener,
    'wallet/reconcile||': passToListener,
    'network/sync|abort-wallet|': passToListener,
    'network/sync|clear-abort|': passToListener
  } satisfies MessageHandlers
}
