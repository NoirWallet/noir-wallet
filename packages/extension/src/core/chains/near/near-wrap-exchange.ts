import { parseNearAccountId } from './identifiers'
import {
  NEAR_FT_TRANSFER_DEPOSIT_YOCTO,
  NEAR_STORAGE_DEPOSIT_GAS,
  NEAR_STORAGE_DEPOSIT_YOCTO,
  NEAR_WRAP_DEPOSIT_GAS,
  WRAP_NEAR_CONTRACT_ID
} from './near-intents-deposit-actions'

const MAXIMUM_U128 = 340_282_366_920_938_463_463_374_607_431_768_211_455n

export interface NearWrapExchangeAction {
  readonly methodName: 'storage_deposit' | 'near_deposit' | 'near_withdraw'
  readonly args: Readonly<Record<string, unknown>>
  readonly gas: string
  readonly depositYocto: string
}

export interface NearWrapExchangePlan {
  readonly kind: 'direct-wrap' | 'direct-unwrap'
  readonly receiverId: typeof WRAP_NEAR_CONTRACT_ID
  readonly actions: readonly NearWrapExchangeAction[]
  readonly amountYocto: bigint
  readonly outputAmountYocto: bigint
}

function assertAmount(amountYocto: bigint): bigint {
  if (amountYocto <= 0n || amountYocto > MAXIMUM_U128) {
    throw new Error('NEAR wrap amount is invalid')
  }
  return amountYocto
}

function storageDeposit(signerId: string): NearWrapExchangeAction {
  return Object.freeze({
    methodName: 'storage_deposit' as const,
    args: Object.freeze({ account_id: signerId, registration_only: true }),
    gas: NEAR_STORAGE_DEPOSIT_GAS.toString(),
    depositYocto: NEAR_STORAGE_DEPOSIT_YOCTO.toString()
  })
}

function nearDeposit(amountYocto: bigint): NearWrapExchangeAction {
  return Object.freeze({
    methodName: 'near_deposit' as const,
    args: Object.freeze({}),
    gas: NEAR_WRAP_DEPOSIT_GAS.toString(),
    depositYocto: amountYocto.toString()
  })
}

/**
 * Wrap native NEAR into wNEAR at 1:1.
 * The attached near_deposit is the swap amount. Existing wNEAR is not an input.
 */
export function buildNearDirectWrapExchange(input: {
  readonly signerId: string
  readonly amountYocto: bigint
  readonly signerRegistered: boolean
}): NearWrapExchangePlan {
  const signerId = parseNearAccountId(input.signerId, 'NEAR wrap signer')
  const amountYocto = assertAmount(input.amountYocto)
  if (typeof input.signerRegistered !== 'boolean') {
    throw new Error('NEAR wrap registration is invalid')
  }
  const actions = input.signerRegistered
    ? [nearDeposit(amountYocto)]
    : [storageDeposit(signerId), nearDeposit(amountYocto)]
  return Object.freeze({
    kind: 'direct-wrap' as const,
    receiverId: WRAP_NEAR_CONTRACT_ID,
    actions: Object.freeze(actions),
    amountYocto,
    outputAmountYocto: amountYocto
  })
}

/** Unwrap wNEAR into native NEAR at 1:1. The caller checks the wNEAR balance first. */
export function buildNearDirectUnwrapExchange(input: {
  readonly amountYocto: bigint
}): NearWrapExchangePlan {
  const amountYocto = assertAmount(input.amountYocto)
  return Object.freeze({
    kind: 'direct-unwrap' as const,
    receiverId: WRAP_NEAR_CONTRACT_ID,
    actions: Object.freeze([
      Object.freeze({
        methodName: 'near_withdraw' as const,
        args: Object.freeze({ amount: amountYocto.toString() }),
        gas: NEAR_WRAP_DEPOSIT_GAS.toString(),
        depositYocto: NEAR_FT_TRANSFER_DEPOSIT_YOCTO.toString()
      })
    ]),
    amountYocto,
    outputAmountYocto: amountYocto
  })
}

/**
 * Refuse an unwrap the wNEAR balance cannot cover.
 * A refusal returns no plan, so the signer does not attach near_deposit.
 */
export function guardNearDirectUnwrap(input: {
  readonly amountYocto: bigint
  readonly wrappedBalanceYocto: bigint
}): NearWrapExchangePlan {
  const amountYocto = assertAmount(input.amountYocto)
  if (input.wrappedBalanceYocto < 0n || input.wrappedBalanceYocto > MAXIMUM_U128) {
    throw new Error('wNEAR balance is invalid')
  }
  if (input.wrappedBalanceYocto < amountYocto) {
    throw new Error('wNEAR balance is insufficient')
  }
  return buildNearDirectUnwrapExchange({ amountYocto })
}
