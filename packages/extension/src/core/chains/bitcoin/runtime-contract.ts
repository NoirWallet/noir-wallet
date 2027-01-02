import type { SigningSummary } from '@/core/keyring/domain'
import type { PreparedSigningCommand, SigningCommandId } from '@/core/keyring/ports'
import type { TransactionAccountScope, TransactionId } from '@/core/transactions/domain'

export type BitcoinTransferAmount =
  | Readonly<{ mode: 'exact'; valueSats: string }>
  | Readonly<{ mode: 'max' }>

export interface BitcoinTransferIntent {
  readonly recipient: string
  readonly amount: BitcoinTransferAmount
}

export interface BitcoinExternalSigningRequest {
  readonly commandId: SigningCommandId
  readonly transactionId: TransactionId
  readonly scope: TransactionAccountScope
  readonly chainId: string
  readonly summary: SigningSummary
  readonly request: Extract<
    PreparedSigningCommand['execution'],
    { readonly kind: 'external' }
  >['request']
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

export const BITCOIN_WALLET_RUNTIME_ERROR_CODES = Object.freeze([
  'unavailable',
  'account-unavailable',
  'expired',
  'invalid-request',
  'network-unavailable',
  'insufficient-funds',
  'user-rejected',
  'request-failed'
] as const)

export type BitcoinWalletRuntimeErrorCode = (typeof BITCOIN_WALLET_RUNTIME_ERROR_CODES)[number]

export interface BitcoinWalletRuntimeError {
  readonly code: BitcoinWalletRuntimeErrorCode
  readonly message: string
}

const ERROR_MESSAGES: Readonly<Record<BitcoinWalletRuntimeErrorCode, string>> = Object.freeze({
  unavailable: 'Bitcoin wallet support is unavailable',
  'account-unavailable': 'The active Account has no Bitcoin account',
  expired: 'The Bitcoin signing request expired',
  'invalid-request': 'The Bitcoin wallet request is invalid',
  'network-unavailable': 'The Bitcoin network is unavailable',
  'insufficient-funds': 'The Bitcoin balance is insufficient',
  'user-rejected': 'The Bitcoin signing request was rejected',
  'request-failed': 'The Bitcoin wallet request failed'
})

export function createBitcoinWalletRuntimeError(
  code: BitcoinWalletRuntimeErrorCode
): BitcoinWalletRuntimeError {
  return Object.freeze({ code, message: ERROR_MESSAGES[code] })
}
