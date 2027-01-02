import type { NearAccessKeySnapshot, NearAccountSnapshot, NearReadRpc } from './near-rpc-types'
import { NearTransferError } from './near-transfer-preparer'

const MAXIMUM_U64 = 18_446_744_073_709_551_615n
/**
 * An account that does not exist has no nonce to review with. NEAR rejects nonces this far above
 * the current block height, so a placeholder transaction could not execute even if it were signed.
 */
const PLACEHOLDER_BASE_NONCE = MAXIMUM_U64 - 64n
const IMPLICIT_ACCOUNT_ID = /^[0-9a-f]{64}$/

export function isNearPlaceholderNonce(nonce: string): boolean {
  return BigInt(nonce) > PLACEHOLDER_BASE_NONCE
}

export function assertNearTransactionSignable(transaction: { readonly nonce: string }): void {
  if (isNearPlaceholderNonce(transaction.nonce)) {
    throw new NearTransferError(
      'sender-not-found',
      'NEAR account is not active. Fund it with Gas Station and review the transaction again.'
    )
  }
}

/** Only an Ed25519 implicit account is created, with its key, by receiving NEAR. */
export function canActivateNearAccount(accountId: string, publicKey: string): boolean {
  return IMPLICIT_ACCOUNT_ID.test(accountId) && publicKey.startsWith('ed25519:')
}

export interface NearTransactionSender {
  readonly active: boolean
  readonly account: Pick<NearAccountSnapshot, 'amountRaw' | 'storageUsage'>
  readonly accessKey: Pick<NearAccessKeySnapshot, 'nonce' | 'blockHash'>
}

/** Requires a usable sender, or describes an inactive one for review when the caller allows it. */
export async function resolveNearTransactionSender(input: {
  readonly signerId: string
  readonly publicKey: string
  readonly account: NearAccountSnapshot | null
  readonly accessKey: NearAccessKeySnapshot | null
  readonly allowInactiveSender: boolean
  readonly fullAccessMessage: string
  readonly rpc: Pick<NearReadRpc, 'getFinalBlock'>
  readonly signal?: AbortSignal
}): Promise<NearTransactionSender> {
  const { account, accessKey } = input
  if (account === null) {
    if (
      accessKey !== null ||
      !input.allowInactiveSender ||
      !canActivateNearAccount(input.signerId, input.publicKey)
    ) {
      throw new NearTransferError('sender-not-found', 'NEAR sender account was not found')
    }
    const block = await input.rpc.getFinalBlock(input.signal)
    return {
      active: false,
      account: { amountRaw: '0', storageUsage: 0 },
      accessKey: { nonce: PLACEHOLDER_BASE_NONCE.toString(), blockHash: block.hash }
    }
  }
  if (accessKey === null) {
    throw new NearTransferError(
      'access-key-not-found',
      'The derived NEAR access key is not registered'
    )
  }
  if (accessKey.permission.kind !== 'full-access') {
    throw new NearTransferError('access-key-not-full-access', input.fullAccessMessage)
  }
  return { active: true, account, accessKey }
}
