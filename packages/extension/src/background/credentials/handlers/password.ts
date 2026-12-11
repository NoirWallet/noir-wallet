import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { rehydrateWalletStore } from '@/store/wallet-store'
import { accountContextTransition } from '@/background/account/account-context-transition'
import type { MessageHandler } from '@/background/message-dispatch'
import { backgroundZcashWalletRuntime } from '@/background/network/zcash/zcash-wallet-runtime'
import { credentialLifecycle } from '@/background/credentials/credential-lifecycle'
import type { CredentialMessageType } from '@/background/credentials/message-types'
import type { CredentialMessageHandlerDeps } from '@/background/credentials/handlers/support'

type PasswordMessageType = Extract<CredentialMessageType, 'credentials/password|change|'>

export function createPassword(deps: CredentialMessageHandlerDeps) {
  const { walletSessionLifecycle } = deps
  return {
    'credentials/password|change|'(message, _sender, sendResponse) {
      void walletSessionLifecycle
        .runTransition(async () => {
          let credentialsChanged = false
          try {
            await accountContextTransition.runActiveOperation(async () => {
              await rehydrateWalletStore()
              await credentialLifecycle.changePassword(
                message.currentPassword,
                message.newPassword,
                () =>
                  backgroundZcashWalletRuntime.changePasswordAuthoritatively(
                    message.currentPassword,
                    message.newPassword
                  )
              )
              credentialsChanged = true
              await walletSessionLifecycle.resetAfterCredentialChange()
            })
            return { success: true }
          } catch (error) {
            const requiresLock =
              credentialsChanged ||
              (await credentialLifecycle.passwordChangeFailureRequiresLock().catch(() => true))
            if (requiresLock && !credentialsChanged) {
              await accountContextTransition
                .runActiveOperation(() => walletSessionLifecycle.resetAfterCredentialChange())
                .catch(() => {})
            }
            return {
              error: error instanceof Error ? error.message : 'Password change failed',
              requiresLock
            }
          }
        })
        .then(sendResponse)
      return true
    }
  } satisfies Record<PasswordMessageType, MessageHandler>
}

export const passwordRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'credentials/password',
    auth: 'session',
    action: 'change',
    chain: '',
    handler: 'credentials/password|change|',
    parsed: true,
    keepPayloadAction: false
  }
]
