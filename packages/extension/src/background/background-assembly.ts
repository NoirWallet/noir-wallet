import { createMessageDispatcher } from '@/background/message-dispatch'
import { createRuntimeRouteDispatcher } from '@/background/runtime/dispatch'
import { createMessageListener } from '@/background/message-listener'
import { initializeRuntimeNetwork, isRuntimeNetworkInitialized } from '@/lib/runtime-network'
import { createBackgroundContext, type BackgroundPeers } from '@/background/background-context'
import { createBackgroundWalletRuntime } from './wallet/background-wallet-runtime'
import { createBackgroundPortfolioRuntime } from './account/background-portfolio-runtime'
import { createBackgroundActivityRuntime } from './activity/background-activity-runtime'
import { createBackgroundSwapRuntime } from './swap/background-swap-runtime'
import { createBackgroundDappRuntime } from './dapp/shared/background-dapp-runtime'
import { createBackgroundNetworkRuntime } from './network/shared/background-network-runtime'
import { createBackgroundZcashTransactionRuntime } from './network/zcash/background-zcash-transaction-runtime'
import { createBackgroundPrivacyRuntime } from './network/zcash/privacy-broadcast/background-privacy-runtime'
import { createBackgroundStartupRuntime } from './platform/background-startup-runtime'
import {
  createBackgroundEvents,
  type BackgroundEventRegistrars
} from './platform/background-events'

function startBackground(register: BackgroundEventRegistrars) {
  type RuntimeListener = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void
  ) => boolean | void
  let runtimeListener: RuntimeListener | null = null
  let startupFailure: string | null = null
  const queued: {
    message: unknown
    sender: chrome.runtime.MessageSender
    sendResponse: (response?: unknown) => void
  }[] = []

  // Register before startup work. A throw while building handlers used to leave
  // Chrome with no onMessage listener, so unlock failed as a closed channel.
  register.onMessage((message, sender, sendResponse) => {
    if (startupFailure) {
      sendResponse({ error: startupFailure })
      return true
    }
    if (!runtimeListener) {
      queued.push({ message, sender, sendResponse })
      return true
    }
    try {
      return runtimeListener(message, sender, sendResponse)
    } catch (error) {
      sendResponse({
        error: error instanceof Error ? error.message : 'Unable to handle runtime message'
      })
      return true
    }
  })

  try {
    startBackgroundRuntime(register, listener => {
      runtimeListener = listener
      for (const item of queued.splice(0)) {
        let result: boolean | void = false
        try {
          result = listener(item.message, item.sender, item.sendResponse)
        } catch (error) {
          item.sendResponse({
            error: error instanceof Error ? error.message : 'Unable to handle runtime message'
          })
          continue
        }
        if (result !== true) {
          try {
            item.sendResponse()
          } catch {
            // The handler already replied, or the sender disconnected.
          }
        }
      }
    })
  } catch (error) {
    startupFailure = error instanceof Error ? error.message : 'Wallet background failed to start'
    console.error('[Background] Failed to start:', error)
    for (const item of queued.splice(0)) {
      try {
        item.sendResponse({ error: startupFailure })
      } catch {
        // The sender disconnected before the reply was delivered.
      }
    }
  }
}

function startBackgroundRuntime(
  register: BackgroundEventRegistrars,
  installRuntimeListener: (
    listener: (
      message: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void
    ) => boolean | void
  ) => void
) {
  const context = createBackgroundContext()
  const peers: BackgroundPeers = {
    get wallet() {
      return wallet
    },
    get portfolio() {
      return portfolio
    },
    get activity() {
      return activity
    },
    get swap() {
      return swap
    },
    get network() {
      return network
    },
    get dapp() {
      return dapp
    },
    get zcash() {
      return zcash
    },
    get startup() {
      return startup
    },
    get privacy() {
      return privacy
    }
  }
  const runtime = { context, peers: () => peers }
  const wallet = createBackgroundWalletRuntime(runtime)
  const portfolio = createBackgroundPortfolioRuntime(runtime)
  const activity = createBackgroundActivityRuntime(runtime)
  const swap = createBackgroundSwapRuntime(runtime)
  const network = createBackgroundNetworkRuntime(runtime)
  const dapp = createBackgroundDappRuntime(runtime)
  const zcash = createBackgroundZcashTransactionRuntime(runtime)
  const privacy = createBackgroundPrivacyRuntime()
  const startup = createBackgroundStartupRuntime(runtime)
  const events = createBackgroundEvents(runtime)

  privacy.installRelay()
  context.resolveRuntimeNetworkReady(initializeRuntimeNetwork())
  portfolio.initialize()
  activity.initialize()
  swap.initialize()
  network.initialize()
  dapp.initialize()
  zcash.initialize()
  wallet.initialize()
  startup.initialize()

  register.onNotificationClicked(events.onNotificationClicked())
  register.onInstalled(events.onInstalled())
  register.onStartup(events.onStartup())
  register.onForegroundConnect(events.onForegroundConnect())
  register.onPortConnect(events.onPortConnect())
  register.onAlarm(events.onAlarm())
  register.onStorageChanged(events.onStorageChanged())

  // Reconcile after listeners are registered so a lock during reconciliation is observed.
  startup.reconcileCredentialSession()
  wallet.completeInitialization()
  privacy.initialize()
  zcash.completeInitialization()

  const messageGroups = [
    activity.createMessageHandlers(),
    portfolio.createMessageHandlers(),
    network.createMessageHandlers(),
    swap.createMessageHandlers(),
    zcash.createMessageHandlers(),
    startup.createMessageHandlers(),
    wallet.createMessageHandlers(),
    dapp.createMessageHandlers(),
    privacy.createMessageHandlers()
  ]

  const legacyDispatcher = createMessageDispatcher({
    parsedExtensionMessages: messageGroups.flatMap(group => group.parsed),
    handlerValidatedExtensionMessages: messageGroups.flatMap(group => group.handlerValidated),
    ledgerSigningMessages: wallet.createLedgerSigningHandlers(),
    dappProviderMessages: dapp.createProviderHandlers(),
    isRestarting: () => context.restart.isRequired(),
    prewarmNym: () => privacy.prewarmNym()
  })
  const runtimeDispatcher = createRuntimeRouteDispatcher({
    isRestarting: () => context.restart.isRequired(),
    prewarmNym: () => privacy.prewarmNym()
  })
  const handleRuntimeMessage: typeof legacyDispatcher = (message, sender, sendResponse) => {
    const routed = runtimeDispatcher(message, sender, sendResponse)
    if (routed !== false) return routed
    return legacyDispatcher(message, sender, sendResponse)
  }

  const onMessage = createMessageListener({
    handleRuntimeMessage,
    isRuntimeReady: () => isRuntimeNetworkInitialized() && context.multichainRuntime.key !== '',
    waitUntilReady: () =>
      Promise.all([context.networkServicesReady, context.multichainRuntime.ready]),
    reportInitializationFailure: error =>
      console.warn('[Background] Runtime message rejected during initialization:', error)
  })

  installRuntimeListener(onMessage)
  register.onSuspend?.(network.onSuspend)
}

export function createBackground(register: BackgroundEventRegistrars) {
  return {
    start() {
      startBackground(register)
    }
  }
}
