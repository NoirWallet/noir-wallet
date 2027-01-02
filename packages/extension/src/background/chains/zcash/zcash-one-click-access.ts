import type { ZcashWalletCore } from '@/infrastructure/zcash/wallet-core'

interface ZcashOneClickRuntime {
  getReadyAccountCore(walletId: string, accountId: string): ZcashWalletCore | null
  getWalletCore(walletId: string, accountId: string): Promise<ZcashWalletCore>
  restoreFromCredentialSession(walletId: string, accountId?: string): Promise<boolean>
}

interface ZcashOneClickSync {
  withTxSyncPause<T>(
    walletId: string | undefined,
    operation: () => Promise<T>,
    timeoutMs?: number
  ): Promise<T>
  isWalletSyncNotIdleError(error: unknown): boolean
}

let runtime: ZcashOneClickRuntime | undefined
let sync: ZcashOneClickSync | undefined

/** Bound after the wallet runtime finishes loading so 1Click signing can avoid a cycle. */
export function registerZcashOneClickRuntime(next: ZcashOneClickRuntime): void {
  runtime = next
}

/** Bound after the sync scheduler finishes loading so 1Click signing can avoid a cycle. */
export function registerZcashOneClickSync(next: ZcashOneClickSync): void {
  sync = next
}

export function readZcashOneClickRuntime(): ZcashOneClickRuntime {
  if (!runtime) throw new Error('Zcash wallet runtime is unavailable')
  return runtime
}

export function readZcashOneClickSync(): ZcashOneClickSync {
  if (!sync) throw new Error('Zcash sync scheduler is unavailable')
  return sync
}
