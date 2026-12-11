import type { MessageHandler } from '@/background/message-dispatch'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { mapBitcoinWalletRuntimeError } from '@/background/network/bitcoin/bitcoin-wallet-runtime-error'
import { runtimeFailure } from '@/background/runtime/response'
import type { AccountMessageHandlerDeps } from '@/background/account/handlers/support'

export function createIdentity(deps: AccountMessageHandlerDeps) {
  const { bitcoinFeatureRuntimePolicy, multichainRuntime } = deps
  return {
    'bitcoin/identity||'(_message, _sender, sendResponse) {
      if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
        sendResponse(runtimeFailure(createBitcoinWalletRuntimeError('unavailable')))
        return true
      }
      void multichainRuntime.bitcoinDAppHandler
        .getActiveWalletIdentity()
        .then(result => sendResponse(result))
        .catch(error => sendResponse(runtimeFailure(mapBitcoinWalletRuntimeError(error))))
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const identityRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'bitcoin/identity',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'bitcoin/identity||',
    parsed: true,
    keepPayloadAction: false
  }
]
