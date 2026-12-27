import {
  inflateGasStationFunding,
  inflateGasStationGas,
  padEvmGasEstimate
} from '@/infrastructure/chains/evm/evm-fee-tier'
import {
  evmStationEstimateOverrideBalance,
  isEvmStateOverrideUnsupported,
  type EvmRpcCall,
  type EvmSenderBalanceOverride
} from '@/infrastructure/chains/evm/evm-rpc-client'
import { readFourMemeNativeBalance, type FourMemeBscRpc } from '@/services/dapp/four-meme/bsc'
import { fundFourMemeReceivingAddress, isGasStationBalanceError } from './gas'
import type { FourMemeUnsignedTx } from '@/core/dapp/four-meme/digest'
import type { FourMemeDirection } from '@/core/dapp/four-meme/params'
import type { Network } from '@/types'

export type FourMemeGasStage = 'mca' | 'execute'

/** Public Shield error when the receiving address still cannot pay gas plus the bridge value. */
export const FOUR_MEME_ADD_BNB_HINT =
  'Add a little BNB to the receiving address and retry. The cross-chain Shield step needs a small BNB balance.'

/** Conservative gas limit when BSC refuses to estimate a value-bearing bridge call. */
const FOUR_MEME_VALUE_TX_FALLBACK_GAS = 500_000n
const FOUR_MEME_NATIVE_BALANCE_ATTEMPTS = 30
const FOUR_MEME_NATIVE_BALANCE_DELAY_MS = 2_000

function txValueRaw(value: string): string {
  return value.startsWith('0x') ? BigInt(value).toString() : BigInt(value || '0').toString()
}

function readErrorText(error: unknown): string {
  if (!(error instanceof Error)) return ''
  const rpcMessage =
    'rpcMessage' in error && typeof error.rpcMessage === 'string' ? error.rpcMessage : ''
  return `${error.message} ${rpcMessage}`
}

/** BSC estimateGas fails before Gas Station funding when the bridge call attaches native value. */
export function isFourMemeInsufficientNativeFunds(error: unknown): boolean {
  return /insufficient funds/i.test(readErrorText(error))
}

/** Native BNB attached to receiving-address transactions, including the Omni Bridge relayer fee. */
export function fourMemeTransactionValue(transactions: readonly FourMemeUnsignedTx[]): bigint {
  return transactions.reduce((sum, tx) => sum + BigInt(txValueRaw(tx.value)), 0n)
}

function receivingCall(from: string, tx: FourMemeUnsignedTx): EvmRpcCall {
  return {
    from,
    to: tx.to,
    data: tx.data,
    valueRaw: txValueRaw(tx.value)
  }
}

/** Native units still missing after the receiving address pays the estimated fee. */
export function fourMemeGasShortfall(nativeBalance: bigint, estimatedFee: bigint): bigint {
  return nativeBalance >= estimatedFee ? 0n : estimatedFee - nativeBalance
}

async function estimateCallGas(
  rpc: FourMemeBscRpc,
  call: EvmRpcCall,
  preceding: EvmRpcCall | undefined,
  stateOverride: EvmSenderBalanceOverride
): Promise<bigint> {
  const estimate = async (override?: EvmSenderBalanceOverride) => {
    if (preceding) {
      const sequential = await rpc.estimateGasAfterCall(preceding, call, undefined, override)
      if (sequential) {
        return inflateGasStationGas(padEvmGasEstimate(BigInt(sequential)))
      }
    }
    return inflateGasStationGas(
      padEvmGasEstimate(BigInt(await rpc.estimateGas(call, undefined, override)))
    )
  }
  try {
    try {
      return await estimate(stateOverride)
    } catch (error) {
      if (!isEvmStateOverrideUnsupported(error)) throw error
      return await estimate()
    }
  } catch (error) {
    if (BigInt(call.valueRaw) > 0n && isFourMemeInsufficientNativeFunds(error)) {
      return inflateGasStationGas(padEvmGasEstimate(FOUR_MEME_VALUE_TX_FALLBACK_GAS))
    }
    throw error
  }
}

/** Fee for the receiving-address transactions, using padded gas limits and the current gas price. */
export async function estimateFourMemeReceivingGasFee(
  rpc: FourMemeBscRpc,
  from: string,
  transactions: readonly FourMemeUnsignedTx[]
): Promise<bigint> {
  if (transactions.length === 0) return 0n
  const gasPrice = BigInt(await rpc.getGasPrice())
  const nativeBalance = await readFourMemeNativeBalance(rpc, from)
  let totalGas = 0n
  let preceding: EvmRpcCall | undefined
  for (const tx of transactions) {
    const call = receivingCall(from, tx)
    const stateOverride = {
      address: from,
      balanceRaw: evmStationEstimateOverrideBalance(nativeBalance, BigInt(call.valueRaw))
    }
    totalGas += await estimateCallGas(rpc, call, preceding, stateOverride)
    preceding = call
  }
  return totalGas * gasPrice
}

/** Gas plus attached native value. The receiving address must hold this before broadcast. */
export async function estimateFourMemeReceivingNativeCost(
  rpc: FourMemeBscRpc,
  from: string,
  transactions: readonly FourMemeUnsignedTx[]
): Promise<bigint> {
  const gasFee = await estimateFourMemeReceivingGasFee(rpc, from, transactions)
  return gasFee + fourMemeTransactionValue(transactions)
}

/** Inflate only the gas fee. The Omni Bridge relayer fee is attached native value. */
export function fourMemeFundedNativeCost(gasFee: bigint, transactionValue: bigint): bigint {
  return inflateGasStationFunding(gasFee) + transactionValue
}

async function waitForFourMemeNativeBalance(
  rpc: FourMemeBscRpc,
  address: string,
  minimum: bigint
): Promise<bigint> {
  let native = await readFourMemeNativeBalance(rpc, address)
  for (
    let attempt = 0;
    native < minimum && attempt < FOUR_MEME_NATIVE_BALANCE_ATTEMPTS;
    attempt += 1
  ) {
    await new Promise(resolve => setTimeout(resolve, FOUR_MEME_NATIVE_BALANCE_DELAY_MS))
    native = await readFourMemeNativeBalance(rpc, address)
  }
  return native
}

async function fundFourMemeNativeShortfall(input: {
  readonly rpc: FourMemeBscRpc
  readonly network: Network
  readonly keyDomainId: string
  readonly accountIndex: number
  readonly addressIndex: number
  readonly address: string
  readonly direction: FourMemeDirection
  readonly referenceId: string
  readonly requestId?: string
  readonly stage: FourMemeGasStage
  readonly fundedRequired: bigint
  readonly required: bigint
  readonly onStatus: (status: 'awaiting-gas' | 'funding-gas') => Promise<void>
}): Promise<bigint> {
  const native = await readFourMemeNativeBalance(input.rpc, input.address)
  const shortfall = fourMemeGasShortfall(native, input.fundedRequired)
  if (shortfall === 0n) return native
  await input.onStatus('funding-gas')
  try {
    await fundFourMemeReceivingAddress({
      network: input.network,
      keyDomainId: input.keyDomainId,
      address: input.address,
      amount: shortfall.toString(),
      direction: input.direction,
      referenceId: input.referenceId,
      requestId: input.requestId,
      stage: input.stage,
      onStatus: () => undefined
    })
  } catch (error) {
    if (isGasStationBalanceError(error)) {
      await input.onStatus('awaiting-gas')
      throw new Error('Gas Station balance is unavailable. Deposit to continue.')
    }
    throw error
  }
  return waitForFourMemeNativeBalance(input.rpc, input.address, input.required)
}

export async function ensureFourMemeGas(input: {
  readonly rpc: FourMemeBscRpc
  readonly network: Network
  readonly keyDomainId: string
  readonly accountIndex: number
  readonly addressIndex: number
  readonly address: string
  readonly direction: FourMemeDirection
  readonly referenceId: string
  readonly requestId?: string
  readonly stage: FourMemeGasStage
  readonly transactions: readonly FourMemeUnsignedTx[]
  readonly onStatus: (status: 'awaiting-gas' | 'funding-gas') => Promise<void>
}): Promise<void> {
  const gasFee = await estimateFourMemeReceivingGasFee(input.rpc, input.address, input.transactions)
  const value = fourMemeTransactionValue(input.transactions)
  const required = gasFee + value
  const fundedRequired = fourMemeFundedNativeCost(gasFee, value)
  let native = await fundFourMemeNativeShortfall({
    ...input,
    fundedRequired,
    required
  })
  // A settled request can still leave the bridge short if the first payout was too small.
  if (native < required) {
    native = await fundFourMemeNativeShortfall({
      ...input,
      fundedRequired,
      required
    })
  }
  if (native < required) {
    throw new Error(FOUR_MEME_ADD_BNB_HINT)
  }
}
