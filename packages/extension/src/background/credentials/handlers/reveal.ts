import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { rehydrateWalletStore } from '@/store/wallet-store'
import { accountContextTransition } from '@/background/account/account-context-transition'
import type { MessageHandler } from '@/background/message-dispatch'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'
import type { CredentialMessageType } from '@/background/credentials/message-types'
import type { CredentialMessageHandlerDeps } from '@/background/credentials/handlers/support'

type RevealMessageType = Extract<
  CredentialMessageType,
  'credentials/reveal|viewing-key|' | 'credentials/reveal|seed-phrase|'
>

export function createReveal(deps: CredentialMessageHandlerDeps) {
  const { assertViewingKeyExportAvailable } = deps
  return {
    'credentials/reveal|viewing-key|'(message, _sender, sendResponse) {
      const { walletId, accountId, password } = message as {
        walletId: string
        accountId: string
        password: string
      }
      void accountContextTransition
        .runActiveOperation(async () => {
          assertViewingKeyExportAvailable()
          await rehydrateWalletStore()
          const result = await backgroundZcashWalletRuntime.exportViewingKey(
            walletId,
            accountId,
            password
          )
          assertViewingKeyExportAvailable()
          return result
        })
        .then(result => sendResponse({ result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Viewing key export failed'
          })
        )
      return true
    },
    'credentials/reveal|seed-phrase|'(message, _sender, sendResponse) {
      void rehydrateWalletStore()
        .then(() => backgroundZcashWalletRuntime.getSeedPhrase(message.password, message.walletId))
        .then(seedPhrase => sendResponse({ success: true, seedPhrase }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Failed to retrieve seed phrase'
          })
        )
      return true
    }
  } satisfies Record<RevealMessageType, MessageHandler>
}

export const revealRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'credentials/reveal',
    auth: 'session',
    action: 'viewing-key',
    chain: '',
    handler: 'credentials/reveal|viewing-key|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'credentials/reveal',
    auth: 'session',
    action: 'seed-phrase',
    chain: '',
    handler: 'credentials/reveal|seed-phrase|',
    parsed: true,
    keepPayloadAction: false
  }
]
