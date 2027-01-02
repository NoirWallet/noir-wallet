import type { Network, SyncReason, ZcashBalance } from '@/types'

export type SyncStateSnapshot = {
  network?: Network
  syncEnabled?: boolean
  isSyncing: boolean
  syncProgress: number
  currentHeight?: number
  lastPersistedHeight?: number | null
  latestHeight?: number
  walletId?: string
  accountId?: string
  etaMs?: number | null
  syncReason?: SyncReason | null
  transactionHistoryRefreshFailed?: boolean
  balance?: ZcashBalance | null
}
