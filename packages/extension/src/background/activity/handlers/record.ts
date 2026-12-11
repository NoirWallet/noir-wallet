import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { accountContextTransition } from '../../account/account-context-transition'
import { backgroundZcashWalletRuntime } from '../../network/zcash/zcash-wallet-runtime'
import type { MessageHandler } from '../../message-dispatch'
import { transactionRecorder } from '../transaction-recorder'
import type { ActivityMessageType } from '../message-types'
import type { ActivityMessageHandlerDeps } from './support'

type TransactionRecordMessageType = Extract<
  ActivityMessageType,
  | 'activity/record|history|'
  | 'activity/record|add|'
  | 'activity/record|update|'
  | 'activity/record|mark-notified|'
>

export function createTransactionRecord(deps: ActivityMessageHandlerDeps) {
  const { getZcashAccountScopes, multichainStartupReady } = deps
  return {
    'activity/record|history|'(message, _sender, sendResponse) {
      backgroundZcashWalletRuntime
        .getTransactionHistory(message.walletId, message.accountId)
        .then(history => sendResponse(history))
        .catch(() => sendResponse([]))
      return true
    },
    'activity/record|add|'(message, _sender, sendResponse) {
      const { accountKey, transaction } = message
      transactionRecorder
        .addTransaction({ accountKey, transaction })
        .then(tx => sendResponse({ success: true, transaction: tx }))
        .catch(err => sendResponse({ success: false, error: err.message }))
      return true
    },
    'activity/record|update|'(message, _sender, sendResponse) {
      const { accountKey, transactionId, updates } = message
      transactionRecorder
        .updateTransaction(accountKey, transactionId, updates, {
          onlyIfUnsubmitted: updates.status === 'failed'
        })
        .then(() => sendResponse({ success: true }))
        .catch(err => sendResponse({ success: false, error: err.message }))
      return true
    },
    'activity/record|mark-notified|'(message, _sender, sendResponse) {
      const { accountKey, transactionId, status } = message
      void multichainStartupReady
        .then(() =>
          accountContextTransition.runActiveOperation(async () => {
            if (!getZcashAccountScopes().some(scope => scope.accountKey === accountKey)) {
              return { newlyNotified: false }
            }
            return transactionRecorder.markTerminalNotified(accountKey, transactionId, status)
          })
        )
        .then(result => sendResponse({ success: true, ...result }))
        .catch(() => sendResponse({ success: false }))
      return true
    }
  } satisfies Record<TransactionRecordMessageType, MessageHandler>
}

export const recordRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'activity/record',
    auth: 'none',
    action: 'history',
    chain: '',
    handler: 'activity/record|history|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'activity/record',
    auth: 'none',
    action: 'add',
    chain: '',
    handler: 'activity/record|add|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'activity/record',
    auth: 'none',
    action: 'update',
    chain: '',
    handler: 'activity/record|update|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'activity/record',
    auth: 'none',
    action: 'mark-notified',
    chain: '',
    handler: 'activity/record|mark-notified|',
    parsed: true,
    keepPayloadAction: false
  }
]
