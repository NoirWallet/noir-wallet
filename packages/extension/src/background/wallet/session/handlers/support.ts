import type { AutoLockCoordinator } from '../auto-lock'
import type { WalletSessionLifecycle } from '../session-lifecycle'

export interface SessionMessageHandlerDeps {
  readonly backgroundAutoLock: Pick<AutoLockCoordinator, 'reconcile'>
  readonly silentInitializeWasm: () => Promise<void>
  readonly walletSessionLifecycle: Pick<WalletSessionLifecycle, 'lock' | 'unlockWallet'>
}
