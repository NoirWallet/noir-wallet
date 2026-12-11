import type { createAccountSwitchHandlers } from '@/background/account/account-switch'
import type { createBackgroundWalletRuntime } from '@/background/wallet/background-wallet-runtime'
import type { WalletSessionLifecycle } from '@/background/wallet/session/session-lifecycle'

export interface CredentialMessageHandlerDeps
  extends
    Pick<
      ReturnType<typeof createAccountSwitchHandlers>,
      'finishReimportedAccountSwitch' | 'handleImportPrivateKeyWallet' | 'handleSwitchWalletAccount'
    >,
    Pick<
      ReturnType<typeof createBackgroundWalletRuntime>,
      | 'assertViewingKeyExportAvailable'
      | 'resolveEnabledPrivateKeyChainFamily'
      | 'resolveEnabledPrivateKeyExportChainId'
    > {
  synchronizeCurrentSoftwareWalletNetworkMetadata: () => Promise<void>
  walletSessionLifecycle: Pick<
    WalletSessionLifecycle,
    'runTransition' | 'resetAfterCredentialChange'
  >
}
