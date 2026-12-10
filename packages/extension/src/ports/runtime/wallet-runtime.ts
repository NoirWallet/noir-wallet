import type { QuotedFeeEstimate } from '@/config/fee'
import type { ZcashWalletCore } from '@/core/zcash/wallet-core'
import type { Transaction } from '@/types'
import type { AccountAddresses, Network } from '@/types/wallet'

export interface ZcashTransactionRecord {
  addTransaction(request: {
    accountKey: string
    transaction: Omit<Transaction, 'id'>
  }): Promise<Transaction>
  updateTransaction(
    accountKey: string,
    transactionId: string,
    updates: Partial<Transaction>
  ): Promise<void>
}

export interface ZcashSyncGate {
  pauseForTx(): void
  resumeAfterTx(): void
  waitForWalletSyncIdle(walletId: string, timeoutMs: number): Promise<boolean>
  withTxSyncPause<T>(
    walletId: string | undefined,
    operation: () => Promise<T>,
    timeoutMs?: number
  ): Promise<T>
  readonly notIdleError: new () => Error
}

export interface ZcashWalletRuntimePort {
  getNetwork(): Network
  requestSync(): void
  getWalletCore(walletId?: string, accountId?: string): Promise<ZcashWalletCore>
  rotateShieldedReceiveAddress(walletId: string, accountId: string): Promise<AccountAddresses>
  setShieldedReceiveAddress(
    walletId: string,
    accountId: string,
    shielded: string
  ): Promise<AccountAddresses>
  estimateShieldFee(marginalFeeZats?: number, feeQuoteId?: string): Promise<QuotedFeeEstimate>
}

export interface ZcashDepositMonitor {
  addTransaction(tx: {
    txHash: string
    accountKey: string
    walletId: string
    accountId: string
    transactionId: string
    amount: string
    type: 'send'
    expiryHeight?: number
  }): Promise<unknown>
}

export interface WalletRuntimePorts {
  readonly credentials: import('@/ports/runtime/credential-session').WalletCredentialSession
  readonly zcash: ZcashWalletRuntimePort
  readonly sync: ZcashSyncGate
  readonly transactions: ZcashTransactionRecord
  readonly zcashMonitor: ZcashDepositMonitor
  readonly addressesChanged: (params: {
    walletId: string
    accountId: string
    accounts: { transparent: string; shielded: string }
  }) => Promise<void>
  markWalletNeedsCatchUp(walletId: string, accountId?: string): Promise<void>
  catchUpAfterOnChainTx(walletId: string, accountId: string): Promise<boolean>
}
