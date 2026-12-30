import { NearAccessKeyActionError } from '@/core/chains/near/access-keys'
import { nearSelfActionNetworkFeeYocto, type NearProtocolGasCost } from '@/core/chains/near'
import { nearMlDsaExtraExecutionGas } from '@/infrastructure/chains/near/near-network-fee'

import type {
  NearAccessKeyFeeConfig,
  NearAccountSnapshot,
  NearGasCostComponents
} from '../near-rpc-types'
import { NearRpcError } from '../near-rpc-types'

/** Storage the protocol locks for one full-access key. Delete returns it. 0.00082 NEAR. */
export const NEAR_FULL_ACCESS_KEY_STORAGE_DEPOSIT_YOCTO = 820_000_000_000_000_000_000n

const MAXIMUM_U128 = 340_282_366_920_938_463_463_374_607_431_768_211_455n

export type NearAccessKeyFeeOperation = 'add' | 'delete'

export interface NearAccessKeyFeeQuote {
  readonly networkFeeYocto: bigint
  readonly storageDepositYocto: bigint
  /** Liquid balance required: prepaid gas plus the add storage deposit. */
  readonly requiredYocto: bigint
}

export type NearAccessKeyFeeEstimate =
  | (NearAccessKeyFeeQuote & {
      readonly status: 'quoted'
      readonly balanceCoversRequired: boolean
    })
  | {
      readonly status: 'unavailable'
      readonly code: 'account-not-found' | 'invalid-public-key' | 'rpc-failed'
    }

export interface NearAccessKeyFeeRpc {
  getAccount(accountId: string, signal?: AbortSignal): Promise<NearAccountSnapshot | null>
  getGasPrice(signal?: AbortSignal): Promise<string>
  getAccessKeyFeeConfig(signal?: AbortSignal): Promise<NearAccessKeyFeeConfig>
}

export function quoteNearAccessKeyFee(input: {
  readonly operation: NearAccessKeyFeeOperation
  readonly signingPublicKey: string
  readonly gasPriceRaw: string
  readonly config: NearAccessKeyFeeConfig
}): NearAccessKeyFeeQuote {
  const actionCost =
    input.operation === 'add' ? input.config.addFullAccessKey : input.config.deleteKey
  const priced = nearSelfActionNetworkFeeYocto({
    gasPriceYocto: parseYocto(input.gasPriceRaw, 'NEAR gas price'),
    minimumGasPurchasePriceYocto: parseYocto(
      input.config.minGasPurchasePriceRaw,
      'NEAR minimum gas purchase price'
    ),
    receipt: parseCost(input.config.actionReceiptCreation, 'NEAR receipt'),
    action: parseCost(actionCost, input.operation === 'add' ? 'NEAR add key' : 'NEAR delete key'),
    extraExecutionGas: signingExtraGas(input.signingPublicKey)
  })
  const storageDepositYocto =
    input.operation === 'add' ? NEAR_FULL_ACCESS_KEY_STORAGE_DEPOSIT_YOCTO : 0n
  const requiredYocto = priced.requiredGasYocto + storageDepositYocto
  if (requiredYocto > MAXIMUM_U128) throw new Error('NEAR access key fee exceeds u128')
  return Object.freeze({
    networkFeeYocto: priced.networkFeeYocto,
    storageDepositYocto,
    requiredYocto
  })
}

export async function estimateNearAccessKeyFee(input: {
  readonly rpc: NearAccessKeyFeeRpc
  readonly nearAccountId: string
  readonly operation: NearAccessKeyFeeOperation
  readonly signingPublicKey: string
  readonly signal?: AbortSignal
}): Promise<NearAccessKeyFeeEstimate> {
  try {
    const [account, gasPriceRaw, config] = await Promise.all([
      input.rpc.getAccount(input.nearAccountId, input.signal),
      input.rpc.getGasPrice(input.signal),
      input.rpc.getAccessKeyFeeConfig(input.signal)
    ])
    if (!account) return Object.freeze({ status: 'unavailable', code: 'account-not-found' })
    const quote = quoteNearAccessKeyFee({
      operation: input.operation,
      signingPublicKey: input.signingPublicKey,
      gasPriceRaw,
      config
    })
    return Object.freeze({
      status: 'quoted',
      ...quote,
      balanceCoversRequired: parseYocto(account.amountRaw, 'NEAR balance') >= quote.requiredYocto
    })
  } catch (error) {
    if (error instanceof NearAccessKeyActionError) {
      return Object.freeze({ status: 'unavailable', code: 'invalid-public-key' })
    }
    if (error instanceof NearRpcError && error.code === 'account-not-found') {
      return Object.freeze({ status: 'unavailable', code: 'account-not-found' })
    }
    return Object.freeze({ status: 'unavailable', code: 'rpc-failed' })
  }
}

function signingExtraGas(publicKey: string): bigint {
  try {
    return nearMlDsaExtraExecutionGas(publicKey)
  } catch (error) {
    if (error instanceof NearAccessKeyActionError) throw error
    throw new NearAccessKeyActionError('invalid-public-key')
  }
}

function parseCost(cost: NearGasCostComponents, label: string): NearProtocolGasCost {
  return {
    executionGas: parseYocto(cost.executionGas, `${label} execution gas`),
    sendSirGas: parseYocto(cost.sendSirGas, `${label} self send gas`),
    sendNotSirGas: parseYocto(cost.sendNotSirGas, `${label} send gas`)
  }
}

function parseYocto(value: string, label: string): bigint {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`${label} is invalid`)
  }
  return BigInt(value)
}
