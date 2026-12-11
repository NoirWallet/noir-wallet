import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { accountContextTransition } from '@/background/account/account-context-transition'
import type { MessageHandler } from '@/background/message-dispatch'
import {
  exportPrivateKey,
  previewPrivateKeyWallet
} from '@/background/credentials/private-key-wallet'
import type { CredentialMessageType } from '@/background/credentials/message-types'
import type { CredentialMessageHandlerDeps } from '@/background/credentials/handlers/support'

type PrivateKeyMessageType = Extract<
  CredentialMessageType,
  | 'credentials/private-key|preview|'
  | 'credentials/private-key|import|'
  | 'credentials/private-key|export|'
>

export function createPrivateKey(deps: CredentialMessageHandlerDeps) {
  const {
    handleImportPrivateKeyWallet,
    resolveEnabledPrivateKeyChainFamily,
    resolveEnabledPrivateKeyExportChainId,
    walletSessionLifecycle
  } = deps
  return {
    'credentials/private-key|preview|'(message, _sender, sendResponse) {
      let chainFamily: ReturnType<typeof resolveEnabledPrivateKeyChainFamily>
      try {
        chainFamily = resolveEnabledPrivateKeyChainFamily(message.chainFamily)
      } catch (error) {
        sendResponse({
          error: error instanceof Error ? error.message : 'Private-key chain is disabled'
        })
        return true
      }
      previewPrivateKeyWallet({
        privateKey: message.privateKey as string,
        chainFamily
      })
        .then(result => sendResponse({ success: true, result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Private-key preview failed'
          })
        )
      return true
    },
    'credentials/private-key|import|'(message, _sender, sendResponse) {
      let chainFamily: ReturnType<typeof resolveEnabledPrivateKeyChainFamily>
      try {
        chainFamily = resolveEnabledPrivateKeyChainFamily(message.chainFamily)
      } catch (error) {
        sendResponse({
          error: error instanceof Error ? error.message : 'Private-key chain is disabled'
        })
        return true
      }
      walletSessionLifecycle
        .runTransition(() =>
          accountContextTransition.runActiveOperation(() =>
            handleImportPrivateKeyWallet({
              privateKey: message.privateKey as string,
              chainFamily,
              displayName: message.displayName as string
            })
          )
        )
        .then(result => sendResponse({ success: true, result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Private-key Wallet import failed'
          })
        )
      return true
    },
    'credentials/private-key|export|'(message, _sender, sendResponse) {
      let chainId: string
      try {
        chainId = resolveEnabledPrivateKeyExportChainId(message.chainId)
      } catch (error) {
        sendResponse({
          error: error instanceof Error ? error.message : 'Private-key chain is disabled'
        })
        return true
      }
      exportPrivateKey({
        walletId: message.walletId as string,
        accountId: message.accountId as string,
        chainId,
        password: message.password as string,
        ...(message.bitcoinAddressType === undefined
          ? {}
          : {
              bitcoinAddressType: message.bitcoinAddressType as
                | 'p2pkh'
                | 'p2sh-p2wpkh'
                | 'p2wpkh'
                | 'p2tr'
            })
      })
        .then(result => sendResponse({ success: true, result }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Private-key export failed'
          })
        )
      return true
    }
  } satisfies Record<PrivateKeyMessageType, MessageHandler>
}

export const privateKeyRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'credentials/private-key',
    auth: 'none',
    action: 'preview',
    chain: '',
    handler: 'credentials/private-key|preview|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'credentials/private-key',
    auth: 'none',
    action: 'import',
    chain: '',
    handler: 'credentials/private-key|import|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'credentials/private-key',
    auth: 'none',
    action: 'export',
    chain: '',
    handler: 'credentials/private-key|export|',
    parsed: true,
    keepPayloadAction: false
  }
]
