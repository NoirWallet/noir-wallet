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
import { ShieldProviderError } from '@/core/dapp/shield-provider'
import { readFourMemeNativeBalance, type FourMemeBscRpc } from './bsc'
import { fundFourMemeReceivingAddress, isGasStationBalanceError } from './gas'
import type { FourMemeUnsignedTx } from './digest'
import type { FourMemeDirection } from './store'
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

function readRpcMessage(error: unknown): string {
  if (!error || typeof error !== 'object' || !('rpcMessage' in error)) return ''
  return typeof error.rpcMessage === 'string' ? error.rpcMessage : ''
}

function readErrorText(error: unknown): string {
  if (!(error instanceof Error)) return ''
  return `${error.message} ${readRpcMessage(error)}`
}

/** BSC estimateGas fails before Gas Station funding when the bridge call attaches native value. */
export function isFourMemeInsufficientNativeFunds(error: unknown): boolean {
  return /insufficient funds|out[\s_-]*of[\s_-]*funds/i.test(readErrorText(error))
}

const GENERIC_EVM_RPC_MESSAGE = 'EVM RPC request failed'
const FOUR_MEME_PUBLIC_ERROR_LIMIT = 240

function isSecretPublicMessage(message: string): boolean {
  return /bearer\s+|eyJ[A-Za-z0-9_-]{12,}|secp256k1:|accessToken|refreshToken|private key|seed phrase|mnemonic/i.test(
    message
  )
}

/** Node text shown to the dApp. Keep addresses; drop secrets and the generic RPC wrapper. */
export function fourMemePublicRpcMessage(error: unknown): string | null {
  const rpcMessage = readRpcMessage(error).trim()
  const fallback = error instanceof Error ? error.message.trim() : ''
  const text = rpcMessage || (fallback === GENERIC_EVM_RPC_MESSAGE ? '' : fallback)
  if (text.length === 0 || isSecretPublicMessage(text)) return null
  return text.length > FOUR_MEME_PUBLIC_ERROR_LIMIT
    ? text.slice(0, FOUR_MEME_PUBLIC_ERROR_LIMIT)
    : text
}

/** Map a receiving-address failure onto the Shield error the dApp should see. */
export function fourMemeShieldFailure(error: unknown): unknown {
  if (error instanceof ShieldProviderError) return error
  if (
    isFourMemeInsufficientNativeFunds(error) ||
    (error instanceof Error && error.message === FOUR_MEME_ADD_BNB_HINT)
  ) {
    return new ShieldProviderError(4900, FOUR_MEME_ADD_BNB_HINT)
  }
  const publicMessage = fourMemePublicRpcMessage(error)
  if (publicMessage) return new ShieldProviderError(4900, publicMessage)
  return error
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
    // The follow-up bridge call reverts until the preceding approve lands, so
    // estimate that second transaction from the sequential simulation first.
    if (preceding) {
      const sequential = await rpc.estimateGasAfterCall(preceding, call, undefined, override)
      if (sequential) {
        let padded = BigInt(sequential)
        try {
          const isolated = padEvmGasEstimate(
            BigInt(await rpc.estimateGas(call, undefined, override))
          )
          if (isolated > padded) padded = isolated
        } catch (error) {
          if (isEvmStateOverrideUnsupported(error)) throw error
        }
        return inflateGasStationGas(padded)
      }
    }
    try {
      // estimateGasAfterCall already returns a 20% padded limit from simulation gasUsed.
      const estimated = padEvmGasEstimate(BigInt(await rpc.estimateGas(call, undefined, override)))
      return inflateGasStationGas(estimated)
    } catch (error) {
      if (isEvmStateOverrideUnsupported(error)) throw error
      // Sequential simulation was unavailable, and the isolated follow-up call
      // still reverts until approve lands. Keep a conservative signed limit.
      if (preceding && BigInt(call.valueRaw) > 0n) {
        return inflateGasStationGas(padEvmGasEstimate(FOUR_MEME_VALUE_TX_FALLBACK_GAS))
      }
      throw error
    }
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

async function estimateCallGasLimit(
  rpc: FourMemeBscRpc,
  from: string,
  tx: FourMemeUnsignedTx,
  preceding: FourMemeUnsignedTx | undefined
): Promise<bigint> {
  const call = receivingCall(from, tx)
  const nativeBalance = await readFourMemeNativeBalance(rpc, from)
  const stateOverride = {
    address: from,
    balanceRaw: evmStationEstimateOverrideBalance(nativeBalance, BigInt(call.valueRaw))
  }
  return estimateCallGas(
    rpc,
    call,
    preceding ? receivingCall(from, preceding) : undefined,
    stateOverride
  )
}

/** Padded gas limit used for both Gas Station funding and signing. */
export async function estimateFourMemeTransactionGasLimit(
  rpc: FourMemeBscRpc,
  from: string,
  tx: FourMemeUnsignedTx,
  preceding?: FourMemeUnsignedTx
): Promise<bigint> {
  return estimateCallGasLimit(rpc, from, tx, preceding)
}

/** Fee for the receiving-address transactions, using padded gas limits and the current gas price. */
export async function estimateFourMemeReceivingGasFee(
  rpc: FourMemeBscRpc,
  from: string,
  transactions: readonly FourMemeUnsignedTx[],
  precedingTx?: FourMemeUnsignedTx
): Promise<bigint> {
  if (transactions.length === 0) return 0n
  const gasPrice = BigInt(await rpc.getGasPrice())
  let totalGas = 0n
  let preceding = precedingTx
  for (const tx of transactions) {
    totalGas += await estimateCallGasLimit(rpc, from, tx, preceding)
    preceding = tx
  }
  return totalGas * gasPrice
}

/** Native cost of the gas limit that will actually be signed, plus attached value. */
export function fourMemeSignedNativeCost(
  gasLimit: bigint,
  gasPrice: bigint,
  transactionValue: bigint
): bigint {
  return gasLimit * gasPrice + transactionValue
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
      accountIndex: input.accountIndex,
      addressIndex: input.addressIndex,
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
  readonly preceding?: FourMemeUnsignedTx
  readonly onStatus: (status: 'awaiting-gas' | 'funding-gas') => Promise<void>
}): Promise<void> {
  const gasFee = await estimateFourMemeReceivingGasFee(
    input.rpc,
    input.address,
    input.transactions,
    input.preceding
  )
  const value = fourMemeTransactionValue(input.transactions)
  await ensureFourMemeNativeCost({
    ...input,
    gasFee,
    value
  })
}

async function ensureFourMemeNativeCost(input: {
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
  readonly gasFee: bigint
  readonly value: bigint
  readonly onStatus: (status: 'awaiting-gas' | 'funding-gas') => Promise<void>
}): Promise<void> {
  const required = input.gasFee + input.value
  const fundedRequired = fourMemeFundedNativeCost(input.gasFee, input.value)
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

/**
 * Recheck the exact signed limit and bridge value. Top up when the receiving
 * address cannot cover gasLimit * gasPrice + value.
 */
export async function ensureFourMemeSignedGas(input: {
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
  readonly transaction: FourMemeUnsignedTx
  readonly preceding?: FourMemeUnsignedTx
  readonly gasLimit: bigint
  readonly gasPrice: bigint
  readonly onStatus: (status: 'awaiting-gas' | 'funding-gas') => Promise<void>
}): Promise<void> {
  const value = fourMemeTransactionValue([input.transaction])
  await ensureFourMemeNativeCost({
    ...input,
    gasFee: input.gasLimit * input.gasPrice,
    value
  })
}
