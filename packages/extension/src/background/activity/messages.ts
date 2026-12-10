import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import type { AssetPriceReadModel } from '@/core/prices'
import type { ActivityReadOptions } from '@/infrastructure/activity/activity-coordinator'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import type { BalanceStore } from '@/store/balance/background'
import { observeActivityReceipts } from '../analytics/observations'
import type { MessageHandlers } from '../message-dispatch'
import { readZcashTransparentDiscoveries } from '../transactions/zcash-receive-confirmations'
import type { createBackgroundActivityCoordinator } from './activity'

interface ActivityAction {
  readonly action?: 'read' | 'refresh'
}

interface ActivityMessage extends ActivityAction {
  readonly executionMode?: ActivityReadOptions['accountMode']
  readonly chainIds?: ActivityReadOptions['chainIds']
  readonly historyPageCount?: number
  readonly protocolProvider?: ActivityReadOptions['protocolProvider']
}

export function createActivityHandlers(dependencies: {
  getCoordinator: () => ReturnType<typeof createBackgroundActivityCoordinator>
  readPrices: () => Promise<AssetPriceReadModel>
  readPortfolio: BalanceStore['readCachedActive']
}) {
  return {
    GET_ACTIVITY(message: ActivityMessage, _sender, sendResponse) {
      void dependencies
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
            void Promise.allSettled([dependencies.readPrices(), dependencies.readPortfolio()])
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
          sendResponse({
            result: zcashDiscoveryTxids.length ? { ...result, zcashDiscoveryTxids } : result
          })
        })
        .catch(error => {
          console.warn(
            '[Background] Activity request failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
          sendResponse({
            error: createEvmWalletRuntimeError('request-failed')
          })
        })
      return true
    },
    GET_BITCOIN_ACTIVITY(message: ActivityAction, _sender, sendResponse) {
      void dependencies
        .getCoordinator()
        .readActive({ includeSupplemental: message.action !== 'read', accountMode: 'main' })
        .then(result => sendResponse({ result }))
        .catch(error => {
          console.warn(
            '[Background] Bitcoin Activity request failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
          sendResponse({
            error: createBitcoinWalletRuntimeError('request-failed')
          })
        })
      return true
    }
  } satisfies MessageHandlers
}
