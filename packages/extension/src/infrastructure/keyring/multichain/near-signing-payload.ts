import * as transactions from 'near-api-js/lib/transaction.js'
import * as utils from 'near-api-js/lib/utils/index.js'
import {
  parseSigningSummary,
  type NearNep413MessageSummary,
  type NearTransactionSummary
} from '@/core/keyring/domain'
import { parseNearAccountId, parseNearPublicKey } from '@/core/chains/near'
import { encodeNearTransferTransaction } from '@/infrastructure/chains/near/near-transfer-codec'
import { bytesToBase64, base64ToBytes } from '@/lib/bytes'
import { canonicalContent } from './signing-adapter-common'
import type {
  NearMessageSigningPreparePayload,
  NearTransactionSigningPreparePayload
} from './near-signing-client'

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid ${label}`)
  }
  return value as Record<string, unknown>
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`Invalid ${label}`)
  return value
}

function canonicalNearMessageNonce(value: unknown): {
  readonly nonce: Uint8Array
  readonly nonceBase64: string
} {
  const invalid = new Error('NEAR message nonce must be 32 canonical bytes')
  if (typeof value === 'string') {
    const nonceBase64 = text(value, 'NEAR nonce')
    const nonce = base64ToBytes(nonceBase64)
    if (nonce.byteLength !== 32 || bytesToBase64(nonce) !== nonceBase64) throw invalid
    return { nonce, nonceBase64 }
  }
  if (
    !Array.isArray(value) ||
    value.length !== 32 ||
    !value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)
  ) {
    throw invalid
  }
  const nonce = Uint8Array.from(value)
  return { nonce, nonceBase64: bytesToBase64(nonce) }
}

interface NearPreparedPayload {
  readonly payloadBase64: string
  readonly summary: NearTransactionSummary | NearNep413MessageSummary
}

export async function buildNearTransactionPayload(
  payload: NearTransactionSigningPreparePayload,
  registeredPublicKey: string,
  registeredAccountId: string
): Promise<NearPreparedPayload> {
  const { payloadBase64, fields } = encodeNearTransferTransaction({
    chainId: payload.chainId,
    accountIndex: payload.accountIndex,
    transaction: payload.transaction,
    publicKey: registeredPublicKey,
    signerId: registeredAccountId
  })
  const actions = await Promise.all(
    fields.actions.map(async action =>
      action.kind === 'transfer'
        ? action
        : { ...action, args: await canonicalContent(action.args, 'base64') }
    )
  )
  const summary = parseSigningSummary(
    {
      schema: 'near.transaction.v1',
      chainId: payload.chainId,
      operation: 'transaction',
      review: { level: 'standard', issues: [] },
      fields: { ...fields, actions }
    },
    { family: 'near', chainId: payload.chainId, operation: 'transaction' }
  ) as NearTransactionSummary
  return Object.freeze({ payloadBase64, summary })
}

const NEP413_SCHEMA = {
  struct: {
    message: 'string',
    nonce: { array: { type: 'u8', len: 32 } },
    recipient: 'string',
    callbackUrl: { option: 'string' }
  }
} as const

export async function buildNearMessagePayload(
  payload: NearMessageSigningPreparePayload,
  registeredPublicKey: string,
  registeredAccountId: string
): Promise<NearPreparedPayload> {
  const request = record(payload.request, 'NEAR message')
  const accountId = parseNearAccountId(request.accountId)
  if (
    accountId !== registeredAccountId ||
    request.chainId !== payload.chainId ||
    request.accountIndex !== payload.accountIndex
  ) {
    throw new Error('NEAR message does not match the registered account')
  }
  const message = text(request.message, 'NEAR message')
  const recipient = text(request.recipient, 'NEAR recipient')
  const { nonce, nonceBase64 } = canonicalNearMessageNonce(request.nonce)
  const callbackUrl =
    request.callbackUrl === null ? null : text(request.callbackUrl, 'NEAR callback URL')
  const encoded = utils.serialize.serialize(NEP413_SCHEMA, {
    message,
    nonce: [...nonce],
    recipient,
    callbackUrl
  })
  const prefix = new Uint8Array([0x9d, 0x01, 0x00, 0x80])
  const signedPayload = new Uint8Array(prefix.byteLength + encoded.byteLength)
  signedPayload.set(prefix)
  signedPayload.set(encoded, prefix.byteLength)
  const summary = parseSigningSummary(
    {
      schema: 'near.nep413-message.v1',
      chainId: payload.chainId,
      operation: 'message',
      review: { level: 'standard', issues: [] },
      fields: {
        signerId: accountId,
        publicKey: parseNearPublicKey(registeredPublicKey),
        message: await canonicalContent(new TextEncoder().encode(message), 'utf8'),
        nonceBase64,
        recipient,
        callbackUrl
      }
    },
    { family: 'near', chainId: payload.chainId, operation: 'message' }
  ) as NearNep413MessageSummary
  return Object.freeze({ payloadBase64: bytesToBase64(signedPayload), summary })
}

export async function buildNearDeviceCheckPayloads(
  chainId: NearTransactionSigningPreparePayload['chainId'],
  accountIndex: number,
  publicKey: string,
  accountId: string,
  nonce = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)))
) {
  const scope = { chainId, accountIndex }
  const transaction = await buildNearTransactionPayload(
    {
      ...scope,
      kind: 'near-transaction',
      transaction: {
        ...scope,
        signerId: accountId,
        receiverId: accountId,
        nonce: '1',
        blockHash: '1'.repeat(32),
        actions: [{ type: 'transfer', depositYocto: '0' }]
      }
    },
    publicKey,
    accountId
  )
  const message = await buildNearMessagePayload(
    {
      ...scope,
      kind: 'near-nep413-message',
      request: {
        ...scope,
        accountId,
        message: 'Noir Wallet: offline NEAR Incognito device check only.',
        nonce,
        recipient: 'noir-wallet.invalid',
        callbackUrl: null
      }
    },
    publicKey,
    accountId
  )
  return [
    { kind: 'near-transaction', payloadBase64: transaction.payloadBase64 },
    { kind: 'near-nep413-message', payloadBase64: message.payloadBase64 }
  ] as const
}

export async function assembleNearSignedTransaction(
  payloadBase64: string,
  signatureBase64: string
): Promise<{ readonly signedTransactionBase64: string; readonly transactionHash: string }> {
  const unsignedBytes = base64ToBytes(payloadBase64)
  const signatureBytes = base64ToBytes(signatureBase64)
  const unsigned = transactions.Transaction.decode(unsignedBytes)
  if (signatureBytes.byteLength !== 64 || !unsigned.publicKey.ed25519Key) {
    throw new Error('Invalid NEAR signed transaction')
  }
  const signed = new transactions.SignedTransaction({
    transaction: unsigned,
    signature: new transactions.Signature({
      keyType: utils.key_pair.KeyType.ED25519,
      data: signatureBytes
    })
  })
  const transactionHashBytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new Uint8Array(unsignedBytes))
  )
  return Object.freeze({
    signedTransactionBase64: bytesToBase64(transactions.encodeTransaction(signed)),
    transactionHash: utils.serialize.base_encode(transactionHashBytes)
  })
}
