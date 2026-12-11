import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { accountContextTransition } from '@/background/account/account-context-transition'
import { notifyBalanceChanged } from '@/store/balance/updates'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createAddressType(deps: AccountMessageHandlerDeps) {
  const { balanceStore, bitcoinFeatureRuntimePolicy, multichainRuntime } = deps
  return {
    'bitcoin/address-type||'(message, _sender, sendResponse) {
      if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
        sendResponse({ error: createBitcoinWalletRuntimeError('unavailable') })
        return true
      }
      void accountContextTransition
        .runActiveOperation(async () => {
          const result = await balanceStore.setBitcoinAddressType({
            walletId: message.walletId,
            accountId: message.accountId,
            addressType: message.addressType
          })
          await multichainRuntime.bitcoinDAppHandler.notifyAccountsChanged()
          await multichainRuntime.multichainSessionDAppHandler?.notifyAllSessionsChanged()
          await notifyBalanceChanged(
            { keyDomainId: message.walletId, accountId: message.accountId },
            'bitcoin'
          )
          return result
        })
        .then(result => sendResponse({ result }))
        .catch(error => {
          console.warn(
            '[Background] Bitcoin account selection failed:',
            error instanceof Error ? error.name : 'UnknownError'
          )
          sendResponse({ error: 'Bitcoin account selection failed' })
        })
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const addressTypeRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'bitcoin/address-type',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'bitcoin/address-type||',
    parsed: true,
    keepPayloadAction: false
  }
]
