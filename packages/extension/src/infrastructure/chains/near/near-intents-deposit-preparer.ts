import {
  assertNearImplicitAccountSigner,
  parseNearAccountId,
  parseNearAnyPublicKey,
  parseNearBase58
} from '@/core/chains/near'
import {
  decodeNearContractId,
  isNearPortfolioContractId,
  NEAR_MAINNET_NATIVE_ASSET_ID,
  nearChainBridgeProtocolAssetId,
  nearFungibleAssetId
} from '@/core/chains/near/near-portfolio-assets'
import { parseAssetId, parseChainId } from '@/core/chains/registry'
import {
  buildNearConfidentialFungibleDepositActions,
  buildNearIntentsDepositActions,
  nearConfidentialDepositContractId,
  nearConfidentialDepositFeeAttachedYocto,
  nearIntentsDepositMaximumYocto,
  NEAR_FT_TRANSFER_DEPOSIT_YOCTO,
  NEAR_FT_TRANSFER_GAS,
  NEAR_STORAGE_DEPOSIT_GAS,
  NEAR_STORAGE_DEPOSIT_YOCTO,
  NEAR_WRAP_DEPOSIT_GAS,
  WRAP_NEAR_CONTRACT_ID,
  type NearIntentsDepositAction
} from '@/core/chains/near/near-intents-deposit-actions'
import {
  nearAccountStorageReserveYocto,
  nearPrepaidMaximumFeeYocto,
  nearSpendableNativeYocto
} from '@/core/chains/near/near-native-reserve'

import { resolveNearTransactionSender } from './near-inactive-sender'
import { encodeNearFunctionArgs } from './near-rpc-codecs'
import {
  nearExpectedNetworkFeeFromConfig,
  nearFunctionCallArgBytes,
  nearMlDsaExtraExecutionGas
} from './near-network-fee'
import type { NearNativeTransferCostConfig } from './near-rpc-types'
import { formatNearBalanceShortage } from './near-rpc-client'
import type { NearReadRpc } from './near-rpc-types'
import {
  NearTransferError,
  type NearTransferAction,
  type NearTransferTransaction
} from './near-transfer-preparer'

const MAXIMUM_U64 = 18_446_744_073_709_551_615n
const MAXIMUM_U128 = 340_282_366_920_938_463_463_374_607_431_768_211_455n
const MAINNET_CHAIN_ID = 'near:mainnet'

export interface PrepareNearConfidentialFungibleDepositInput {
  readonly chainId: string
  readonly accountIndex: number
  readonly assetId: string
  readonly signerId: string
  readonly publicKey: string
  readonly depositAddress: string
  readonly amountRaw: string
  /** Quote origin. Omitted origins use `nep141:{contract}`, which rejects bridge contracts. */
  readonly originAssetId?: string
  readonly rpc: PrepareNearIntentsDepositInput['rpc']
  readonly signal?: AbortSignal
  readonly stationPaysGas?: boolean
  /** Review only. Describes an inactive implicit sender with a transaction that cannot be signed. */
  readonly allowInactiveSender?: boolean
}

export interface PreparedNearConfidentialFungibleDeposit {
  readonly kind: 'confidential-ft-deposit'
  readonly chainId: string
  readonly accountIndex: number
  readonly assetId: string
  readonly signerId: string
  readonly publicKey: string
  readonly recipientId: string
  readonly tokenContractId: string
  readonly amountRaw: string
  readonly storageFeeYocto: string
  readonly estimatedFeeYocto: string
  readonly expectedFeeYocto: string
  readonly maximumFeeYocto: string
  readonly storageReserveYocto: string
  readonly totalRequiredYocto: string
  readonly transaction: NearTransferTransaction
}

export type PreparedNearConfidentialDeposit =
  | PreparedNearIntentsDeposit
  | PreparedNearConfidentialFungibleDeposit

export interface PrepareNearIntentsDepositInput {
  readonly chainId: string
  readonly accountIndex: number
  readonly signerId: string
  readonly publicKey: string
  readonly depositAddress: string
  readonly amountRaw: string
  readonly memo?: string
  /** Omitted means wrap the shortfall. False spends only existing wNEAR. */
  readonly wrapShortfall?: boolean
  /**
   * When set, the plan uses this wNEAR balance instead of the chain balance.
   * Shield native NEAR passes 0 so near_deposit covers the full amount.
   */
  readonly wrappedBalanceRaw?: string
  readonly rpc: Pick<
    NearReadRpc,
    | 'assertExpectedChain'
    | 'getAccount'
    | 'getAccessKey'
    | 'getFinalBlock'
    | 'getGasPrice'
    | 'getNativeTransferCostConfig'
    | 'getFungibleTokenBalance'
    | 'isFungibleTokenAccountRegistered'
    | 'isTransferRecipientRegistered'
  >
  readonly signal?: AbortSignal
  readonly stationPaysGas?: boolean
  /** Review only. Describes an inactive implicit sender with a transaction that cannot be signed. */
  readonly allowInactiveSender?: boolean
}

export interface PreparedNearIntentsDeposit {
  readonly kind: 'intents-deposit'
  readonly chainId: string
  readonly accountIndex: number
  readonly assetId: string
  readonly signerId: string
  readonly publicKey: string
  readonly recipientId: string
  readonly tokenContractId: typeof WRAP_NEAR_CONTRACT_ID
  readonly amountRaw: string
  readonly memo?: string
  readonly wrapAmountYocto: string
  readonly storageFeeYocto: string
  readonly estimatedFeeYocto: string
  readonly expectedFeeYocto: string
  readonly maximumFeeYocto: string
  readonly storageReserveYocto: string
  readonly totalRequiredYocto: string
  readonly transaction: NearTransferTransaction
}

function parseUnsigned(value: unknown, maximum: bigint, label: string): bigint {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`${label} must be unsigned decimal`)
  }
  const parsed = BigInt(value)
  if (parsed > maximum) throw new Error(`${label} exceeds its protocol limit`)
  return parsed
}

function parseAccountIndex(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 0x7fffffff) {
    throw new Error('Invalid NEAR account index')
  }
  return value as number
}

function checkedU128(value: bigint, label: string): bigint {
  if (value < 0n || value > MAXIMUM_U128) throw new Error(`${label} exceeds u128`)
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

function readNearSigningPublicKey(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('NEAR public key must be an ed25519 or ml-dsa-65 key')
  }
  return parseNearAnyPublicKey(value).publicKey
}

function expectedDepositFeeYocto(input: {
  readonly gasPriceYocto: bigint
  readonly costs: NearNativeTransferCostConfig
  readonly selfReceiver: boolean
  readonly actions: readonly NearIntentsDepositAction[]
  readonly extraExecutionGas?: bigint
}): bigint {
  return nearExpectedNetworkFeeFromConfig({
    gasPriceYocto: input.gasPriceYocto,
    costs: input.costs,
    selfReceiver: input.selfReceiver,
    actions: input.actions.map(action => ({
      kind: 'function-call' as const,
      methodName: action.methodName,
      argsByteLength: nearFunctionCallArgBytes(action.methodName, action.args),
      attachedGas: BigInt(action.gas)
    })),
    extraExecutionGas: input.extraExecutionGas ?? 0n
  })
}

function encodeAction(action: NearIntentsDepositAction): NearTransferAction {
  return Object.freeze({
    type: 'functionCall' as const,
    methodName: action.methodName,
    args: encodeNearFunctionArgs(action.args),
    gas: action.gas,
    depositYocto: action.depositYocto
  })
}

export async function prepareNearIntentsDeposit(
  input: PrepareNearIntentsDepositInput
): Promise<PreparedNearIntentsDeposit> {
  const chainId = parseChainId(input.chainId)
  if (chainId.id !== MAINNET_CHAIN_ID) {
    throw new Error('NEAR Intents deposit requires NEAR mainnet')
  }
  const accountIndex = parseAccountIndex(input.accountIndex)
  const signerId = parseNearAccountId(input.signerId, 'NEAR signer account ID')
  const depositAddress = parseNearAccountId(input.depositAddress, 'NEAR Intents deposit address')
  const publicKey = readNearSigningPublicKey(input.publicKey)
  assertNearImplicitAccountSigner(signerId, publicKey, 'NEAR signer does not match its public key')
  const amount = parseUnsigned(input.amountRaw, MAXIMUM_U128, 'NEAR Intents deposit amount')
  if (amount === 0n) throw new Error('NEAR Intents deposit amount must be greater than zero')
  const assetId = `${chainId.id}/nep141:${WRAP_NEAR_CONTRACT_ID}`

  await input.rpc.assertExpectedChain(input.signal)
  const [
    senderAccount,
    senderAccessKey,
    gasPriceRaw,
    costs,
    wrappedBalance,
    signerRegistered,
    recipientRegistered
  ] = await Promise.all([
    input.rpc.getAccount(signerId, input.signal),
    input.rpc.getAccessKey(signerId, publicKey, input.signal),
    input.rpc.getGasPrice(input.signal),
    input.rpc.getNativeTransferCostConfig(input.signal),
    input.rpc.getFungibleTokenBalance(WRAP_NEAR_CONTRACT_ID, signerId, input.signal),
    input.rpc.isFungibleTokenAccountRegistered(WRAP_NEAR_CONTRACT_ID, signerId, input.signal),
    input.rpc.isTransferRecipientRegistered(WRAP_NEAR_CONTRACT_ID, depositAddress, input.signal)
  ])
  const {
    active,
    account: sender,
    accessKey
  } = await resolveNearTransactionSender({
    signerId,
    publicKey,
    account: senderAccount,
    accessKey: senderAccessKey,
    allowInactiveSender: input.stationPaysGas === true && input.allowInactiveSender === true,
    fullAccessMessage: 'NEAR Intents deposits require a full-access key',
    rpc: input.rpc,
    signal: input.signal
  })
  if (
    wrappedBalance.contractId !== WRAP_NEAR_CONTRACT_ID ||
    wrappedBalance.accountId !== signerId
  ) {
    throw new Error('wNEAR balance does not match the signer')
  }
  const reportedWrapped = parseUnsigned(wrappedBalance.amountRaw, MAXIMUM_U128, 'wNEAR balance')
  const wrapped =
    input.wrappedBalanceRaw === undefined
      ? reportedWrapped
      : parseUnsigned(input.wrappedBalanceRaw, MAXIMUM_U128, 'wNEAR balance')
  const plan = buildNearIntentsDepositActions({
    signerId,
    depositAddress,
    amountYocto: amount,
    wrappedBalanceYocto: wrapped,
    signerRegistered,
    recipientRegistered,
    ...(input.memo === undefined ? {} : { memo: input.memo }),
    ...(input.wrapShortfall === undefined ? {} : { wrapShortfall: input.wrapShortfall })
  })
  const nonce = parseUnsigned(accessKey.nonce, MAXIMUM_U64, 'NEAR access key nonce')
  if (nonce === MAXIMUM_U64) throw new Error('NEAR access key nonce is exhausted')
  const extraExecutionGas = nearMlDsaExtraExecutionGas(publicKey)
  const gasUnits = checkedU128(
    plan.actions.reduce(
      (total, action) => checkedU128(total + BigInt(action.gas), 'NEAR action gas'),
      0n
    ) + extraExecutionGas,
    'NEAR action gas'
  )
  const gasPrice = parseUnsigned(gasPriceRaw, MAXIMUM_U128, 'NEAR gas price')
  const minimumPurchasePrice = parseUnsigned(
    costs.minGasPurchasePriceRaw,
    MAXIMUM_U128,
    'NEAR minimum gas purchase price'
  )
  const estimatedFee = checkedU128(gasUnits * gasPrice, 'NEAR estimated fee')
  const maximumFee = nearPrepaidMaximumFeeYocto({
    gasUnits,
    gasPriceYocto: gasPrice,
    minimumGasPurchasePriceYocto: minimumPurchasePrice
  })
  const expectedFee = expectedDepositFeeYocto({
    gasPriceYocto: gasPrice,
    costs,
    selfReceiver: signerId === plan.receiverId,
    actions: plan.actions,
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
  const balance = parseUnsigned(sender.amountRaw, MAXIMUM_U128, 'NEAR sender balance')
  const spendable = nearSpendableNativeYocto({
    balanceYocto: balance,
    maximumFeeYocto: maximumFee,
    storageReserveYocto: storageReserve
  })
  const maximum = nearIntentsDepositMaximumYocto({
    spendableNativeYocto: spendable,
    wrappedBalanceYocto: wrapped,
    storageDepositFeeYocto: plan.storageFeeYocto
  })
  const totalRequired = checkedU128(
    maximumFee + storageReserve + plan.nativeAttachedYocto,
    'NEAR total debit'
  )
  // Attached wrap and storage deposits are principal. Gas Station only funds the storage deposits
  // of an account it creates, never the wrapped amount.
  if (active ? plan.nativeAttachedYocto > balance : plan.wrapAmountYocto > 0n) {
    throw new NearTransferError(
      'insufficient-funds',
      formatNearBalanceShortage(balance.toString(), totalRequired.toString())
    )
  }
  if (input.stationPaysGas !== true && (amount > maximum || totalRequired > balance)) {
    throw new NearTransferError(
      'insufficient-funds',
      formatNearBalanceShortage(balance.toString(), totalRequired.toString())
    )
  }
  const actions = Object.freeze(plan.actions.map(encodeAction))
  const transferMemo = plan.actions.at(-1)?.args.memo
  return Object.freeze({
    kind: 'intents-deposit' as const,
    chainId: chainId.id,
    accountIndex,
    assetId,
    signerId,
    publicKey,
    recipientId: depositAddress,
    tokenContractId: WRAP_NEAR_CONTRACT_ID,
    amountRaw: amount.toString(),
    ...(typeof transferMemo === 'string' ? { memo: transferMemo } : {}),
    wrapAmountYocto: plan.wrapAmountYocto.toString(),
    storageFeeYocto: plan.storageFeeYocto.toString(),
    estimatedFeeYocto: estimatedFee.toString(),
    expectedFeeYocto: expectedFee.toString(),
    maximumFeeYocto: maximumFee.toString(),
    storageReserveYocto: storageReserve.toString(),
    totalRequiredYocto: totalRequired.toString(),
    transaction: Object.freeze({
      chainId: chainId.id,
      accountIndex,
      signerId,
      receiverId: plan.receiverId,
      nonce: (nonce + 1n).toString(),
      blockHash: accessKey.blockHash,
      actions
    })
  })
}

export function parsePreparedNearIntentsDeposit(value: unknown): PreparedNearIntentsDeposit {
  const record = readRecord(value, 'Prepared NEAR Intents deposit')
  const required = [
    'kind',
    'chainId',
    'accountIndex',
    'assetId',
    'signerId',
    'publicKey',
    'recipientId',
    'tokenContractId',
    'amountRaw',
    'wrapAmountYocto',
    'storageFeeYocto',
    'estimatedFeeYocto',
    'expectedFeeYocto',
    'maximumFeeYocto',
    'storageReserveYocto',
    'totalRequiredYocto',
    'transaction'
  ]
  const hasMemo = Object.prototype.hasOwnProperty.call(record, 'memo')
  assertExactKeys(
    record,
    hasMemo ? [...required.slice(0, 9), 'memo', ...required.slice(9)] : required,
    'Prepared NEAR Intents deposit'
  )
  if (
    record.kind !== 'intents-deposit' ||
    typeof record.chainId !== 'string' ||
    typeof record.assetId !== 'string' ||
    (hasMemo && (typeof record.memo !== 'string' || record.memo.length === 0)) ||
    record.tokenContractId !== WRAP_NEAR_CONTRACT_ID
  ) {
    throw new Error('Invalid prepared NEAR Intents deposit')
  }
  const chain = parseChainId(record.chainId)
  if (chain.id !== MAINNET_CHAIN_ID) {
    throw new Error('Prepared NEAR Intents deposit requires NEAR mainnet')
  }
  const accountIndex = parseAccountIndex(record.accountIndex)
  const signerId = parseNearAccountId(record.signerId, 'NEAR signer account ID')
  const publicKey = readNearSigningPublicKey(record.publicKey)
  assertNearImplicitAccountSigner(signerId, publicKey, 'NEAR signer does not match its public key')
  const recipientId = parseNearAccountId(record.recipientId, 'NEAR Intents deposit address')
  const asset = parseAssetId(record.assetId)
  if (
    asset.chainId !== chain.id ||
    asset.namespace !== 'nep141' ||
    asset.reference !== WRAP_NEAR_CONTRACT_ID
  ) {
    throw new Error('Prepared NEAR Intents deposit asset must be wNEAR')
  }
  const amount = parseUnsigned(record.amountRaw, MAXIMUM_U128, 'NEAR Intents deposit amount')
  if (amount === 0n) throw new Error('NEAR Intents deposit amount must be greater than zero')
  const wrapAmount = parseUnsigned(record.wrapAmountYocto, MAXIMUM_U128, 'NEAR wrap amount')
  const storageFee = parseUnsigned(record.storageFeeYocto, MAXIMUM_U128, 'NEAR storage deposit fee')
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
    estimatedFee > maximumFee ||
    expectedFee > maximumFee ||
    totalRequired !==
      maximumFee + storageReserve + wrapAmount + storageFee + NEAR_FT_TRANSFER_DEPOSIT_YOCTO
  ) {
    throw new Error('Invalid prepared NEAR Intents deposit debit')
  }
  const transaction = readRecord(record.transaction, 'Prepared NEAR Intents deposit transaction')
  if (
    transaction.chainId !== chain.id ||
    transaction.accountIndex !== accountIndex ||
    transaction.signerId !== signerId ||
    transaction.receiverId !== WRAP_NEAR_CONTRACT_ID ||
    typeof transaction.nonce !== 'string' ||
    typeof transaction.blockHash !== 'string' ||
    !Array.isArray(transaction.actions) ||
    transaction.actions.length === 0
  ) {
    throw new Error('Prepared NEAR Intents deposit transaction does not match its binding')
  }
  if (parseUnsigned(transaction.nonce, MAXIMUM_U64, 'NEAR transaction nonce') === 0n) {
    throw new Error('NEAR transaction nonce must be greater than zero')
  }
  parseNearBase58(transaction.blockHash, 32, 'Prepared NEAR block hash')
  const actions = transaction.actions.map((item, index) => {
    const action = readRecord(item, `Prepared NEAR Intents deposit action ${index + 1}`)
    if (
      action.type !== 'functionCall' ||
      typeof action.methodName !== 'string' ||
      typeof action.args !== 'string' ||
      typeof action.gas !== 'string' ||
      typeof action.depositYocto !== 'string'
    ) {
      throw new Error('Invalid prepared NEAR Intents deposit action')
    }
    parseUnsigned(action.gas, MAXIMUM_U64, 'NEAR action gas')
    parseUnsigned(action.depositYocto, MAXIMUM_U128, 'NEAR action deposit')
    return Object.freeze({
      type: 'functionCall' as const,
      methodName: action.methodName,
      args: action.args,
      gas: action.gas,
      depositYocto: action.depositYocto
    })
  })
  let cursor = 0
  const isStorageAction = (action: (typeof actions)[number] | undefined, accountId: string) =>
    action?.methodName === 'storage_deposit' &&
    action.args === encodeNearFunctionArgs({ account_id: accountId, registration_only: true }) &&
    action.gas === NEAR_STORAGE_DEPOSIT_GAS.toString() &&
    action.depositYocto === NEAR_STORAGE_DEPOSIT_YOCTO.toString()
  if (isStorageAction(actions[cursor], signerId)) cursor += 1
  if (wrapAmount > 0n) {
    const wrapAction = actions[cursor]
    if (
      wrapAction?.methodName !== 'near_deposit' ||
      wrapAction.args !== encodeNearFunctionArgs({}) ||
      wrapAction.gas !== NEAR_WRAP_DEPOSIT_GAS.toString() ||
      wrapAction.depositYocto !== wrapAmount.toString()
    ) {
      throw new Error('Prepared NEAR Intents wrap action does not match its amount')
    }
    cursor += 1
  }
  if (recipientId !== signerId && isStorageAction(actions[cursor], recipientId)) cursor += 1
  const finalAction = actions.at(-1)
  if (
    finalAction?.methodName !== 'ft_transfer' ||
    finalAction.args !==
      encodeNearFunctionArgs(
        hasMemo
          ? {
              receiver_id: recipientId,
              amount: amount.toString(),
              memo: record.memo
            }
          : {
              receiver_id: recipientId,
              amount: amount.toString()
            }
      ) ||
    finalAction.gas !== NEAR_FT_TRANSFER_GAS.toString() ||
    finalAction.depositYocto !== NEAR_FT_TRANSFER_DEPOSIT_YOCTO.toString()
  ) {
    throw new Error('Prepared NEAR Intents transfer does not match its deposit')
  }
  if (cursor !== actions.length - 1) {
    throw new Error('Prepared NEAR Intents deposit action sequence is invalid')
  }
  const actualStorage = actions.reduce(
    (total, action) =>
      action.methodName === 'storage_deposit' ? total + BigInt(action.depositYocto) : total,
    0n
  )
  const actualWrap = actions.reduce(
    (total, action) =>
      action.methodName === 'near_deposit' ? total + BigInt(action.depositYocto) : total,
    0n
  )
  if (actualStorage !== storageFee || actualWrap !== wrapAmount) {
    throw new Error('Prepared NEAR Intents deposit fees do not match its actions')
  }
  return Object.freeze({
    kind: 'intents-deposit' as const,
    chainId: chain.id,
    accountIndex,
    assetId: asset.id,
    signerId,
    publicKey,
    recipientId,
    tokenContractId: WRAP_NEAR_CONTRACT_ID,
    amountRaw: amount.toString(),
    ...(hasMemo ? { memo: record.memo as string } : {}),
    wrapAmountYocto: wrapAmount.toString(),
    storageFeeYocto: storageFee.toString(),
    estimatedFeeYocto: estimatedFee.toString(),
    expectedFeeYocto: expectedFee.toString(),
    maximumFeeYocto: maximumFee.toString(),
    storageReserveYocto: storageReserve.toString(),
    totalRequiredYocto: totalRequired.toString(),
    transaction: Object.freeze({
      chainId: chain.id,
      accountIndex,
      signerId,
      receiverId: WRAP_NEAR_CONTRACT_ID,
      nonce: transaction.nonce,
      blockHash: transaction.blockHash,
      actions: Object.freeze(actions)
    })
  })
}

function fungibleContractId(assetId: string, chainId: string, originAssetId?: string): string {
  const asset = parseAssetId(assetId)
  if (asset.chainId !== chainId || asset.namespace !== 'nep141') {
    throw new Error('NEAR confidential fungible deposit asset must be a NEP-141 token')
  }
  const contractId = parseNearAccountId(
    asset.reference.replace(/%5F/gi, '_'),
    'NEAR fungible token contract ID'
  )
  const origin = originAssetId ?? `nep141:${contractId}`
  if (
    contractId === WRAP_NEAR_CONTRACT_ID ||
    !isNearPortfolioContractId(contractId) ||
    asset.id !== nearFungibleAssetId(chainId, contractId) ||
    nearConfidentialDepositContractId(origin) !== contractId
  ) {
    throw new Error('NEAR confidential fungible deposit requires a NEAR fungible token')
  }
  return contractId
}

function classifyConfidentialDepositAsset(
  assetId: string,
  originAssetId?: string
):
  | Readonly<{ kind: 'wrap'; wrapShortfall: boolean }>
  | Readonly<{ kind: 'fungible'; contractId: string }> {
  const asset = parseAssetId(assetId)
  if (asset.chainId !== MAINNET_CHAIN_ID) {
    throw new Error('NEAR Shield deposit asset is not supported')
  }
  if (
    asset.id === NEAR_MAINNET_NATIVE_ASSET_ID ||
    (asset.namespace === 'nep141' &&
      decodeNearContractId(asset.reference) === WRAP_NEAR_CONTRACT_ID)
  ) {
    return Object.freeze({
      kind: 'wrap' as const,
      wrapShortfall: asset.id === NEAR_MAINNET_NATIVE_ASSET_ID
    })
  }
  return Object.freeze({
    kind: 'fungible' as const,
    contractId: fungibleContractId(assetId, MAINNET_CHAIN_ID, originAssetId)
  })
}

interface NearConfidentialDepositFeeQuoteInput {
  readonly chainId: string
  readonly assetId: string
  readonly signerId: string
  readonly depositAddress: string
  readonly amountRaw: string
  readonly originAssetId?: string
  readonly publicKey?: string
  readonly rpc: Pick<
    NearReadRpc,
    | 'assertExpectedChain'
    | 'getGasPrice'
    | 'getNativeTransferCostConfig'
    | 'getFungibleTokenBalance'
    | 'isFungibleTokenAccountRegistered'
    | 'isTransferRecipientRegistered'
  >
  readonly signal?: AbortSignal
}

interface NearConfidentialDepositFeeQuote {
  readonly expectedFeeYocto: bigint
  readonly maximumFeeYocto: bigint
  readonly attachedDepositsYocto: bigint
  readonly storageFeeYocto: bigint
}

export interface NearConfidentialDepositDebit {
  readonly expectedFeeYocto: string
  readonly maximumFeeYocto: string
  readonly storageReserveYocto: string
  readonly attachedDepositsYocto: string
  readonly storageFeeYocto: string
}

async function quoteNearConfidentialDepositFee(
  input: NearConfidentialDepositFeeQuoteInput
): Promise<NearConfidentialDepositFeeQuote> {
  const chainId = parseChainId(input.chainId)
  if (chainId.id !== MAINNET_CHAIN_ID) {
    throw new Error('NEAR confidential deposit network fee requires NEAR mainnet')
  }
  const asset = classifyConfidentialDepositAsset(input.assetId, input.originAssetId)
  const signerId = parseNearAccountId(input.signerId, 'NEAR signer account ID')
  const depositAddress = parseNearAccountId(input.depositAddress, 'NEAR deposit address')
  const amount = parseUnsigned(input.amountRaw, MAXIMUM_U128, 'NEAR deposit amount')
  if (amount === 0n) throw new Error('NEAR deposit amount must be greater than zero')
  const extraExecutionGas =
    input.publicKey === undefined ? 0n : nearMlDsaExtraExecutionGas(input.publicKey)

  await input.rpc.assertExpectedChain(input.signal)
  const plan =
    asset.kind === 'wrap'
      ? await (async () => {
          const [wrappedBalance, signerRegistered, recipientRegistered] = await Promise.all([
            input.rpc.getFungibleTokenBalance(WRAP_NEAR_CONTRACT_ID, signerId, input.signal),
            input.rpc.isFungibleTokenAccountRegistered(
              WRAP_NEAR_CONTRACT_ID,
              signerId,
              input.signal
            ),
            input.rpc.isTransferRecipientRegistered(
              WRAP_NEAR_CONTRACT_ID,
              depositAddress,
              input.signal
            )
          ])
          if (
            wrappedBalance.contractId !== WRAP_NEAR_CONTRACT_ID ||
            wrappedBalance.accountId !== signerId
          ) {
            throw new Error('wNEAR balance does not match the signer')
          }
          const reportedWrapped = parseUnsigned(
            wrappedBalance.amountRaw,
            MAXIMUM_U128,
            'wNEAR balance'
          )
          return buildNearIntentsDepositActions({
            signerId,
            depositAddress,
            amountYocto: amount,
            wrappedBalanceYocto: asset.wrapShortfall ? 0n : reportedWrapped,
            signerRegistered,
            recipientRegistered,
            wrapShortfall: asset.wrapShortfall
          })
        })()
      : buildNearConfidentialFungibleDepositActions({
          contractId: asset.contractId,
          ...(input.originAssetId === undefined ? {} : { originAssetId: input.originAssetId }),
          depositAddress,
          amountRaw: amount,
          recipientRegistered: await input.rpc.isTransferRecipientRegistered(
            asset.contractId,
            depositAddress,
            input.signal
          )
        })
  const [gasPriceRaw, costs] = await Promise.all([
    input.rpc.getGasPrice(input.signal),
    input.rpc.getNativeTransferCostConfig(input.signal)
  ])
  const gasPriceYocto = parseUnsigned(gasPriceRaw, MAXIMUM_U128, 'NEAR gas price')
  const gasUnits = checkedU128(
    plan.actions.reduce(
      (total, action) => checkedU128(total + BigInt(action.gas), 'NEAR action gas'),
      0n
    ) + extraExecutionGas,
    'NEAR action gas'
  )
  const attachedDepositsYocto = nearConfidentialDepositFeeAttachedYocto(plan.storageFeeYocto)
  return {
    expectedFeeYocto: expectedDepositFeeYocto({
      gasPriceYocto,
      costs,
      selfReceiver: signerId === plan.receiverId,
      actions: plan.actions,
      extraExecutionGas
    }),
    maximumFeeYocto: nearPrepaidMaximumFeeYocto({
      gasUnits,
      gasPriceYocto,
      minimumGasPurchasePriceYocto: parseUnsigned(
        costs.minGasPurchasePriceRaw,
        MAXIMUM_U128,
        'NEAR minimum gas purchase price'
      )
    }),
    attachedDepositsYocto,
    storageFeeYocto: plan.storageFeeYocto
  }
}

/**
 * Expected network fee for a NEAR cluster deposit card.
 * Matches the prepared display fee without reading an access key or rejecting a low balance.
 */
export async function estimateNearConfidentialDepositNetworkFee(
  input: NearConfidentialDepositFeeQuoteInput
): Promise<string> {
  return (await quoteNearConfidentialDepositFee(input)).expectedFeeYocto.toString()
}

/**
 * Prepaid debit for a NEAR deposit card. Reads the Public or Incognito signer
 * account for the storage reserve, and does not prepare a signature.
 */
export async function estimateNearConfidentialDepositDebit(
  input: NearConfidentialDepositFeeQuoteInput & {
    readonly rpc: NearConfidentialDepositFeeQuoteInput['rpc'] & Pick<NearReadRpc, 'getAccount'>
  }
): Promise<NearConfidentialDepositDebit> {
  const signerId = parseNearAccountId(input.signerId, 'NEAR signer account ID')
  const [quote, sender, costs] = await Promise.all([
    quoteNearConfidentialDepositFee(input),
    input.rpc.getAccount(signerId, input.signal),
    input.rpc.getNativeTransferCostConfig(input.signal)
  ])
  const storageReserve = nearAccountStorageReserveYocto(
    BigInt(sender?.storageUsage ?? 0),
    parseUnsigned(costs.storageAmountPerByteRaw, MAXIMUM_U128, 'NEAR storage amount per byte')
  )
  return Object.freeze({
    expectedFeeYocto: quote.expectedFeeYocto.toString(),
    maximumFeeYocto: quote.maximumFeeYocto.toString(),
    storageReserveYocto: storageReserve.toString(),
    attachedDepositsYocto: quote.attachedDepositsYocto.toString(),
    storageFeeYocto: quote.storageFeeYocto.toString()
  })
}

export async function prepareNearConfidentialFungibleDeposit(
  input: PrepareNearConfidentialFungibleDepositInput
): Promise<PreparedNearConfidentialFungibleDeposit> {
  const chainId = parseChainId(input.chainId)
  if (chainId.id !== MAINNET_CHAIN_ID) {
    throw new Error('NEAR confidential fungible deposit requires NEAR mainnet')
  }
  const accountIndex = parseAccountIndex(input.accountIndex)
  const contractId = fungibleContractId(input.assetId, chainId.id, input.originAssetId)
  const assetId = nearFungibleAssetId(chainId.id, contractId)
  const signerId = parseNearAccountId(input.signerId, 'NEAR signer account ID')
  const depositAddress = parseNearAccountId(input.depositAddress, 'NEAR fungible deposit address')
  const publicKey = readNearSigningPublicKey(input.publicKey)
  assertNearImplicitAccountSigner(signerId, publicKey, 'NEAR signer does not match its public key')
  const amount = parseUnsigned(input.amountRaw, MAXIMUM_U128, 'NEAR fungible deposit amount')
  if (amount === 0n) throw new Error('NEAR fungible deposit amount must be greater than zero')

  await input.rpc.assertExpectedChain(input.signal)
  const [senderAccount, senderAccessKey, gasPriceRaw, costs, tokenBalance, recipientRegistered] =
    await Promise.all([
      input.rpc.getAccount(signerId, input.signal),
      input.rpc.getAccessKey(signerId, publicKey, input.signal),
      input.rpc.getGasPrice(input.signal),
      input.rpc.getNativeTransferCostConfig(input.signal),
      input.rpc.getFungibleTokenBalance(contractId, signerId, input.signal),
      input.rpc.isTransferRecipientRegistered(contractId, depositAddress, input.signal)
    ])
  const {
    active,
    account: sender,
    accessKey
  } = await resolveNearTransactionSender({
    signerId,
    publicKey,
    account: senderAccount,
    accessKey: senderAccessKey,
    allowInactiveSender: input.stationPaysGas === true && input.allowInactiveSender === true,
    fullAccessMessage: 'NEAR fungible deposits require a full-access key',
    rpc: input.rpc,
    signal: input.signal
  })
  if (tokenBalance.contractId !== contractId || tokenBalance.accountId !== signerId) {
    throw new Error('NEAR token balance does not match the signer')
  }
  const balanceRaw = parseUnsigned(tokenBalance.amountRaw, MAXIMUM_U128, 'NEAR token balance')
  if (balanceRaw < amount) {
    throw new NearTransferError('insufficient-funds', 'NEAR token balance is insufficient')
  }
  const plan = buildNearConfidentialFungibleDepositActions({
    contractId,
    ...(input.originAssetId === undefined ? {} : { originAssetId: input.originAssetId }),
    depositAddress,
    amountRaw: amount,
    recipientRegistered
  })
  const nonce = parseUnsigned(accessKey.nonce, MAXIMUM_U64, 'NEAR access key nonce')
  if (nonce === MAXIMUM_U64) throw new Error('NEAR access key nonce is exhausted')
  const extraExecutionGas = nearMlDsaExtraExecutionGas(publicKey)
  const gasUnits = checkedU128(
    plan.actions.reduce(
      (total, action) => checkedU128(total + BigInt(action.gas), 'NEAR action gas'),
      0n
    ) + extraExecutionGas,
    'NEAR action gas'
  )
  const gasPrice = parseUnsigned(gasPriceRaw, MAXIMUM_U128, 'NEAR gas price')
  const minimumPurchasePrice = parseUnsigned(
    costs.minGasPurchasePriceRaw,
    MAXIMUM_U128,
    'NEAR minimum gas purchase price'
  )
  const estimatedFee = checkedU128(gasUnits * gasPrice, 'NEAR estimated fee')
  const maximumFee = nearPrepaidMaximumFeeYocto({
    gasUnits,
    gasPriceYocto: gasPrice,
    minimumGasPurchasePriceYocto: minimumPurchasePrice
  })
  const expectedFee = expectedDepositFeeYocto({
    gasPriceYocto: gasPrice,
    costs,
    selfReceiver: signerId === plan.receiverId,
    actions: plan.actions,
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
  const totalRequired = checkedU128(
    maximumFee + storageReserve + plan.nativeAttachedYocto,
    'NEAR total debit'
  )
  const senderBalance = parseUnsigned(sender.amountRaw, MAXIMUM_U128, 'NEAR sender balance')
  // Storage deposits attached to the token transfer are principal, not Gas. Gas Station only funds
  // them for an account it creates.
  if (active && plan.nativeAttachedYocto > senderBalance) {
    throw new NearTransferError(
      'insufficient-funds',
      'NEAR balance cannot cover the fungible deposit fee and storage reserve'
    )
  }
  if (input.stationPaysGas !== true && totalRequired > senderBalance) {
    throw new NearTransferError(
      'insufficient-funds',
      'NEAR balance cannot cover the fungible deposit fee and storage reserve'
    )
  }
  return Object.freeze({
    kind: 'confidential-ft-deposit' as const,
    chainId: chainId.id,
    accountIndex,
    assetId,
    signerId,
    publicKey,
    recipientId: depositAddress,
    tokenContractId: contractId,
    amountRaw: amount.toString(),
    storageFeeYocto: plan.storageFeeYocto.toString(),
    estimatedFeeYocto: estimatedFee.toString(),
    expectedFeeYocto: expectedFee.toString(),
    maximumFeeYocto: maximumFee.toString(),
    storageReserveYocto: storageReserve.toString(),
    totalRequiredYocto: totalRequired.toString(),
    transaction: Object.freeze({
      chainId: chainId.id,
      accountIndex,
      signerId,
      receiverId: plan.receiverId,
      nonce: (nonce + 1n).toString(),
      blockHash: accessKey.blockHash,
      actions: Object.freeze(plan.actions.map(encodeAction))
    })
  })
}

export function parsePreparedNearConfidentialFungibleDeposit(
  value: unknown
): PreparedNearConfidentialFungibleDeposit {
  const record = readRecord(value, 'Prepared NEAR fungible deposit')
  const required = [
    'kind',
    'chainId',
    'accountIndex',
    'assetId',
    'signerId',
    'publicKey',
    'recipientId',
    'tokenContractId',
    'amountRaw',
    'storageFeeYocto',
    'estimatedFeeYocto',
    'expectedFeeYocto',
    'maximumFeeYocto',
    'storageReserveYocto',
    'totalRequiredYocto',
    'transaction'
  ]
  assertExactKeys(record, required, 'Prepared NEAR fungible deposit')
  if (
    record.kind !== 'confidential-ft-deposit' ||
    typeof record.chainId !== 'string' ||
    typeof record.assetId !== 'string' ||
    typeof record.tokenContractId !== 'string'
  ) {
    throw new Error('Invalid prepared NEAR fungible deposit')
  }
  const chain = parseChainId(record.chainId)
  if (chain.id !== MAINNET_CHAIN_ID) {
    throw new Error('Prepared NEAR fungible deposit requires NEAR mainnet')
  }
  const preparedAsset = parseAssetId(record.assetId)
  const originAssetId =
    preparedAsset.namespace === 'nep141'
      ? nearChainBridgeProtocolAssetId(decodeNearContractId(preparedAsset.reference))
      : null
  const contractId = fungibleContractId(record.assetId, chain.id, originAssetId ?? undefined)
  if (record.tokenContractId !== contractId) {
    throw new Error('Prepared NEAR fungible deposit asset does not match its contract')
  }
  const accountIndex = parseAccountIndex(record.accountIndex)
  const signerId = parseNearAccountId(record.signerId, 'NEAR signer account ID')
  const publicKey = readNearSigningPublicKey(record.publicKey)
  assertNearImplicitAccountSigner(signerId, publicKey, 'NEAR signer does not match its public key')
  const recipientId = parseNearAccountId(record.recipientId, 'NEAR fungible deposit address')
  const amount = parseUnsigned(record.amountRaw, MAXIMUM_U128, 'NEAR fungible deposit amount')
  if (amount === 0n) throw new Error('NEAR fungible deposit amount must be greater than zero')
  const storageFee = parseUnsigned(record.storageFeeYocto, MAXIMUM_U128, 'NEAR storage deposit fee')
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
    (storageFee !== 0n && storageFee !== NEAR_STORAGE_DEPOSIT_YOCTO) ||
    estimatedFee > maximumFee ||
    expectedFee > maximumFee ||
    totalRequired !== maximumFee + storageReserve + storageFee + NEAR_FT_TRANSFER_DEPOSIT_YOCTO
  ) {
    throw new Error('Invalid prepared NEAR fungible deposit debit')
  }
  const transaction = readRecord(record.transaction, 'Prepared NEAR fungible deposit transaction')
  if (
    transaction.chainId !== chain.id ||
    transaction.accountIndex !== accountIndex ||
    transaction.signerId !== signerId ||
    transaction.receiverId !== contractId ||
    typeof transaction.nonce !== 'string' ||
    typeof transaction.blockHash !== 'string' ||
    !Array.isArray(transaction.actions) ||
    transaction.actions.length === 0
  ) {
    throw new Error('Prepared NEAR fungible deposit transaction does not match its binding')
  }
  if (parseUnsigned(transaction.nonce, MAXIMUM_U64, 'NEAR transaction nonce') === 0n) {
    throw new Error('NEAR transaction nonce must be greater than zero')
  }
  parseNearBase58(transaction.blockHash, 32, 'Prepared NEAR block hash')
  const actions = transaction.actions.map((item, index) => {
    const action = readRecord(item, `Prepared NEAR fungible deposit action ${index + 1}`)
    if (
      action.type !== 'functionCall' ||
      typeof action.methodName !== 'string' ||
      typeof action.args !== 'string' ||
      typeof action.gas !== 'string' ||
      typeof action.depositYocto !== 'string' ||
      action.methodName === 'near_deposit'
    ) {
      throw new Error('Invalid prepared NEAR fungible deposit action')
    }
    parseUnsigned(action.gas, MAXIMUM_U64, 'NEAR action gas')
    parseUnsigned(action.depositYocto, MAXIMUM_U128, 'NEAR action deposit')
    return Object.freeze({
      type: 'functionCall' as const,
      methodName: action.methodName,
      args: action.args,
      gas: action.gas,
      depositYocto: action.depositYocto
    })
  })
  let cursor = 0
  const isRecipientStorage = (action: (typeof actions)[number] | undefined) =>
    action?.methodName === 'storage_deposit' &&
    action.args === encodeNearFunctionArgs({ account_id: recipientId, registration_only: true }) &&
    action.gas === NEAR_STORAGE_DEPOSIT_GAS.toString() &&
    action.depositYocto === NEAR_STORAGE_DEPOSIT_YOCTO.toString()
  if (storageFee === NEAR_STORAGE_DEPOSIT_YOCTO) {
    if (!isRecipientStorage(actions[cursor])) {
      throw new Error('Prepared NEAR fungible deposit storage action does not match its recipient')
    }
    cursor += 1
  }
  const finalAction = actions[cursor]
  if (
    finalAction?.methodName !== 'ft_transfer' ||
    finalAction.args !==
      encodeNearFunctionArgs({
        receiver_id: recipientId,
        amount: amount.toString()
      }) ||
    finalAction.gas !== NEAR_FT_TRANSFER_GAS.toString() ||
    finalAction.depositYocto !== NEAR_FT_TRANSFER_DEPOSIT_YOCTO.toString()
  ) {
    throw new Error('Prepared NEAR fungible transfer does not match its deposit')
  }
  if (cursor !== actions.length - 1) {
    throw new Error('Prepared NEAR fungible deposit action sequence is invalid')
  }
  const actualStorage = actions.reduce(
    (total, action) =>
      action.methodName === 'storage_deposit' ? total + BigInt(action.depositYocto) : total,
    0n
  )
  if (actualStorage !== storageFee) {
    throw new Error('Prepared NEAR fungible deposit fees do not match its actions')
  }
  return Object.freeze({
    kind: 'confidential-ft-deposit' as const,
    chainId: chain.id,
    accountIndex,
    assetId: nearFungibleAssetId(chain.id, contractId),
    signerId,
    publicKey,
    recipientId,
    tokenContractId: contractId,
    amountRaw: amount.toString(),
    storageFeeYocto: storageFee.toString(),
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
      nonce: transaction.nonce,
      blockHash: transaction.blockHash,
      actions: Object.freeze(actions)
    })
  })
}

export function parsePreparedNearConfidentialDeposit(
  value: unknown
): PreparedNearConfidentialDeposit {
  const record = readRecord(value, 'Prepared NEAR confidential deposit')
  if (record.kind === 'confidential-ft-deposit') {
    return parsePreparedNearConfidentialFungibleDeposit(record)
  }
  return parsePreparedNearIntentsDeposit(value)
}
