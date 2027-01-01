import {
  NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS,
  nearExpectedNetworkFeeYocto,
  parseNearAnyPublicKey,
  type NearExpectedFeeAction,
  type NearExpectedFeeCosts,
  type NearProtocolGasCost
} from '@/core/chains/near'
import type { NearGasCostComponents, NearNativeTransferCostConfig } from './near-rpc-types'

function parseGas(value: string, label: string): bigint {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) throw new Error(`${label} is invalid`)
  return BigInt(value)
}

function parseCost(cost: NearGasCostComponents, label: string): NearProtocolGasCost {
  return {
    executionGas: parseGas(cost.executionGas, `${label} execution gas`),
    sendSirGas: parseGas(cost.sendSirGas, `${label} self send gas`),
    sendNotSirGas: parseGas(cost.sendNotSirGas, `${label} send gas`)
  }
}

export function nearProtocolFeeCosts(costs: NearNativeTransferCostConfig): NearExpectedFeeCosts & {
  readonly minimumGasPurchasePriceYocto: bigint
  readonly accountCreationChargeYocto: bigint
} {
  return {
    minimumGasPurchasePriceYocto: parseGas(
      costs.minGasPurchasePriceRaw,
      'NEAR minimum gas purchase price'
    ),
    accountCreationChargeYocto: parseGas(
      costs.accountCreationChargeRaw,
      'NEAR account creation charge'
    ),
    actionReceiptCreation: parseCost(costs.actionReceiptCreation, 'NEAR receipt'),
    transfer: parseCost(costs.transfer, 'NEAR transfer'),
    createAccount: parseCost(costs.createAccount, 'NEAR create account'),
    addFullAccessKey: parseCost(costs.addFullAccessKey, 'NEAR full access key'),
    functionCall: parseCost(costs.functionCall, 'NEAR function call'),
    functionCallPerByte: parseCost(costs.functionCallPerByte, 'NEAR function call byte')
  }
}

export function nearFunctionCallArgBytes(
  methodName: string,
  args: Readonly<Record<string, unknown>> | readonly number[]
): number {
  const argBytes = Array.isArray(args)
    ? args.length
    : new TextEncoder().encode(JSON.stringify(args)).length
  return new TextEncoder().encode(methodName).length + argBytes
}

export function nearMlDsaExtraExecutionGas(publicKey: string): bigint {
  return parseNearAnyPublicKey(publicKey).scheme === 'ml-dsa-65'
    ? NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS
    : 0n
}

export function nearExpectedNetworkFeeFromConfig(input: {
  readonly gasPriceYocto: bigint
  readonly costs: NearNativeTransferCostConfig
  readonly selfReceiver: boolean
  readonly implicitReceiver?: boolean
  readonly createsImplicitAccount?: boolean
  readonly actions: readonly NearExpectedFeeAction[]
  readonly extraExecutionGas?: bigint
}): bigint {
  const parsed = nearProtocolFeeCosts(input.costs)
  return nearExpectedNetworkFeeYocto({
    gasPriceYocto: input.gasPriceYocto,
    minimumGasPurchasePriceYocto: parsed.minimumGasPurchasePriceYocto,
    accountCreationChargeYocto: parsed.accountCreationChargeYocto,
    selfReceiver: input.selfReceiver,
    implicitReceiver: input.implicitReceiver ?? false,
    createsImplicitAccount: input.createsImplicitAccount ?? false,
    costs: parsed,
    actions: input.actions,
    extraExecutionGas: input.extraExecutionGas ?? 0n
  })
}

type NearSignedBatchAction =
  | Readonly<{ type: 'transfer'; deposit: string }>
  | Readonly<{
      type: 'functionCall'
      methodName: string
      args: Readonly<Record<string, unknown>> | readonly number[]
      gas: string
      deposit: string
    }>

function signedBatchActionGas(cost: NearProtocolGasCost, senderIsReceiver: boolean): bigint {
  return (senderIsReceiver ? cost.sendSirGas : cost.sendNotSirGas) + cost.executionGas
}

/** Split of what a signed NEAR batch needs, so funding can price gas separately from principal. */
export interface NearBatchNativeCost {
  /** Every action's deposit, including native transfer amounts. */
  readonly depositsRaw: string
  /** Storage the sender must keep staked. */
  readonly storageReserveRaw: string
  /** Protocol plus attached gas, priced for prepayment. */
  readonly maximumFeeRaw: string
  /** Total gas units the batch may burn, protocol and attached combined. */
  readonly gasUnits: string
}

export function nearSignedBatchNativeCost(input: {
  readonly signerId: string
  readonly transactions: readonly Readonly<{
    receiverId: string
    actions: readonly NearSignedBatchAction[]
  }>[]
  readonly gasPriceYocto: bigint
  readonly costs: NearNativeTransferCostConfig
  readonly extraExecutionGas: bigint
  readonly storageReserveYocto: bigint
}): NearBatchNativeCost {
  if (input.gasPriceYocto < 0n || input.extraExecutionGas < 0n || input.storageReserveYocto < 0n) {
    throw new Error('NEAR signed batch gas price is invalid')
  }
  const costs = nearProtocolFeeCosts(input.costs)
  const gasPriceYocto =
    input.gasPriceYocto > costs.minimumGasPurchasePriceYocto
      ? input.gasPriceYocto
      : costs.minimumGasPurchasePriceYocto
  let deposits = 0n
  let maximumFee = 0n
  let gasUnits = 0n
  for (const transaction of input.transactions) {
    gasUnits += input.extraExecutionGas
    maximumFee += input.extraExecutionGas * gasPriceYocto
    const senderIsReceiver = input.signerId === transaction.receiverId
    const receiptGas = signedBatchActionGas(costs.actionReceiptCreation, senderIsReceiver)
    gasUnits += receiptGas
    maximumFee += receiptGas * gasPriceYocto
    for (const action of transaction.actions) {
      deposits += parseGas(action.deposit, 'NEAR attached deposit')
      if (action.type === 'transfer') {
        const transferGas = signedBatchActionGas(costs.transfer, senderIsReceiver)
        gasUnits += transferGas
        maximumFee += transferGas * gasPriceYocto
        continue
      }
      const bytes = BigInt(nearFunctionCallArgBytes(action.methodName, action.args))
      const callGas = signedBatchActionGas(costs.functionCall, senderIsReceiver)
      const byteGas = signedBatchActionGas(costs.functionCallPerByte, senderIsReceiver) * bytes
      const attachedGas = parseGas(action.gas, 'NEAR attached gas')
      gasUnits += callGas + byteGas + attachedGas
      maximumFee += (callGas + byteGas + attachedGas) * gasPriceYocto
    }
  }
  return Object.freeze({
    depositsRaw: deposits.toString(),
    storageReserveRaw: input.storageReserveYocto.toString(),
    maximumFeeRaw: maximumFee.toString(),
    gasUnits: gasUnits.toString()
  })
}

export function nearSignedBatchNativeRequiredYocto(input: {
  readonly signerId: string
  readonly transactions: readonly Readonly<{
    receiverId: string
    actions: readonly NearSignedBatchAction[]
  }>[]
  readonly gasPriceYocto: bigint
  readonly costs: NearNativeTransferCostConfig
  readonly extraExecutionGas: bigint
  readonly storageReserveYocto: bigint
}): bigint {
  const cost = nearSignedBatchNativeCost(input)
  return BigInt(cost.depositsRaw) + BigInt(cost.storageReserveRaw) + BigInt(cost.maximumFeeRaw)
}
