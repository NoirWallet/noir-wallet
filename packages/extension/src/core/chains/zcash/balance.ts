import type { ChainAccountScope } from '@/core/accounts/domain'
import type { SyncReason, ZcashBalance } from '@/types'

export type ReadZcashBalance = (scope: ChainAccountScope) => ZcashBalanceReadResult

export type ZcashBalanceReadResult = Readonly<{ updatedAt: number }> &
  (
    | Readonly<{ status: 'ready'; balance: ZcashBalance }>
    | Readonly<{ status: 'loading'; balance: ZcashBalance | null }>
    | Readonly<{
        status: 'error'
        balance: ZcashBalance | null
        errorCode: 'network-unavailable' | 'unknown'
      }>
  )

export function resolveZcashBalanceRead(
  balance: ZcashBalance | null,
  sync: Readonly<{
    isSyncing: boolean
    lastSyncTime: number | null
    syncReason?: SyncReason | null
  }>
): ZcashBalanceReadResult {
  const updatedAt = sync.lastSyncTime ?? 0
  if (sync.syncReason === 'network_error' || sync.syncReason === 'sync_stall') {
    const errorCode = sync.syncReason === 'network_error' ? 'network-unavailable' : 'unknown'
    return { status: 'error', balance, updatedAt, errorCode }
  }
  if (sync.isSyncing || sync.lastSyncTime === null || balance === null) {
    return { status: 'loading', balance, updatedAt }
  }
  return { status: 'ready', balance, updatedAt }
}
