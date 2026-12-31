import type { ChainId } from '@/core/chains/domain'
import type { TransferIntent } from '@/core/chains/contracts/transaction'
import type { TransactionId } from '@/core/transactions/domain'

export interface EvmNonceRecoveryState {
  readonly chainId: ChainId
  readonly pendingNonce: string
  readonly highestLocalNonce: string
  readonly action: 'retry-broadcast' | 'fill-gap'
  readonly transactionId?: TransactionId
}

export type EvmTransferIntent = TransferIntent

export interface EvmContractCallIntent {
  readonly chainId: ChainId
  readonly contractAddress: string
  readonly valueRaw: string
  readonly calldata: string
}

export const EVM_MINIMUM_RETURN_NOTICE = 'Adjust slippage.'
export const EVM_APPROVAL_SIMULATION_NOTICE = 'Token approval failed during simulation.'
export const EVM_SWAP_SIMULATION_NOTICE =
  'The approval or Swap transaction reverted during simulation.'

export const EVM_WALLET_RUNTIME_ERROR_CODES = Object.freeze([
  'unavailable',
  'account-unavailable',
  'wallet-locked',
  'expired',
  'quote-expired',
  'review-unavailable',
  'invalid-request',
  'asset-unavailable',
  'insufficient-funds',
  'simulation-failed',
  'minimum-return-not-met',
  'network-unavailable',
  'nonce-queue-unavailable',
  'replacement-unavailable',
  'user-rejected',
  'request-failed'
] as const)

export type EvmWalletRuntimeErrorCode = (typeof EVM_WALLET_RUNTIME_ERROR_CODES)[number]

export interface EvmWalletRuntimeError {
  readonly code: EvmWalletRuntimeErrorCode
  readonly message: string
  readonly shortfallRaw?: string
}

const ERROR_MESSAGES: Readonly<Record<EvmWalletRuntimeErrorCode, string>> = Object.freeze({
  unavailable: 'EVM wallet support is unavailable',
  'account-unavailable': 'The active Account has no EVM account',
  'wallet-locked': 'Wallet is locked',
  expired: 'The EVM signing request expired',
  'quote-expired': 'RHEA Swap quote expired. Get a new quote and review it again.',
  'review-unavailable': 'The EVM transfer review is no longer available',
  'invalid-request': 'The EVM wallet request is invalid',
  'asset-unavailable': 'The selected EVM asset is unavailable',
  'insufficient-funds': 'The EVM balance is insufficient',
  'simulation-failed': 'The EVM transaction failed simulation',
  'minimum-return-not-met': EVM_MINIMUM_RETURN_NOTICE,
  'network-unavailable': 'The EVM network is unavailable',
  'nonce-queue-unavailable': 'Unable to verify the send queue. Try again.',
  'replacement-unavailable': 'This transaction is no longer available for replacement',
  'user-rejected': 'The EVM signing request was rejected',
  'request-failed': 'The EVM wallet request failed'
})

export function createEvmWalletRuntimeError(
  code: EvmWalletRuntimeErrorCode
): EvmWalletRuntimeError {
  return Object.freeze({ code, message: ERROR_MESSAGES[code] })
}
