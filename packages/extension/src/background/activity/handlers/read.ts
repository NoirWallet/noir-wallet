import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import type { ActivityReadOptions } from '@/infrastructure/activity/activity-coordinator'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { observeActivityReceipts } from '../../platform/analytics/observations'
import type { MessageHandler } from '../../message-dispatch'
import { readZcashTransparentDiscoveries } from '../../network/zcash/zcash-receive-confirmations'
import type { ActivityMessageType } from '../message-types'
import { runtimeFailure } from '@/background/runtime/response'
import type { ActivityMessageHandlerDeps } from './support'

interface ActivityAction {
  readonly action?: 'read' | 'refresh'
}

interface ActivityMessage extends ActivityAction {
  readonly executionMode?: ActivityReadOptions['accountMode']
  readonly chainIds?: ActivityReadOptions['chainIds']
  readonly historyPageCount?: number
  readonly protocolProvider?: ActivityReadOptions['protocolProvider']
}

type ActivityReadMessageType = Extract<
  ActivityMessageType,
  'activity/read||' | 'activity/read/bitcoin||'
>

export function createActivityRead(deps: ActivityMessageHandlerDeps) {
  return {
    'activity/read||'(message: ActivityMessage, _sender, sendResponse) {
      void deps
        .getCoordinator()
        .readActive({
          includeSupplemental: message.action !== 'read',
          accountMode: message.executionMode ?? 'all',
          chainIds: Array.isArray(message.chainIds) ? message.chainIds : undefined,
          historyPageCount: message.historyPageCount,
          protocolProvider: message.protocolProvider
        })
        .then(result => {
          if (result && message.action !== 'read') {
            void Promise.allSettled([deps.readPrices(), deps.readPortfolio()])
              .then(([prices, portfolio]) =>
                observeActivityReceipts(
                  result.scope,
                  result.items,
                  prices.status === 'fulfilled' ? prices.value : undefined,
                  portfolio.status === 'fulfilled' ? (portfolio.value?.assets ?? []) : []
                )
              )
              .catch(() => {})
          }
          const zcashDiscoveryTxids =
            result && !message.protocolProvider && message.executionMode !== 'private'
              ? readZcashTransparentDiscoveries(
                  DEFAULT_NETWORK,
                  result.scope.keyDomainId,
                  result.scope.accountId
                )
              : []
          sendResponse(zcashDiscoveryTxids.length ? { ...result, zcashDiscoveryTxids } : result)
        })
        .catch(error => {
          console.warn(
            '[Background] Activity request failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
          sendResponse(runtimeFailure(createEvmWalletRuntimeError('request-failed')))
        })
      return true
    },
    'activity/read/bitcoin||'(message: ActivityAction, _sender, sendResponse) {
      void deps
        .getCoordinator()
        .readActive({ includeSupplemental: message.action !== 'read', accountMode: 'main' })
        .then(result => sendResponse(result))
        .catch(error => {
          console.warn(
            '[Background] Bitcoin Activity request failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
          sendResponse(runtimeFailure(createBitcoinWalletRuntimeError('request-failed')))
        })
      return true
    }
  } satisfies Record<ActivityReadMessageType, MessageHandler>
}

export const readRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'activity/read',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'activity/read||',
    parsed: true,
    keepPayloadAction: true
  },
  {
    type: 'activity/read/bitcoin',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'activity/read/bitcoin||',
    parsed: true,
    keepPayloadAction: true
  }
]
