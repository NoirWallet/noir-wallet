import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { transactionMonitor } from '../../swap/transaction-monitor'
import { zcashTxMonitor } from '../../network/zcash/zcash-tx-monitor'
import type { MessageHandler } from '../../message-dispatch'
import type { ActivityMessageType } from '../message-types'
import type { ActivityMessageHandlerDeps } from './support'

type ActivityMonitorMessageType = Extract<
  ActivityMessageType,
  | 'activity/monitor|start|'
  | 'activity/monitor|stop|'
  | 'activity/monitor|zcash-start|'
  | 'activity/monitor|recheck|'
  | 'activity/monitor|recheck-fast|'
>

export function createActivityMonitor(deps: ActivityMessageHandlerDeps) {
  const { crossChainMonitors, multichainRuntime } = deps
  return {
    'activity/monitor|start|'(message, _sender, sendResponse) {
      transactionMonitor
        .addTransaction(message.swap)
        .then(() => sendResponse({ success: true }))
        .catch(err =>
          sendResponse({
            success: false,
            error: err instanceof Error ? err.message : 'Failed to start transaction monitor'
          })
        )
      return true
    },
    'activity/monitor|stop|'(message, _sender, sendResponse) {
      if (!message.depositAddress) return false
      transactionMonitor
        .removeTransaction(message.depositAddress)
        .then(() => sendResponse({ success: true }))
        .catch(err =>
          sendResponse({
            success: false,
            error: err instanceof Error ? err.message : 'Failed to stop transaction monitor'
          })
        )
      return true
    },
    'activity/monitor|zcash-start|'(message, _sender, sendResponse) {
      if (!message.tx) return false
      zcashTxMonitor.addTransaction(message.tx).catch(console.warn)
      sendResponse({ success: true })
      return true
    },
    'activity/monitor|recheck|'(message, _sender, sendResponse) {
      void crossChainMonitors.recheckPending(message.accountKey).then(sendResponse)
      return true
    },
    'activity/monitor|recheck-fast|'(message, _sender, sendResponse) {
      const evmOnly = message.family === 'evm'
      const monitors = evmOnly
        ? [multichainRuntime.evmTransactionMonitor?.handleAlarm() ?? Promise.resolve(null)]
        : [
            multichainRuntime.evmTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
            multichainRuntime.solanaTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
            multichainRuntime.nearTransactionMonitor?.handleAlarm() ?? Promise.resolve(null),
            multichainRuntime.nearIntentsTransactionMonitor?.handleAlarm() ?? Promise.resolve(null)
          ]
      void Promise.allSettled(monitors).then(async results => {
        for (const result of results) {
          if (result.status === 'rejected') {
            console.warn('[Transaction Monitor] Fast foreground recheck failed:', result.reason)
          }
        }

        sendResponse({ success: results.every(result => result.status === 'fulfilled') })
      })
      return true
    }
  } satisfies Record<ActivityMonitorMessageType, MessageHandler>
}

export const monitorRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'activity/monitor',
    auth: 'session',
    action: 'start',
    chain: '',
    handler: 'activity/monitor|start|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'activity/monitor',
    auth: 'session',
    action: 'stop',
    chain: '',
    handler: 'activity/monitor|stop|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'activity/monitor',
    auth: 'session',
    action: 'zcash-start',
    chain: '',
    handler: 'activity/monitor|zcash-start|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'activity/monitor',
    auth: 'session',
    action: 'recheck',
    chain: '',
    handler: 'activity/monitor|recheck|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'activity/monitor',
    auth: 'session',
    action: 'recheck-fast',
    chain: '',
    handler: 'activity/monitor|recheck-fast|',
    parsed: true,
    keepPayloadAction: false
  }
]
