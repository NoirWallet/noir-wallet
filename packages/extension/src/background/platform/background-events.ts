import { ANALYTICS_EVENTS, trackEvent } from '@/background/platform/analytics/reporter'
import { ASSET_PRICE_PORT } from '@/core/prices/asset-price-channel'
import { getOwnExtensionSenderContext, isRuntimeRecord } from '@/lib/runtime-message-security'
import {
  handleForegroundZcashProbe,
  runPeriodicBalanceSync
} from '@/background/network/zcash/balance-sync-runtime'
import type { BackgroundContext, BackgroundPeers } from '@/background/background-context'

export interface BackgroundEventRegistrars {
  readonly onNotificationClicked: typeof chrome.notifications.onClicked.addListener
  readonly onInstalled: typeof chrome.runtime.onInstalled.addListener
  readonly onSuspend?: typeof chrome.runtime.onSuspend.addListener
  readonly onStartup: typeof chrome.runtime.onStartup.addListener
  readonly onForegroundConnect: typeof chrome.runtime.onConnect.addListener
  readonly onPortConnect: typeof chrome.runtime.onConnect.addListener
  readonly onAlarm: typeof chrome.alarms.onAlarm.addListener
  readonly onStorageChanged: typeof chrome.storage.onChanged.addListener
  readonly onMessage: typeof chrome.runtime.onMessage.addListener
}

export function createBackgroundEvents(deps: {
  readonly context: BackgroundContext
  readonly peers: () => BackgroundPeers
}) {
  const { context, peers } = deps

  function onNotificationClicked(): Parameters<
    BackgroundEventRegistrars['onNotificationClicked']
  >[0] {
    return id => {
      void peers()
        .activity.notifications.open(id)
        .catch(() => {})
    }
  }

  function onInstalled(): Parameters<BackgroundEventRegistrars['onInstalled']>[0] {
    return details => {
      if (details.reason === 'install') {
        trackEvent(ANALYTICS_EVENTS.EXTENSION_INSTALLED)
      } else if (details.reason === 'update') {
        trackEvent(ANALYTICS_EVENTS.EXTENSION_UPDATED, {
          params: { previous_version: details.previousVersion }
        })
      }

      if (details.reason === 'install' || details.reason === 'update') {
        peers().zcash.silentInitializeWasm().catch(console.warn)
      }
    }
  }

  function onStartup(): Parameters<BackgroundEventRegistrars['onStartup']>[0] {
    return () => {
      peers().zcash.silentInitializeWasm().then(runPeriodicBalanceSync).catch(console.warn)
    }
  }

  function onForegroundConnect(): Parameters<BackgroundEventRegistrars['onForegroundConnect']>[0] {
    return handleForegroundZcashProbe
  }

  function onPortConnect(): Parameters<BackgroundEventRegistrars['onPortConnect']>[0] {
    return port => {
      // sendMessage closes its channel when unlock waits on the offscreen worker.
      // This port stays open and carries the unlock result instead.
      if (port.name === 'wallet-keepalive' || port.name === 'wallet-unlock') {
        if (
          !port.sender ||
          getOwnExtensionSenderContext(port.sender, chrome.runtime.id) !== 'extension-page'
        ) {
          port.disconnect()
          return
        }
        // The popup opens a keepalive port for the whole form. It must not
        // install an unlock handler, or a later message can start unlock twice.
        if (port.name === 'wallet-keepalive') return
        // Listen before any postMessage. A message the popup sends in the same
        // turn as connect() is delivered to this listener; a READY we send
        // first can arrive before the popup is listening and be dropped.
        let started = false
        port.onMessage.addListener(message => {
          if (started) return
          if (
            !isRuntimeRecord(message) ||
            message.type !== 'wallet/unlock' ||
            typeof message.password !== 'string' ||
            message.password.length === 0 ||
            new TextEncoder().encode(message.password).byteLength > 1024 * 1024
          ) {
            port.postMessage({ error: 'Invalid unlock request' })
            return
          }
          started = true
          const password = message.password
          void context.walletSessionLifecycle
            .unlockWallet(password)
            .then(result => {
              try {
                port.postMessage(JSON.parse(JSON.stringify(result)))
              } catch {
                port.postMessage({ error: 'Wallet background could not return this result' })
              }
            })
            .catch(error => {
              const failure =
                error instanceof Error && error.message
                  ? error.message
                  : 'Unable to unlock wallet. Please try again.'
              try {
                port.postMessage({ error: failure })
              } catch {
                // The popup closed.
              }
            })
        })
        try {
          port.postMessage({ type: 'wallet/unlock-ready' })
        } catch {
          port.disconnect()
        }
        return
      }
      if (context.balanceStore.attach(port)) return
      if (port.name !== ASSET_PRICE_PORT) return
      if (
        !port.sender ||
        getOwnExtensionSenderContext(port.sender, chrome.runtime.id) !== 'extension-page'
      ) {
        port.disconnect()
        return
      }
      let disconnected = false
      port.onDisconnect.addListener(() => {
        disconnected = true
      })
      void peers()
        .portfolio.assetPriceStore.then(store => {
          if (!disconnected) store.attach(port)
        })
        .catch(() => {
          if (!disconnected) port.disconnect()
        })
    }
  }

  function onAlarm(): Parameters<BackgroundEventRegistrars['onAlarm']>[0] {
    return alarm => {
      const modules = peers()
      if (modules.portfolio.handleEarlyAlarm(alarm.name)) return
      if (modules.swap.handleEarlyAlarm(alarm.name)) return
      if (modules.startup.handleEarlyAlarm(alarm.name)) return
      if (modules.network.handleEarlyAlarm(alarm.name)) return
      void context.runtimeNetworkReady
        .then(() => {
          if (modules.swap.handleAlarm(alarm.name)) return
          if (modules.wallet.handleAlarm(alarm.name)) return
          if (modules.zcash.handleAlarm(alarm.name)) return
          if (modules.network.handleAlarm(alarm.name)) return
          if (modules.activity.handleAlarm(alarm.name)) return
          modules.portfolio.handleAlarm(alarm.name)
        })
        .catch(error => {
          console.warn('[Background] Alarm skipped because network initialization failed:', error)
        })
    }
  }

  function onStorageChanged(): Parameters<BackgroundEventRegistrars['onStorageChanged']>[0] {
    return (changes, areaName) => {
      const modules = peers()
      modules.zcash.handleStorageChange(changes, areaName)
      modules.wallet.handleStorageChange(changes, areaName)
    }
  }

  return {
    onNotificationClicked,
    onInstalled,
    onStartup,
    onForegroundConnect,
    onPortConnect,
    onAlarm,
    onStorageChanged
  }
}
