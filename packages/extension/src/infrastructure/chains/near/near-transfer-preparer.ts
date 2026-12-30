import {
  assertNearImplicitAccountSigner,
  parseNearAccountId,
  parseNearAnyPublicKey,
  parseNearBase58
} from '@/core/chains/near'
import { parseChainId } from '@/core/chains/registry'
import type { PreparedSigningCommand } from '@/core/keyring/ports'
import { encodeNearTransferTransaction } from './near-transfer-codec'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'

import type { NearGasCostComponents, NearReadRpc } from './near-rpc-types'
import {
  NEAR_FT_TRANSFER_GAS as FUNGIBLE_TOKEN_TRANSFER_GAS,
  NEAR_STORAGE_DEPOSIT_GAS,
  NEAR_STORAGE_DEPOSIT_YOCTO
} from '@/core/chains/near/near-intents-deposit-actions'
import { nearAccountStorageReserveYocto } from '@/core/chains/near/near-native-reserve'
import { encodeNearFunctionArgs } from './near-rpc-codecs'
import {
  nearExpectedNetworkFeeFromConfig,
  nearFunctionCallArgBytes,
  nearMlDsaExtraExecutionGas
} from './near-network-fee'
import { resolveNearTransactionSender } from './near-inactive-sender'
import {
  parsePreparedNearIntentsDeposit,
  type PreparedNearIntentsDeposit
} from './near-intents-deposit-preparer'
import {
  parsePreparedNearLendingSupply,
  type PreparedNearLendingSupply
} from './near-lending-supply-preparer'

const MAXIMUM_U64 = 18_446_744_073_709_551_615n
const MAXIMUM_U128 = 340_282_366_920_938_463_463_374_607_431_768_211_455n
const NEAR_YOCTO_DECIMALS = 24
const NEAR_IMPLICIT_ACCOUNT_ID = /^[0-9a-f]{64}$/

function formatNearAmount(yocto: bigint): string {
  return `${formatBaseUnitDecimalAmount(yocto, NEAR_YOCTO_DECIMALS)} NEAR`
}

export type NearTransferErrorCode =
  | 'sender-not-found'
  | 'recipient-not-found'
  | 'access-key-not-found'
  | 'access-key-not-full-access'
  | 'recipient-token-account-not-registered'
  | 'insufficient-funds'
  | 'insufficient-fee-reserve'

export class NearTransferError extends Error {
  readonly code: NearTransferErrorCode

  constructor(code: NearTransferErrorCode, message: string) {
    super(message)
    this.name = 'NearTransferError'
    this.code = code
  }
}

export interface PrepareNearNativeTransferInput {
  readonly chainId: string
  readonly accountIndex: number
  readonly signerId: string
  readonly publicKey: string
  readonly receiverId: string
  readonly depositYocto: string
  readonly rpc: Pick<
    NearReadRpc,
    | 'assertExpectedChain'
    | 'getAccount'
    | 'getTransferRecipientAccount'
    | 'getAccessKey'
    | 'getGasPrice'
    | 'getNativeTransferCostConfig'
  >
  readonly signal?: AbortSignal
  readonly stationPaysGas?: boolean
}

export interface NearTransferTransaction {
  readonly chainId: string
  readonly accountIndex: number
  readonly signerId: string
  readonly receiverId: string
  readonly nonce: string
  readonly blockHash: string
  readonly actions: readonly NearTransferAction[]
}

export type NearTransferAction =
  | Readonly<{ type: 'transfer'; depositYocto: string }>
  | NearFunctionCallAction

type NearFunctionCallAction = Readonly<{
  type: 'functionCall'
  methodName: string
  args: string
  gas: string
  depositYocto: string
}>

export interface PreparedNearNativeTransfer {
  readonly chainId: string
  readonly accountIndex: number
  readonly signerId: string
  readonly publicKey: string
  readonly receiverId: string
  readonly depositYocto: string
  readonly estimatedFeeYocto: string
  readonly expectedFeeYocto: string
  readonly maximumFeeYocto: string
  readonly storageReserveYocto: string
  readonly totalRequiredYocto: string
  readonly transaction: NearTransferTransaction
}

export interface PrepareNearTokenTransferInput {
  readonly chainId: string
  readonly accountIndex: number
  readonly assetId: string
  readonly signerId: string
  readonly publicKey: string
  readonly recipientId: string
  readonly contractId: string
  readonly amountRaw: string
  readonly rpc: Pick<
    NearReadRpc,
    | 'assertExpectedChain'
    | 'getAccount'
    | 'getAccessKey'
    | 'getFinalBlock'
    | 'getGasPrice'
    | 'getNativeTransferCostConfig'
    | 'getFungibleTokenBalance'
    | 'isTransferRecipientRegistered'
  >
  readonly signal?: AbortSignal
  readonly stationPaysGas?: boolean
  /** Review only. Describes an inactive implicit sender with a transaction that cannot be signed. */
  readonly allowInactiveSender?: boolean
}

export interface PreparedNearTokenTransfer {
  readonly kind: 'token'
  readonly chainId: string
  readonly accountIndex: number
  readonly assetId: string
  readonly signerId: string
  readonly publicKey: string
  readonly recipientId: string
  readonly contractId: string
  readonly amountRaw: string
  readonly estimatedFeeYocto: string
  readonly expectedFeeYocto: string
  readonly maximumFeeYocto: string
  readonly storageReserveYocto: string
  readonly totalRequiredYocto: string
  readonly transaction: NearTransferTransaction
}

export type PreparedNearTransfer =
  | PreparedNearNativeTransfer
  | PreparedNearTokenTransfer
  | PreparedNearLendingSupply
  | PreparedNearIntentsDeposit

function parseUnsigned(value: unknown, maximum: bigint, label: string): bigint {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`${label} must be unsigned decimal`)
  }
  const parsed = BigInt(value)
  if (parsed > maximum) throw new Error(`${label} exceeds its protocol limit`)
  return parsed
}

function readNearSigningPublicKey(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('NEAR public key must be an ed25519 or ml-dsa-65 key')
  }
  return parseNearAnyPublicKey(value).publicKey
}

function parseAccountIndex(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 0x7fffffff) {
    throw new Error('Invalid NEAR account index')
  }
  return value as number
}

function checkedU128(value: bigint, label: string): bigint {
  if (value > MAXIMUM_U128) throw new Error(`${label} exceeds u128`)
  return value
}

function readRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(`${label} must be a plain object`)
  }
  return value as Record<string, unknown>
}

function assertExactKeys(value: Record<string, unknown>, keys: readonly string[], label: string) {
  if (
    Object.keys(value).length !== keys.length ||
    !keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
  ) {
    throw new Error(`${label} has invalid fields`)
  }
}

export function parsePreparedNearNativeTransfer(value: unknown): PreparedNearNativeTransfer {
  const record = readRecord(value, 'Prepared NEAR transfer')
  assertExactKeys(
    record,
    [
      'chainId',
      'accountIndex',
      'signerId',
      'publicKey',
      'receiverId',
      'depositYocto',
      'estimatedFeeYocto',
      'expectedFeeYocto',
      'maximumFeeYocto',
      'storageReserveYocto',
      'totalRequiredYocto',
      'transaction'
    ],
    'Prepared NEAR transfer'
  )
  if (typeof record.chainId !== 'string') throw new Error('Prepared NEAR transfer has no chain')
  const chain = parseChainId(record.chainId)
  if (chain.namespace !== 'near') throw new Error('Prepared NEAR transfer has the wrong chain')
  const accountIndex = parseAccountIndex(record.accountIndex)
  const signerId = parseNearAccountId(record.signerId, 'Prepared NEAR signer account ID')
  const publicKey = readNearSigningPublicKey(record.publicKey)
  assertNearImplicitAccountSigner(
    signerId,
    publicKey,
    'Prepared NEAR signer does not match its public key'
  )
  const receiverId = parseNearAccountId(record.receiverId, 'Prepared NEAR receiver account ID')
  const deposit = parseUnsigned(record.depositYocto, MAXIMUM_U128, 'NEAR transfer amount')
  const estimatedFee = parseUnsigned(record.estimatedFeeYocto, MAXIMUM_U128, 'NEAR estimated fee')
  const expectedFee = parseUnsigned(record.expectedFeeYocto, MAXIMUM_U128, 'NEAR network fee')
  const maximumFee = parseUnsigned(record.maximumFeeYocto, MAXIMUM_U128, 'NEAR maximum fee')
  const storageReserve = parseUnsigned(
    record.storageReserveYocto,
    MAXIMUM_U128,
    'NEAR storage reserve'
  )
  const totalRequired = parseUnsigned(record.totalRequiredYocto, MAXIMUM_U128, 'NEAR total debit')
  if (
    deposit === 0n ||
    estimatedFee > maximumFee ||
    expectedFee > maximumFee ||
    totalRequired !== deposit + maximumFee + storageReserve
  ) {
    throw new Error('Prepared NEAR transfer has invalid debit fields')
  }
  const transaction = readRecord(record.transaction, 'Prepared NEAR transaction')
  assertExactKeys(
    transaction,
    ['chainId', 'accountIndex', 'signerId', 'receiverId', 'nonce', 'blockHash', 'actions'],
    'Prepared NEAR transaction'
  )
  if (
    transaction.chainId !== chain.id ||
    transaction.accountIndex !== accountIndex ||
    transaction.signerId !== signerId ||
    transaction.receiverId !== receiverId ||
    !Array.isArray(transaction.actions) ||
    transaction.actions.length !== 1
  ) {
    throw new Error('Prepared NEAR transaction does not match its approval fields')
  }
  const nonce = parseUnsigned(transaction.nonce, MAXIMUM_U64, 'NEAR transaction nonce')
  if (nonce === 0n) throw new Error('Prepared NEAR transaction nonce must be positive')
  const blockHash = parseNearBase58(transaction.blockHash, 32, 'Prepared NEAR block hash')
  const action = readRecord(transaction.actions[0], 'Prepared NEAR transfer action')
  assertExactKeys(action, ['type', 'depositYocto'], 'Prepared NEAR transfer action')
  if (action.type !== 'transfer' || action.depositYocto !== deposit.toString()) {
    throw new Error('Prepared NEAR transfer action does not match its amount')
  }
  const parsedTransaction: NearTransferTransaction = Object.freeze({
    chainId: chain.id,
    accountIndex,
    signerId,
    receiverId,
    nonce: nonce.toString(),
    blockHash,
    actions: Object.freeze([
      Object.freeze({ type: 'transfer' as const, depositYocto: deposit.toString() })
    ]) as NearTransferTransaction['actions']
  })
  return Object.freeze({
    chainId: chain.id,
    accountIndex,
    signerId,
    publicKey,
    receiverId,
    depositYocto: deposit.toString(),
    estimatedFeeYocto: estimatedFee.toString(),
    expectedFeeYocto: expectedFee.toString(),
    maximumFeeYocto: maximumFee.toString(),
    storageReserveYocto: storageReserve.toString(),
    totalRequiredYocto: totalRequired.toString(),
    transaction: parsedTransaction
  })
}

function tokenRegistrationDeposit(actions: NearTransferTransaction['actions']): bigint {
  return actions.some(
    action => action.type === 'functionCall' && action.methodName === 'storage_deposit'
  )
    ? NEAR_STORAGE_DEPOSIT_YOCTO
    : 0n
}

function tokenRegistrationAction(recipientId: string): NearFunctionCallAction {
  return Object.freeze({
    type: 'functionCall' as const,
    methodName: 'storage_deposit',
    args: encodeNearFunctionArgs(
      Object.freeze({ account_id: recipientId, registration_only: true })
    ),
    gas: NEAR_STORAGE_DEPOSIT_GAS.toString(),
    depositYocto: NEAR_STORAGE_DEPOSIT_YOCTO.toString()
  })
}

function tokenTransferAction(recipientId: string, amount: string): NearFunctionCallAction {
  return Object.freeze({
    type: 'functionCall' as const,
    methodName: 'ft_transfer' as const,
    args: encodeNearFunctionArgs(Object.freeze({ receiver_id: recipientId, amount })),
    gas: FUNGIBLE_TOKEN_TRANSFER_GAS.toString(),
    depositYocto: '1' as const
  })
}

function readPreparedTokenActions(
  value: readonly unknown[],
  recipientId: string,
  amount: string
): NearTransferTransaction['actions'] {
  if (value.length !== 1 && value.length !== 2) {
    throw new Error('Prepared NEAR token transaction does not match its approval fields')
  }
  const expected: readonly NearFunctionCallAction[] =
    value.length === 2
      ? [tokenRegistrationAction(recipientId), tokenTransferAction(recipientId, amount)]
      : [tokenTransferAction(recipientId, amount)]
  for (let index = 0; index < expected.length; index += 1) {
    const action = readRecord(value[index], 'Prepared NEAR token transfer action')
    assertExactKeys(
      action,
      ['type', 'methodName', 'args', 'gas', 'depositYocto'],
      'Prepared NEAR token transfer action'
    )
    const wanted = expected[index]
    if (
      wanted === undefined ||
      action.type !== wanted.type ||
      action.methodName !== wanted.methodName ||
      action.args !== wanted.args ||
      action.gas !== wanted.gas ||
      action.depositYocto !== wanted.depositYocto
    ) {
      throw new Error('Prepared NEAR token transfer action does not match its intent')
    }
  }
  return Object.freeze(expected) as NearTransferTransaction['actions']
}

export function parsePreparedNearTokenTransfer(value: unknown): PreparedNearTokenTransfer {
  const record = readRecord(value, 'Prepared NEAR token transfer')
  assertExactKeys(
    record,
    [
      'kind',
      'chainId',
      'accountIndex',
      'assetId',
      'signerId',
      'publicKey',
      'recipientId',
      'contractId',
      'amountRaw',
      'estimatedFeeYocto',
      'expectedFeeYocto',
      'maximumFeeYocto',
      'storageReserveYocto',
      'totalRequiredYocto',
      'transaction'
    ],
    'Prepared NEAR token transfer'
  )
  if (
    record.kind !== 'token' ||
    typeof record.chainId !== 'string' ||
    typeof record.assetId !== 'string'
  ) {
    throw new Error('Invalid prepared NEAR token transfer')
  }
  const chain = parseChainId(record.chainId)
  if (chain.namespace !== 'near')
    throw new Error('Prepared NEAR token transfer has the wrong chain')
  const accountIndex = parseAccountIndex(record.accountIndex)
  const signerId = parseNearAccountId(record.signerId, 'Prepared NEAR token signer account ID')
  const publicKey = readNearSigningPublicKey(record.publicKey)
  assertNearImplicitAccountSigner(
    signerId,
    publicKey,
    'Prepared NEAR token signer does not match its public key'
  )
  const recipientId = parseNearAccountId(record.recipientId, 'Prepared NEAR token recipient')
  const contractId = parseNearAccountId(record.contractId, 'Prepared NEAR token contract')
  if (record.assetId !== `${chain.id}/nep141:${contractId.replace(/_/g, '%5F')}`) {
    throw new Error('Prepared NEAR token asset does not match its contract')
  }
  const amount = parseUnsigned(record.amountRaw, MAXIMUM_U128, 'NEAR token transfer amount')
  const estimatedFee = parseUnsigned(record.estimatedFeeYocto, MAXIMUM_U128, 'NEAR estimated fee')
  const expectedFee = parseUnsigned(record.expectedFeeYocto, MAXIMUM_U128, 'NEAR network fee')
  const maximumFee = parseUnsigned(record.maximumFeeYocto, MAXIMUM_U128, 'NEAR maximum fee')
  const storageReserve = parseUnsigned(
    record.storageReserveYocto,
    MAXIMUM_U128,
    'NEAR storage reserve'
  )
  const totalRequired = parseUnsigned(record.totalRequiredYocto, MAXIMUM_U128, 'NEAR total debit')
  const transaction = readRecord(record.transaction, 'Prepared NEAR token transaction')
  assertExactKeys(
    transaction,
    ['chainId', 'accountIndex', 'signerId', 'receiverId', 'nonce', 'blockHash', 'actions'],
    'Prepared NEAR token transaction'
  )
  if (
    transaction.chainId !== chain.id ||
    transaction.accountIndex !== accountIndex ||
    transaction.signerId !== signerId ||
    transaction.receiverId !== contractId ||
    !Array.isArray(transaction.actions)
  ) {
    throw new Error('Prepared NEAR token transaction does not match its approval fields')
  }
  const nonce = parseUnsigned(transaction.nonce, MAXIMUM_U64, 'NEAR transaction nonce')
  if (nonce === 0n) throw new Error('Prepared NEAR transaction nonce must be positive')
  const blockHash = parseNearBase58(transaction.blockHash, 32, 'Prepared NEAR block hash')
  const actions = readPreparedTokenActions(transaction.actions, recipientId, amount.toString())
  if (
    amount === 0n ||
    estimatedFee > maximumFee ||
    expectedFee > maximumFee ||
    totalRequired !== maximumFee + storageReserve + 1n + tokenRegistrationDeposit(actions)
  ) {
    throw new Error('Prepared NEAR token transfer has invalid debit fields')
  }
  return Object.freeze({
    kind: 'token',
    chainId: chain.id,
    accountIndex,
    assetId: record.assetId,
    signerId,
    publicKey,
    recipientId,
    contractId,
    amountRaw: amount.toString(),
    estimatedFeeYocto: estimatedFee.toString(),
    expectedFeeYocto: expectedFee.toString(),
    maximumFeeYocto: maximumFee.toString(),
    storageReserveYocto: storageReserve.toString(),
    totalRequiredYocto: totalRequired.toString(),
    transaction: Object.freeze({
      chainId: chain.id,
      accountIndex,
      signerId,
      receiverId: contractId,
      nonce: nonce.toString(),
      blockHash,
      actions
    })
  })
}

export function parsePreparedNearTransfer(value: unknown): PreparedNearTransfer {
  const record = readRecord(value, 'Prepared NEAR transfer')
  if (record.kind === 'token') return parsePreparedNearTokenTransfer(record)
  if (record.kind === 'lending-supply') return parsePreparedNearLendingSupply(record)
  if (record.kind === 'intents-deposit') return parsePreparedNearIntentsDeposit(record)
  return parsePreparedNearNativeTransfer(record)
}

function componentGas(
  cost: NearGasCostComponents,
  selfTransfer: boolean,
  sendLabel: string,
  executionLabel: string
): bigint {
  return (
    parseUnsigned(selfTransfer ? cost.sendSirGas : cost.sendNotSirGas, MAXIMUM_U64, sendLabel) +
    parseUnsigned(cost.executionGas, MAXIMUM_U64, executionLabel)
  )
}

function nativeTransferGas(
  selfTransfer: boolean,
  implicitReceiver: boolean,
  costs: Awaited<ReturnType<NearReadRpc['getNativeTransferCostConfig']>>
): bigint {
  const receiptAndTransfer =
    componentGas(
      costs.actionReceiptCreation,
      selfTransfer,
      'NEAR receipt send gas',
      'NEAR receipt execution gas'
    ) +
    componentGas(
      costs.transfer,
      selfTransfer,
      'NEAR transfer send gas',
      'NEAR transfer execution gas'
    )
  if (!implicitReceiver) return receiptAndTransfer
  // Implicit accounts are created by this Transfer when absent. The protocol
  // prices create-account and full-access-key gas on every 64-hex receiver.
  return (
    receiptAndTransfer +
    componentGas(
      costs.createAccount,
      selfTransfer,
      'NEAR create account send gas',
      'NEAR create account execution gas'
    ) +
    componentGas(
      costs.addFullAccessKey,
      selfTransfer,
      'NEAR full access key send gas',
      'NEAR full access key execution gas'
    )
  )
}

export async function prepareNearNativeTransfer(
  input: PrepareNearNativeTransferInput
): Promise<PreparedNearNativeTransfer> {
  const chainId = parseChainId(input.chainId)
  if (chainId.namespace !== 'near') throw new Error('NEAR transfer requires a NEAR chain')
  const accountIndex = parseAccountIndex(input.accountIndex)
  const signerId = parseNearAccountId(input.signerId, 'NEAR signer account ID')
  const receiverId = parseNearAccountId(input.receiverId, 'NEAR receiver account ID')
  const publicKey = readNearSigningPublicKey(input.publicKey)
  assertNearImplicitAccountSigner(signerId, publicKey, 'NEAR signer does not match its public key')
  const deposit = parseUnsigned(input.depositYocto, MAXIMUM_U128, 'NEAR transfer amount')
  if (deposit === 0n) throw new Error('NEAR transfer amount must be greater than zero')

  await input.rpc.assertExpectedChain(input.signal)
  const [sender, receiver, accessKey, gasPriceRaw, costs] = await Promise.all([
    input.rpc.getAccount(signerId, input.signal),
    signerId === receiverId
      ? input.rpc.getAccount(signerId, input.signal)
      : input.rpc.getTransferRecipientAccount(receiverId, input.signal),
    input.rpc.getAccessKey(signerId, publicKey, input.signal),
    input.rpc.getGasPrice(input.signal),
    input.rpc.getNativeTransferCostConfig(input.signal)
  ])
  if (sender === null) {
    throw new NearTransferError('sender-not-found', 'NEAR sender account was not found')
  }
  const implicitReceiver = NEAR_IMPLICIT_ACCOUNT_ID.test(receiverId)
  if (receiver === null && !implicitReceiver) {
    throw new NearTransferError(
      'recipient-not-found',
      'NEAR recipient account must exist before this transfer can be prepared'
    )
  }
  if (accessKey === null) {
    throw new NearTransferError(
      'access-key-not-found',
      'The derived NEAR access key is not registered on the sender account'
    )
  }
  if (accessKey.permission.kind !== 'full-access') {
    throw new NearTransferError(
      'access-key-not-full-access',
      'NEAR native transfers require a full-access key'
    )
  }

  const nonce = parseUnsigned(accessKey.nonce, MAXIMUM_U64, 'NEAR access key nonce')
  if (nonce === MAXIMUM_U64) throw new Error('NEAR access key nonce is exhausted')
  const extraExecutionGas = nearMlDsaExtraExecutionGas(publicKey)
  const gasUnits = checkedU128(
    nativeTransferGas(signerId === receiverId, implicitReceiver, costs) + extraExecutionGas,
    'NEAR action gas'
  )
  const gasPrice = parseUnsigned(gasPriceRaw, MAXIMUM_U128, 'NEAR gas price')
  const minimumPurchasePrice = parseUnsigned(
    costs.minGasPurchasePriceRaw,
    MAXIMUM_U128,
    'NEAR minimum gas purchase price'
  )
  const estimatedFee = checkedU128(gasUnits * gasPrice, 'NEAR estimated fee')
  const maximumFee = checkedU128(
    gasUnits * (gasPrice > minimumPurchasePrice ? gasPrice : minimumPurchasePrice),
    'NEAR maximum fee'
  )
  const expectedFee = nearExpectedNetworkFeeFromConfig({
    gasPriceYocto: gasPrice,
    costs,
    selfReceiver: signerId === receiverId,
    implicitReceiver,
    createsImplicitAccount: receiver === null,
    actions: [{ kind: 'transfer' }],
    extraExecutionGas
  })
  if (expectedFee > maximumFee) throw new Error('NEAR network fee exceeds its prepaid maximum')
  const storageAmountPerByte = parseUnsigned(
    costs.storageAmountPerByteRaw,
    MAXIMUM_U128,
    'NEAR storage amount per byte'
  )
  const storageReserve = nearAccountStorageReserveYocto(
    BigInt(sender.storageUsage),
    storageAmountPerByte
  )
  const totalRequired = checkedU128(deposit + maximumFee + storageReserve, 'NEAR total debit')
  const balance = parseUnsigned(sender.amountRaw, MAXIMUM_U128, 'NEAR sender balance')
  if (deposit > balance) {
    throw new NearTransferError(
      'insufficient-funds',
      `NEAR balance cannot cover the transfer, maximum fee, and storage reserve, totalRequired: ${formatNearAmount(totalRequired)}, balance: ${formatNearAmount(balance)}`
    )
  }
  if (input.stationPaysGas !== true && totalRequired > balance) {
    throw new NearTransferError(
      'insufficient-fee-reserve',
      `NEAR balance cannot cover the transfer, maximum fee, and storage reserve, totalRequired: ${formatNearAmount(totalRequired)}, balance: ${formatNearAmount(balance)}`
    )
  }

  const transaction: NearTransferTransaction = Object.freeze({
    chainId: chainId.id,
    accountIndex,
    signerId,
    receiverId,
    nonce: (nonce + 1n).toString(),
    blockHash: accessKey.blockHash,
    actions: Object.freeze([
      Object.freeze({ type: 'transfer' as const, depositYocto: deposit.toString() })
    ]) as NearTransferTransaction['actions']
  })
  return Object.freeze({
    chainId: chainId.id,
    accountIndex,
    signerId,
    publicKey,
    receiverId,
    depositYocto: deposit.toString(),
    estimatedFeeYocto: estimatedFee.toString(),
    expectedFeeYocto: expectedFee.toString(),
    maximumFeeYocto: maximumFee.toString(),
    storageReserveYocto: storageReserve.toString(),
    totalRequiredYocto: totalRequired.toString(),
    transaction
  })
}

export async function prepareNearTokenTransfer(
  input: PrepareNearTokenTransferInput
): Promise<PreparedNearTokenTransfer> {
  const chainId = parseChainId(input.chainId)
  if (chainId.namespace !== 'near') throw new Error('NEAR transfer requires a NEAR chain')
  const accountIndex = parseAccountIndex(input.accountIndex)
  const signerId = parseNearAccountId(input.signerId, 'NEAR signer account ID')
  const recipientId = parseNearAccountId(input.recipientId, 'NEAR token recipient account ID')
  const contractId = parseNearAccountId(input.contractId, 'NEAR fungible token contract ID')
  const expectedAssetId = `${chainId.id}/nep141:${contractId.replace(/_/g, '%5F')}`
  if (input.assetId !== expectedAssetId)
    throw new Error('NEAR token asset does not match its contract')
  const publicKey = readNearSigningPublicKey(input.publicKey)
  assertNearImplicitAccountSigner(signerId, publicKey, 'NEAR signer does not match its public key')
  const amount = parseUnsigned(input.amountRaw, MAXIMUM_U128, 'NEAR token transfer amount')
  if (amount === 0n) throw new Error('NEAR token transfer amount must be greater than zero')

  await input.rpc.assertExpectedChain(input.signal)
  const [senderAccount, senderAccessKey, gasPriceRaw, costs, tokenBalance, recipientRegistered] =
    await Promise.all([
      input.rpc.getAccount(signerId, input.signal),
      input.rpc.getAccessKey(signerId, publicKey, input.signal),
      input.rpc.getGasPrice(input.signal),
      input.rpc.getNativeTransferCostConfig(input.signal),
      input.rpc.getFungibleTokenBalance(contractId, signerId, input.signal),
      input.rpc.isTransferRecipientRegistered(contractId, recipientId, input.signal)
    ])
  const { account: sender, accessKey } = await resolveNearTransactionSender({
    signerId,
    publicKey,
    account: senderAccount,
    accessKey: senderAccessKey,
    allowInactiveSender: input.stationPaysGas === true && input.allowInactiveSender === true,
    fullAccessMessage: 'NEAR token transfers require a full-access key',
    rpc: input.rpc,
    signal: input.signal
  })
  if (BigInt(tokenBalance.amountRaw) < amount) {
    throw new NearTransferError('insufficient-funds', 'NEAR token balance is insufficient')
  }
  const nonce = parseUnsigned(accessKey.nonce, MAXIMUM_U64, 'NEAR access key nonce')
  if (nonce === MAXIMUM_U64) throw new Error('NEAR access key nonce is exhausted')
  const gasPrice = parseUnsigned(gasPriceRaw, MAXIMUM_U128, 'NEAR gas price')
  const minimumPurchasePrice = parseUnsigned(
    costs.minGasPurchasePriceRaw,
    MAXIMUM_U128,
    'NEAR minimum gas purchase price'
  )
  const extraExecutionGas = nearMlDsaExtraExecutionGas(publicKey)
  const registerRecipient = !recipientRegistered
  const attachedGas =
    FUNGIBLE_TOKEN_TRANSFER_GAS + (registerRecipient ? NEAR_STORAGE_DEPOSIT_GAS : 0n)
  const feeGas = checkedU128(attachedGas + extraExecutionGas, 'NEAR action gas')
  const estimatedFee = checkedU128(feeGas * gasPrice, 'NEAR estimated fee')
  const maximumFee = checkedU128(
    feeGas * (gasPrice > minimumPurchasePrice ? gasPrice : minimumPurchasePrice),
    'NEAR maximum fee'
  )
  const transferArgs = Object.freeze({ receiver_id: recipientId, amount: amount.toString() })
  const registrationArgs = Object.freeze({ account_id: recipientId, registration_only: true })
  const expectedFee = nearExpectedNetworkFeeFromConfig({
    gasPriceYocto: gasPrice,
    costs,
    selfReceiver: signerId === contractId,
    actions: [
      ...(registerRecipient
        ? [
            {
              kind: 'function-call' as const,
              methodName: 'storage_deposit',
              argsByteLength: nearFunctionCallArgBytes('storage_deposit', registrationArgs),
              attachedGas: NEAR_STORAGE_DEPOSIT_GAS
            }
          ]
        : []),
      {
        kind: 'function-call' as const,
        methodName: 'ft_transfer',
        argsByteLength: nearFunctionCallArgBytes('ft_transfer', transferArgs),
        attachedGas: FUNGIBLE_TOKEN_TRANSFER_GAS
      }
    ],
    extraExecutionGas
  })
  if (expectedFee > maximumFee) throw new Error('NEAR network fee exceeds its prepaid maximum')
  const storageAmountPerByte = parseUnsigned(
    costs.storageAmountPerByteRaw,
    MAXIMUM_U128,
    'NEAR storage amount per byte'
  )
  const storageReserve = nearAccountStorageReserveYocto(
    BigInt(sender.storageUsage),
    storageAmountPerByte
  )
  const registrationDeposit = registerRecipient ? NEAR_STORAGE_DEPOSIT_YOCTO : 0n
  const attachedDeposits = 1n + registrationDeposit
  const totalRequired = checkedU128(
    maximumFee + storageReserve + attachedDeposits,
    'NEAR total debit'
  )
  const senderBalance = parseUnsigned(sender.amountRaw, MAXIMUM_U128, 'NEAR sender balance')
  // Attached deposits are reported before the fee reserve, because they are principal. Gas Station
  // funds the deposits of a token transfer together with its gas; the sender only needs them when
  // it pays the transfer itself.
  if (input.stationPaysGas !== true) {
    if (attachedDeposits > senderBalance) {
      throw new NearTransferError(
        'insufficient-funds',
        'NEAR balance cannot cover the token transfer deposits'
      )
    }
    if (totalRequired > senderBalance) {
      throw new NearTransferError(
        'insufficient-fee-reserve',
        'NEAR balance cannot cover the token transfer fee and storage reserve'
      )
    }
  }
  const actions = (
    registerRecipient
      ? [tokenRegistrationAction(recipientId), tokenTransferAction(recipientId, amount.toString())]
      : [tokenTransferAction(recipientId, amount.toString())]
  ) as NearTransferTransaction['actions']
  const transaction: NearTransferTransaction = Object.freeze({
    chainId: chainId.id,
    accountIndex,
    signerId,
    receiverId: contractId,
    nonce: (nonce + 1n).toString(),
    blockHash: accessKey.blockHash,
    actions: Object.freeze(actions)
  })
  return Object.freeze({
    kind: 'token',
    chainId: chainId.id,
    accountIndex,
    assetId: expectedAssetId,
    signerId,
    publicKey,
    recipientId,
    contractId,
    amountRaw: amount.toString(),
    estimatedFeeYocto: estimatedFee.toString(),
    expectedFeeYocto: expectedFee.toString(),
    maximumFeeYocto: maximumFee.toString(),
    storageReserveYocto: storageReserve.toString(),
    totalRequiredYocto: totalRequired.toString(),
    transaction
  })
}

export async function computeNearTransactionFingerprint(
  transaction: NearTransferTransaction
): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(transaction))
  )
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function assertNearTransferSigningMatchesPrepared(
  prepared: PreparedNearTransfer,
  signing: PreparedSigningCommand
): Promise<void> {
  if (
    signing.chainId !== prepared.chainId ||
    signing.operation !== 'transaction' ||
    (signing.execution.kind === 'external' &&
      (signing.execution.request.encoding !== 'base64' ||
        typeof signing.execution.request.value !== 'string')) ||
    signing.summary.schema !== 'near.transaction.v1' ||
    signing.summary.review.level !== 'standard' ||
    signing.summary.review.issues.length !== 0 ||
    signing.payloadFingerprint.digestHex !==
      (await computeNearTransactionFingerprint(prepared.transaction))
  ) {
    throw new Error('NEAR signing command does not match the prepared transfer')
  }
  const fields = signing.summary.fields
  if (signing.execution.kind === 'external') {
    const { payloadBase64 } = encodeNearTransferTransaction(prepared)
    if (signing.execution.request.value !== payloadBase64) {
      throw new Error('NEAR external signing request does not match the prepared transfer')
    }
  }
  if (
    fields.signerId !== prepared.signerId ||
    fields.publicKey !== prepared.publicKey ||
    fields.nonce !== prepared.transaction.nonce ||
    fields.receiverId !== prepared.transaction.receiverId ||
    fields.blockHash !== prepared.transaction.blockHash ||
    fields.actions.length !== prepared.transaction.actions.length
  ) {
    throw new Error('NEAR signing summary does not match the prepared transfer')
  }
  for (let index = 0; index < prepared.transaction.actions.length; index += 1) {
    const preparedAction = prepared.transaction.actions[index]
    const action = fields.actions[index]
    const matches =
      preparedAction.type === 'transfer'
        ? action?.kind === 'transfer' && action.depositYocto === preparedAction.depositYocto
        : action?.kind === 'function-call' &&
          action.methodName === preparedAction.methodName &&
          action.args.encoding === 'base64' &&
          action.args.value === preparedAction.args &&
          action.gas === preparedAction.gas &&
          action.depositYocto === preparedAction.depositYocto
    if (!matches) throw new Error('NEAR signing summary does not match the prepared transfer')
  }
  if ('kind' in prepared) {
    switch (prepared.kind) {
      case 'token': {
        const transfer = prepared.transaction.actions.at(-1)
        const registration =
          prepared.transaction.actions.length === 2 ? prepared.transaction.actions[0] : null
        if (
          fields.receiverId !== prepared.contractId ||
          (prepared.transaction.actions.length !== 1 &&
            prepared.transaction.actions.length !== 2) ||
          transfer?.type !== 'functionCall' ||
          transfer.methodName !== 'ft_transfer' ||
          transfer.gas !== FUNGIBLE_TOKEN_TRANSFER_GAS.toString() ||
          transfer.depositYocto !== '1' ||
          (registration !== null &&
            (registration.type !== 'functionCall' ||
              registration.methodName !== 'storage_deposit' ||
              registration.gas !== NEAR_STORAGE_DEPOSIT_GAS.toString() ||
              registration.depositYocto !== NEAR_STORAGE_DEPOSIT_YOCTO.toString()))
        ) {
          throw new Error('NEAR signing summary does not match the prepared token transfer')
        }
        return
      }
      case 'lending-supply':
        if (fields.receiverId !== prepared.tokenContractId) {
          throw new Error('NEAR signing summary does not match the prepared Lending Supply')
        }
        return
      case 'intents-deposit':
        if (
          fields.receiverId !== prepared.tokenContractId ||
          prepared.wrapAmountYocto !==
            prepared.transaction.actions
              .reduce(
                (total, action) =>
                  action.type === 'functionCall' && action.methodName === 'near_deposit'
                    ? total + BigInt(action.depositYocto)
                    : total,
                0n
              )
              .toString() ||
          prepared.storageFeeYocto !==
            prepared.transaction.actions
              .reduce(
                (total, action) =>
                  action.type === 'functionCall' && action.methodName === 'storage_deposit'
                    ? total + BigInt(action.depositYocto)
                    : total,
                0n
              )
              .toString()
        ) {
          throw new Error('NEAR signing summary does not match the prepared Intents deposit')
        }
        return
      default: {
        const unreachable: never = prepared
        throw new Error(
          `Unsupported NEAR transfer kind: ${(unreachable as { kind?: string }).kind ?? 'unknown'}`
        )
      }
    }
  }
  const action = fields.actions[0]
  if (action?.kind !== 'transfer' || action.depositYocto !== prepared.depositYocto) {
    throw new Error('NEAR signing summary does not match the prepared native transfer')
  }
}
