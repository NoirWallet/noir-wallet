import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { MessageHandler } from '@/background/message-dispatch'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'
import type { CredentialMessageType } from '@/background/credentials/message-types'
import type { CredentialMessageHandlerDeps } from '@/background/credentials/handlers/support'

type BackupMessageType = Extract<
  CredentialMessageType,
  'credentials/backup|word-indices|' | 'credentials/backup|confirm|'
>

export function createBackup(_deps: CredentialMessageHandlerDeps) {
  return {
    'credentials/backup|word-indices|'(message, _sender, sendResponse) {
      void backgroundZcashWalletRuntime
        .getWalletBackupWordIndices(message.walletId)
        .then(wordIndices => sendResponse({ success: true, wordIndices }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Unable to verify backup'
          })
        )
      return true
    },
    'credentials/backup|confirm|'(message, _sender, sendResponse) {
      void backgroundZcashWalletRuntime
        .confirmWalletBackup(message.walletId, message.verification)
        .then(() => sendResponse({ success: true }))
        .catch(error =>
          sendResponse({
            error: error instanceof Error ? error.message : 'Unable to verify backup'
          })
        )
      return true
    }
  } satisfies Record<BackupMessageType, MessageHandler>
}

export const backupRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'credentials/backup',
    auth: 'session',
    action: 'word-indices',
    chain: '',
    handler: 'credentials/backup|word-indices|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'credentials/backup',
    auth: 'session',
    action: 'confirm',
    chain: '',
    handler: 'credentials/backup|confirm|',
    parsed: true,
    keepPayloadAction: false
  }
]
