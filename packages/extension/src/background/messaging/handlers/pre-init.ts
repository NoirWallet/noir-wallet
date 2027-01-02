import { backgroundState } from '../../bootstrap/runtime-state'
import { backgroundServices } from '../../bootstrap/services'
import { mempool } from '../../bootstrap/context'
import { handleWalletSurfaceReadyMessage } from '../../surface/wallet-surface'
import { handleEvmWalletChoiceMessage } from '../../chains/evm/evm-wallet-choice'
import { deliverDappEvent } from '../../dapp/dapp-document'
import { readWalletMetadata } from '@/lib/wallet-metadata-storage'
import { handleExtensionUpdateMessage } from '../../surface/extension-update'
import { accountContextTransition } from '../../account/account-context-transition'
import { pendingRequestsManager } from '../../surface/pending-requests'
import { hasPendingLedgerSigning } from '../../hardware/ledger-signing-coordinator'
import { syncScheduler } from '../../sync/sync-scheduler'
import { waitForHydration } from '@/store/wallet-store'
import { credentialLifecycle } from '../../wallet/credential-lifecycle'
import { enqueueWalletSessionTransition } from '../../wallet/session-transitions'
import {
  cancelKeystoneEvmSigning,
  getKeystoneEvmSigningRequest,
  hasPendingKeystoneSigning,
  submitKeystoneEvmSigningResponse
} from '../../hardware/keystone-evm-message-signing'
import {
  hasExactRuntimeKeys,
  isOwnExtensionRouteSender,
  isRuntimeRecord
} from '@/lib/runtime-message-security'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'

type RuntimeSendResponse = (response?: unknown) => void

function canRestartForUpdate(): boolean {
  return (
    !backgroundState.networkRestartRequired &&
    !backgroundState.walletLockCleanupPending &&
    !accountContextTransition.isPending &&
    !pendingRequestsManager.isPending &&
    !hasPendingLedgerSigning() &&
    !hasPendingKeystoneSigning() &&
    !syncScheduler.isTxPaused()
  )
}

export function handlePreInitRuntimeMessage(
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: RuntimeSendResponse
): boolean | undefined {
  if (isRuntimeRecord(message) && message.type === 'DAPP_REGISTER_EVENT_DOCUMENT') {
    void deliverDappEvent(message.id, sender).then(
      () => sendResponse(null),
      () => sendResponse(null)
    )
    return true
  }
  if (handleWalletSurfaceReadyMessage(message, sender)) return false
  if (
    isRuntimeRecord(message) &&
    (message.type === 'GET_KEYSTONE_EVM_DEVICE_SIGNING_REQUEST' ||
      message.type === 'SUBMIT_KEYSTONE_EVM_DEVICE_SIGNING_RESPONSE' ||
      message.type === 'CANCEL_KEYSTONE_EVM_DEVICE_SIGNING_REQUEST')
  ) {
    const { type, requestId, signatureCborBase64 } = message
    const tabId = sender.tab?.id
    const submitting = type === 'SUBMIT_KEYSTONE_EVM_DEVICE_SIGNING_RESPONSE'
    const expectedKeys = submitting
      ? ['type', 'requestId', 'signatureCborBase64']
      : ['type', 'requestId']
    if (
      sender.frameId !== 0 ||
      typeof tabId !== 'number' ||
      !isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/evm-sign') ||
      typeof requestId !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(requestId) ||
      !hasExactRuntimeKeys(message, expectedKeys) ||
      (submitting && typeof signatureCborBase64 !== 'string')
    ) {
      sendResponse({ error: 'Invalid Keystone signing request' })
      return true
    }
    if (backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending) {
      sendResponse({ error: 'Keystone signing was interrupted. Review this action again.' })
      return true
    }
    const operation =
      type === 'GET_KEYSTONE_EVM_DEVICE_SIGNING_REQUEST'
        ? getKeystoneEvmSigningRequest(requestId, tabId)
        : submitting && typeof signatureCborBase64 === 'string'
          ? submitKeystoneEvmSigningResponse(requestId, tabId, signatureCborBase64)
          : cancelKeystoneEvmSigning(requestId, tabId)
    void operation
      .then(result => sendResponse({ result: result ?? true }))
      .catch(error =>
        sendResponse({ error: error instanceof Error ? error.message : 'Keystone signing failed' })
      )
    return true
  }
  if (isRuntimeRecord(message) && message.type === 'SWAP_APPROVAL_SIGNED') {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'service-worker') return false
    sendResponse({ error: 'Unauthorized Swap continuation sender' })
    return true
  }
  if (isRuntimeRecord(message) && message.type === 'CONTINUE_SWAP_IN_PANEL') {
    const windowId = sender.tab?.windowId
    if (
      !hasExactRuntimeKeys(message, ['type', 'transactionId']) ||
      !(
        isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/ledger-sign') ||
        isOwnExtensionRouteSender(sender, chrome.runtime.id, '/hardware/evm-sign')
      ) ||
      typeof windowId !== 'number' ||
      !Number.isInteger(windowId) ||
      typeof message.transactionId !== 'string' ||
      message.transactionId.length === 0 ||
      message.transactionId.length > 128 ||
      message.transactionId.trim() !== message.transactionId
    ) {
      sendResponse({ error: 'Unauthorized Swap continuation sender' })
      return true
    }
    void chrome.runtime
      .sendMessage({
        type: 'SWAP_APPROVAL_SIGNED',
        transactionId: message.transactionId,
        windowId
      })
      .then(
        handled => sendResponse({ result: handled === true }),
        () => sendResponse({ result: false })
      )
    return true
  }
  if (handleExtensionUpdateMessage(message, sender, sendResponse, canRestartForUpdate)) return true

  if (mempool.handleMessage(message, sender, sendResponse)) return true

  // Selecting another wallet must not wait for Noir's wallet or WASM initialization.
  if (isRuntimeRecord(message) && handleEvmWalletChoiceMessage(message, sender, sendResponse)) {
    return true
  }
  return undefined
}

export function handleActiveWalletPresenceMessage(
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: RuntimeSendResponse
): boolean | undefined {
  if (!(isRuntimeRecord(message) && message.type === 'GET_ACTIVE_WALLET_PRESENCE')) {
    return undefined
  }
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
    sendResponse({ error: 'Unauthorized runtime message sender' })
    return true
  }
  const readHasWallet = async () => {
    await backgroundServices.walletMetadataReady
    await waitForHydration()
    if (
      (await readWalletMetadata())?.state.wallets.length ||
      (await credentialLifecycle.hasActiveWalletSet())
    )
      return true
    await credentialLifecycle.assertWalletSetupAvailable()
    return false
  }
  const wiping = backgroundServices.walletCleanupCoordinator.isWiping()
  void (wiping ? readHasWallet() : enqueueWalletSessionTransition(readHasWallet)).then(
    hasWallet =>
      sendResponse({
        hasWallet,
        wiping: backgroundServices.walletCleanupCoordinator.isWiping()
      }),
    () => sendResponse({ error: 'Wallet status unavailable' })
  )
  return true
}
