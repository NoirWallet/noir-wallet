import * as transactions from 'near-api-js/lib/transaction.js'
import * as utils from 'near-api-js/lib/utils/index.js'
import { parseNearAccountId, parseNearBase58, parseNearPublicKey } from '@/core/chains/near'
import {
  readRecord,
  readString,
  readUnsignedDecimal,
  SIGNING_SUMMARY_LIMITS
} from '@/core/keyring/domain/signing-summary-validation'
import { base64ToBytes, bytesToBase64 } from '@/lib/bytes'

function parseAction(value: unknown) {
  const action = readRecord(value, 'NEAR action')
  if (action.type === 'transfer') {
    const depositYocto = readUnsignedDecimal(action.depositYocto, 'NEAR transfer deposit')
    return { kind: 'transfer' as const, depositYocto }
  }
  if (action.type !== 'functionCall') throw new Error('Unsupported NEAR transfer action')
  const methodName = readString(action.methodName, 'NEAR method', 256)
  if (typeof action.args !== 'string' || action.args.length === 0) {
    throw new Error('Invalid NEAR function args')
  }
  const args = base64ToBytes(action.args)
  if (args.byteLength > SIGNING_SUMMARY_LIMITS.maxContentBytes) {
    throw new Error('NEAR function args exceed the signing limit')
  }
  const gas = readUnsignedDecimal(action.gas, 'NEAR gas')
  const depositYocto = readUnsignedDecimal(action.depositYocto, 'NEAR function deposit')
  return { kind: 'function-call' as const, methodName, args, gas, depositYocto }
}

export function encodeNearTransferTransaction(input: {
  readonly chainId: string
  readonly accountIndex: number
  readonly signerId: string
  readonly publicKey: string
  readonly transaction: unknown
}) {
  const transaction = readRecord(input.transaction, 'NEAR transaction')
  const signerId = parseNearAccountId(transaction.signerId)
  if (
    signerId !== input.signerId ||
    transaction.chainId !== input.chainId ||
    transaction.accountIndex !== input.accountIndex
  ) {
    throw new Error('NEAR transaction does not match the signing account')
  }
  const receiverId = parseNearAccountId(transaction.receiverId)
  const nonce = readUnsignedDecimal(transaction.nonce, 'NEAR nonce')
  const blockHash = parseNearBase58(transaction.blockHash, 32, 'NEAR block hash')
  const publicKey = parseNearPublicKey(input.publicKey)
  if (
    !Array.isArray(transaction.actions) ||
    transaction.actions.length === 0 ||
    transaction.actions.length > 100
  ) {
    throw new Error('Invalid NEAR actions')
  }
  const actions = Array.from(transaction.actions, parseAction)
  const unsigned = transactions.createTransaction(
    signerId,
    utils.PublicKey.from(publicKey),
    receiverId,
    BigInt(nonce),
    actions.map(action =>
      action.kind === 'transfer'
        ? transactions.transfer(BigInt(action.depositYocto))
        : transactions.functionCall(
            action.methodName,
            action.args,
            BigInt(action.gas),
            BigInt(action.depositYocto)
          )
    ),
    utils.serialize.base_decode(blockHash)
  )
  return {
    payloadBase64: bytesToBase64(transactions.encodeTransaction(unsigned)),
    fields: { signerId, publicKey, nonce, receiverId, blockHash, actions }
  }
}
