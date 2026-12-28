import { backgroundState, runtimeNetworkReady } from '../bootstrap/runtime-state'
import { backgroundServices } from '../bootstrap/services'
import { refreshIntentsProtocolAssets } from '../bootstrap/multichain-runtime'
import { routeConfidentialFundingMessage } from '../dapp/shield/shield-runtime'
import { handleDiagnosticLogMessage } from '@/lib/logger'
import { isRuntimeNetworkInitialized } from '@/lib/runtime-network'
import {
  getOwnExtensionSenderContext,
  isRuntimeRecord,
  isTrustedRuntimeMessageSender,
  isTrustedExtensionSender,
  parseTrustedExtensionRuntimeMessage
} from '@/lib/runtime-message-security'
import { routeTaskFundingMessage } from '../task/task-funding'
import { handleActiveWalletPresenceMessage, handlePreInitRuntimeMessage } from './handlers/pre-init'
import { contentScriptHandlers } from './handlers/content-script'
import { hardwareExtensionHandlers } from './handlers/hardware'
import { sessionHandlers } from './handlers/session'
import { handleNearAccessKeyRuntimeMessage, nearAccountHandlers } from './handlers/near-account'
import {
  handleGetNetworkMode,
  platformExtensionHandlers,
  platformHandlers
} from './handlers/platform'
import { settingsHandlers } from './handlers/settings'
import { portfolioHandlers } from './handlers/portfolio'
import { activityHandlers } from './handlers/activity'
import { swapExtensionHandlers, swapHandlers } from './handlers/swap'
import { transfers_evmHandlers } from './handlers/transfers/evm'
import { transfers_solanaHandlers } from './handlers/transfers/solana'
import { transfers_nearHandlers } from './handlers/transfers/near'
import { transfers_bitcoinHandlers } from './handlers/transfers/bitcoin'
import { dapp_connectionsHandlers } from './handlers/dapp-connections'
import { tasksHandlers } from './handlers/tasks'
import { wallet_managementHandlers } from './handlers/wallet-management'
import { accountsHandlers } from './handlers/accounts'
import { zcashExtensionHandlers, zcashHandlers } from './handlers/zcash'
import { transactionsHandlers } from './handlers/transactions'
import { dispatchRuntimeHandler, mergeHandlerMaps } from './types'

const PASS_THROUGH_TYPES = new Set([
  'DAPP_APPROVAL_RESULT',
  'DAPP_APPROVAL_SUBMIT',
  'REFRESH_SHIELD_DEPOSIT_FEE',
  'DAPP_NETWORK_FEE_TIER_CHANGE',
  'DAPP_EVM_FEE_SELECTION_CHANGE',
  'DAPP_EVM_APPROVAL_AMOUNT_CHANGE',
  'DAPP_EVM_FEE_TIER_PREVIEWS',
  'DAPP_EVM_TRANSFER_PRIVACY_CHANGE',
  'HW_SIGN_RESULT',
  'UNLOCK_SUCCESS',
  'CLEAR_WALLET_INIT_STATE',
  'RECONCILE_WALLET_STATE',
  'SYNC_ABORT_WALLET',
  'SYNC_CLEAR_ABORT'
])

const extensionHandlers = mergeHandlerMaps(
  zcashExtensionHandlers,
  swapExtensionHandlers,
  hardwareExtensionHandlers,
  platformExtensionHandlers
)

const trustedHandlers = mergeHandlerMaps(
  platformHandlers,
  settingsHandlers,
  portfolioHandlers,
  activityHandlers,
  swapHandlers,
  transfers_evmHandlers,
  transfers_solanaHandlers,
  transfers_nearHandlers,
  transfers_bitcoinHandlers,
  dapp_connectionsHandlers,
  tasksHandlers,
  wallet_managementHandlers,
  accountsHandlers,
  zcashHandlers,
  transactionsHandlers,
  sessionHandlers,
  nearAccountHandlers
)

const handleRuntimeMessage: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (
  message,
  sender,
  sendResponse
) => {
  const runtimeMessage = isRuntimeRecord(message) ? message : null
  if (!runtimeMessage || typeof runtimeMessage.type !== 'string') {
    return false
  }

  if (backgroundState.networkRestartRequired && runtimeMessage.type !== 'GET_NETWORK_MODE') {
    sendResponse({ error: 'Noir Wallet is restarting to apply the network change' })
    return true
  }

  if (runtimeMessage.type === 'GET_NETWORK_MODE') {
    if (!isTrustedRuntimeMessageSender(runtimeMessage.type, sender, chrome.runtime.id)) {
      sendResponse({ error: 'Unauthorized runtime message sender' })
      return true
    }
    try {
      parseTrustedExtensionRuntimeMessage(runtimeMessage)
    } catch {
      sendResponse({ error: 'Invalid runtime message' })
      return true
    }
    return handleGetNetworkMode(runtimeMessage, sender, sendResponse)
  }

  const contentScript = dispatchRuntimeHandler(
    contentScriptHandlers,
    runtimeMessage,
    sender,
    sendResponse
  )
  if (contentScript !== undefined) return contentScript

  if (!isTrustedExtensionSender(sender, chrome.runtime.id)) {
    if (runtimeMessage.type === 'WORKER_RPC') {
      sendResponse({ error: 'Unauthorized Worker RPC sender' })
      return true
    }
    return false
  }

  const extensionHandled = dispatchRuntimeHandler(
    extensionHandlers,
    runtimeMessage,
    sender,
    sendResponse
  )
  if (extensionHandled !== undefined) return extensionHandled

  if (PASS_THROUGH_TYPES.has(runtimeMessage.type)) {
    return false
  }

  if (!isTrustedRuntimeMessageSender(runtimeMessage.type, sender, chrome.runtime.id)) {
    sendResponse({ error: 'Unauthorized runtime message sender' })
    return true
  }

  let trustedMessage
  try {
    trustedMessage = parseTrustedExtensionRuntimeMessage(runtimeMessage)
  } catch {
    sendResponse({ error: 'Invalid or unsupported runtime message' })
    return true
  }

  const trustedHandled = dispatchRuntimeHandler(
    trustedHandlers,
    trustedMessage,
    sender,
    sendResponse
  )
  if (trustedHandled !== undefined) return trustedHandled

  if (handleNearAccessKeyRuntimeMessage(trustedMessage, sender, sendResponse)) return true

  if (
    handleDiagnosticLogMessage(
      trustedMessage,
      sendResponse,
      () => getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'offscreen-document',
      () => runtimeNetworkReady
    )
  )
    return true

  if (backgroundServices.balanceStore.route(trustedMessage, sendResponse, sender)) return true

  const routedMessage = trustedMessage as Readonly<Record<string, unknown>> & {
    readonly type: string
  }

  if (
    routeConfidentialFundingMessage(routedMessage, sender, sendResponse, {
      getCoordinator: () => backgroundState.confidentialFundingCoordinator,
      refreshIntentsProtocolAssets
    })
  ) {
    return true
  }

  if (
    routeTaskFundingMessage(
      routedMessage,
      sender,
      sendResponse,
      () => backgroundState.taskFundingLoopService
    )
  ) {
    return true
  }

  return false
}

export function registerRuntimeMessageRouter(): void {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const preInit = handlePreInitRuntimeMessage(message, sender, sendResponse)
    if (preInit !== undefined) return preInit
    if (
      isRuntimeRecord(message) &&
      (message.type === 'GET_WALLET_SESSION_STATE' ||
        message.type === 'GET_SYNC_STATE' ||
        message.type === 'GET_NETWORK_MODE')
    ) {
      return handleRuntimeMessage(message, sender, sendResponse)
    }
    if (
      isRuntimeRecord(message) &&
      message.type === 'GET_BACKGROUND_INITIALIZATION_STATE' &&
      message.includeZcashRecovery === true
    ) {
      return handleRuntimeMessage(message, sender, sendResponse)
    }
    const walletPresence = handleActiveWalletPresenceMessage(message, sender, sendResponse)
    if (walletPresence !== undefined) return walletPresence
    if (isRuntimeNetworkInitialized() && backgroundState.multichainRuntimeKey !== '') {
      return handleRuntimeMessage(message, sender, sendResponse)
    }
    void Promise.all([
      backgroundServices.backgroundNetworkServicesReady,
      backgroundState.multichainRuntimeReady
    ])
      .then(() => {
        handleRuntimeMessage(message, sender, sendResponse)
      })
      .catch(error => {
        console.warn('[Background] Runtime message rejected during initialization:', error)
        sendResponse({
          error: 'Wallet network initialization failed',
          failure: 'network_initialization_failed'
        })
      })
    return true
  })
}
