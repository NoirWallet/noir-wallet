import * as transactions from 'near-api-js/lib/transaction.js'
import * as utils from 'near-api-js/lib/utils/index.js'
import {
  parseSigningSummary,
  type NearDelegateActionSummary,
  type NearNep413MessageSummary,
  type NearTransactionSummary
} from '@/core/keyring/domain'
import { parseNearAccountId, parseNearPublicKey } from '@/core/chains/near'
import { encodeNearTransferTransaction } from '@/infrastructure/chains/near/near-transfer-codec'
import {
  readRecord as readSummaryRecord,
  readString as readSummaryString,
  readUnsignedDecimal,
  SIGNING_SUMMARY_LIMITS
} from '@/core/keyring/domain/signing-summary-validation'
import { bytesToBase64, base64ToBytes } from '@/lib/bytes'
import { canonicalContent } from './signing-adapter-common'
import type { ChainId } from '@/core/chains/domain'
import type { UnknownRecord } from '@/core/keyring/protocol/raw-wallet-engine'

export type NearPayload = Readonly<{ chainId: ChainId; accountIndex: number }> &
  (
    | Readonly<{ kind: 'near-transaction'; transaction: UnknownRecord }>
    | Readonly<{ kind: 'near-nep413-message'; request: UnknownRecord }>
    | Readonly<{ kind: 'near-delegate-action'; delegateAction: UnknownRecord }>
  )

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
  readonly summary: NearTransactionSummary | NearNep413MessageSummary | NearDelegateActionSummary
}

const NEP366_PREFIX = new Uint8Array([0x6e, 0x01, 0x00, 0x40])

function parseDelegateAction(value: unknown) {
  const action = readSummaryRecord(value, 'NEAR action')
  if (action.type === 'transfer') {
    const depositYocto = readUnsignedDecimal(action.depositYocto, 'NEAR transfer deposit')
    return {
      kind: 'transfer' as const,
      depositYocto,
      encoded: transactions.transfer(BigInt(depositYocto))
    }
  }
  if (action.type !== 'functionCall') throw new Error('Unsupported NEAR delegate action')
  const methodName = readSummaryString(action.methodName, 'NEAR method', 256)
  if (typeof action.args !== 'string' || action.args.length === 0) {
    throw new Error('Invalid NEAR function args')
  }
  const args = base64ToBytes(action.args)
  if (args.byteLength > SIGNING_SUMMARY_LIMITS.maxContentBytes) {
    throw new Error('NEAR function args exceed the signing limit')
  }
  const gas = readUnsignedDecimal(action.gas, 'NEAR gas')
  const depositYocto = readUnsignedDecimal(action.depositYocto, 'NEAR function deposit')
  return {
    kind: 'function-call' as const,
    methodName,
    args,
    gas,
    depositYocto,
    encoded: transactions.functionCall(methodName, args, BigInt(gas), BigInt(depositYocto))
  }
}

function hasNep366Prefix(payload: Uint8Array): boolean {
  return (
    payload.byteLength > NEP366_PREFIX.byteLength &&
    NEP366_PREFIX.every((byte, index) => payload[index] === byte)
  )
}

export async function buildNearTransactionPayload(
  payload: Extract<NearPayload, { kind: 'near-transaction' }>,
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
  payload: Extract<NearPayload, { kind: 'near-nep413-message' }>,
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
  chainId: ChainId,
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

export async function buildNearDelegateActionPayload(
  payload: Extract<NearPayload, { kind: 'near-delegate-action' }>,
  registeredPublicKey: string,
  registeredAccountId: string
): Promise<NearPreparedPayload> {
  const request = record(payload.delegateAction, 'NEAR delegate action')
  if (Object.prototype.hasOwnProperty.call(request, 'blockHash')) {
    throw new Error('NEAR delegate actions cannot include blockHash')
  }
  const signerId = parseNearAccountId(request.signerId)
  if (
    signerId !== registeredAccountId ||
    request.chainId !== payload.chainId ||
    request.accountIndex !== payload.accountIndex
  ) {
    throw new Error('NEAR delegate action does not match the registered account')
  }
  const receiverId = parseNearAccountId(request.receiverId)
  const nonce = readUnsignedDecimal(request.nonce, 'NEAR nonce')
  const maxBlockHeight = readUnsignedDecimal(request.maxBlockHeight, 'NEAR max block height')
  if (nonce === '0' || maxBlockHeight === '0') {
    throw new Error('NEAR delegate nonce and maxBlockHeight must be positive')
  }
  const publicKey = parseNearPublicKey(registeredPublicKey)
  if (
    !Array.isArray(request.actions) ||
    request.actions.length === 0 ||
    request.actions.length > 100
  ) {
    throw new Error('Invalid NEAR actions')
  }
  const parsedActions = Array.from(request.actions, parseDelegateAction)
  const encoded = transactions.encodeDelegateAction({
    senderId: signerId,
    receiverId,
    actions: parsedActions.map(action => action.encoded),
    nonce: BigInt(nonce),
    maxBlockHeight: BigInt(maxBlockHeight),
    publicKey: utils.PublicKey.from(publicKey)
  })
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(encoded)))
  const signingHash = `0x${[...digest].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
  const totalDepositYocto = parsedActions
    .reduce((sum, action) => sum + BigInt(action.depositYocto), 0n)
    .toString()
  const actions = await Promise.all(
    parsedActions.map(async action =>
      action.kind === 'transfer'
        ? { kind: 'transfer' as const, depositYocto: action.depositYocto }
        : {
            kind: 'function-call' as const,
            methodName: action.methodName,
            args: await canonicalContent(action.args, 'base64'),
            gas: action.gas,
            depositYocto: action.depositYocto
          }
    )
  )
  const summary = parseSigningSummary(
    {
      schema: 'near.delegate-action.v1',
      chainId: payload.chainId,
      operation: 'transaction',
      review: { level: 'standard', issues: [] },
      fields: {
        signerId,
        publicKey,
        items: [
          {
            receiverId,
            nonce,
            maxBlockHeight,
            signingHash,
            totalDepositYocto,
            actions
          }
        ]
      }
    },
    { family: 'near', chainId: payload.chainId, operation: 'transaction' }
  ) as NearDelegateActionSummary
  return Object.freeze({ payloadBase64: bytesToBase64(encoded), summary })
}

export async function assembleNearSignedDelegateAction(
  payloadBase64: string,
  signatureBase64: string
): Promise<string> {
  const prefixed = base64ToBytes(payloadBase64)
  const signatureBytes = base64ToBytes(signatureBase64)
  if (!hasNep366Prefix(prefixed) || signatureBytes.byteLength !== 64) {
    throw new Error('Invalid NEAR signed delegate action')
  }
  const delegateAction = utils.serialize.deserialize(
    transactions.SCHEMA.DelegateAction,
    prefixed.subarray(NEP366_PREFIX.byteLength)
  )
  if (delegateAction === null || typeof delegateAction !== 'object') {
    throw new Error('Invalid NEAR signed delegate action')
  }
  return bytesToBase64(
    utils.serialize.serialize(transactions.SCHEMA.SignedDelegate, {
      delegateAction,
      signature: new transactions.Signature({
        keyType: utils.key_pair.KeyType.ED25519,
        data: signatureBytes
      })
    })
  )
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
