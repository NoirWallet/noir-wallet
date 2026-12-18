// What a BSC task leg signs. Each leg sends plain legacy transactions, so the fee of a
// full-balance sweep is known exactly and the leg ends at zero, and its key signs only what the
// signer reads back as the transaction the wallet built.

import {
  EvmTradeRefusedError,
  GAS_HEADROOM_PERCENT,
  type EvmCallPlan,
  type EvmTradePlan
} from './trade.ts'

/** Gas a plain native transfer to an address without code always uses. */
export const EVM_NATIVE_TRANSFER_GAS = 21_000n

export interface TaskFundingEvmTransaction {
  readonly nonce: number
  readonly gasPrice: string
  readonly gasLimit: string
  readonly to: string
  readonly value: string
  readonly input: string
}

/** What the wallet's signer shows for a prepared transaction, before the leg key signs it. */
export interface TaskFundingEvmSummary {
  readonly from: string
  readonly to: string | null
  readonly nonce: string
  readonly valueWei: string
  readonly gasLimit: string
  readonly gasPriceWei: string | null
  readonly calldataByteLength: number
  // Lowercase 0x hex of the calldata the key will sign.
  readonly calldata: string
}

/**
 * The leg key signs a sweep only when the wallet's own reading of the transaction is exactly the
 * planned transfer: from the leg, to the Shield deposit address, the whole planned value, no
 * calldata, and the fee the sweep amount was computed with.
 */
export function assertEvmSweepSummary(
  summary: TaskFundingEvmSummary,
  expected: Readonly<{ from: string; transaction: TaskFundingEvmTransaction }>
): void {
  if (
    summary.gasLimit !== EVM_NATIVE_TRANSFER_GAS.toString() ||
    summary.calldataByteLength !== 0 ||
    expected.transaction.input !== '0x' ||
    !matchesEvmTransaction(summary, expected)
  ) {
    throw new Error('Task leg transaction does not match the planned sweep')
  }
}

/** Every other leg transaction: the wallet built the calldata, and the key signs exactly that. */
export function assertEvmLegSummary(
  summary: TaskFundingEvmSummary,
  expected: Readonly<{ from: string; transaction: TaskFundingEvmTransaction }>
): void {
  if (!matchesEvmTransaction(summary, expected)) {
    throw new Error('Task leg transaction does not match the planned transaction')
  }
}

function matchesEvmTransaction(
  summary: TaskFundingEvmSummary,
  expected: Readonly<{ from: string; transaction: TaskFundingEvmTransaction }>
): boolean {
  const { transaction } = expected
  const input = transaction.input.toLowerCase()
  return (
    summary.from.toLowerCase() === expected.from.toLowerCase() &&
    summary.to?.toLowerCase() === transaction.to.toLowerCase() &&
    summary.nonce === String(transaction.nonce) &&
    summary.valueWei === transaction.value &&
    summary.gasLimit === transaction.gasLimit &&
    summary.gasPriceWei === transaction.gasPrice &&
    summary.calldata.toLowerCase() === input &&
    summary.calldataByteLength === (input.length - 2) / 2
  )
}

/**
 * The gas a leg must still be able to pay after a buy: approving and selling the tokens, as that
 * ran in simulation and with the headroom of every leg transaction, then the sweep to Shield. Half
 * as much again covers the gas price rising before the return.
 */
export function evmReturnGas(plan: EvmTradePlan): bigint {
  return evmReturnGasForSales(BigInt(plan.saleGas ?? '0'))
}

/**
 * evmReturnGas for a leg that holds several tokens: `saleGas` is what approving and selling all of
 * them used in simulation, and the leg sweeps once after the last sale.
 */
export function evmReturnGasForSales(saleGas: bigint): bigint {
  const sale = (saleGas * GAS_HEADROOM_PERCENT) / 100n
  return ((sale + EVM_NATIVE_TRANSFER_GAS) * 3n) / 2n
}

// Wei as BNB, rounded up to six decimals.
function formatBnbCeil(wei: bigint): string {
  const unit = 10n ** 12n
  const micro = (wei + unit - 1n) / unit
  return `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, '0')}`.replace(
    /\.?0+$/,
    ''
  )
}

/**
 * The transaction a leg signs for a call the wallet built. The call's gas limit sets the most it
 * can cost, and the leg must hold that on top of the value, and on top of that the gas it must
 * keep for later transactions.
 */
export function buildEvmLegTransaction(
  plan: EvmCallPlan,
  input: Readonly<{
    nonce: number
    balance: bigint
    gasPrice: bigint
    gasLimit: bigint
    // Gas the leg must still be able to pay afterwards: evmReturnGas after a buy, else none.
    keepGas: bigint
  }>
): Readonly<{ transaction: TaskFundingEvmTransaction; maximumFee: bigint }> {
  const { nonce, balance, gasPrice, gasLimit, keepGas } = input
  const maximumFee = gasLimit * gasPrice
  if (balance < BigInt(plan.value) + maximumFee) {
    throw new EvmTradeRefusedError(
      'This task address does not hold enough BNB for the trade and its fee'
    )
  }
  const keep = keepGas * gasPrice
  if (balance < BigInt(plan.value) + maximumFee + keep) {
    throw new EvmTradeRefusedError(
      `Buy less: this task address must keep about ${formatBnbCeil(keep)} BNB to sell these tokens and return to Shield`
    )
  }
  const transaction = Object.freeze({
    nonce,
    gasPrice: gasPrice.toString(),
    gasLimit: gasLimit.toString(),
    to: plan.to,
    value: plan.value,
    input: plan.data.toLowerCase()
  })
  return { transaction, maximumFee }
}
