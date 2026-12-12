import { EVM_GAS_PAYMENT_PROTOCOL } from '@/config/evm-gas-payment'
import { GasWorkerError, mapWorkerError } from './errors'
import { EvmGasWorkerClient, type EvmGasWorkerCallOptions } from './gas-worker-client'
import type { UserOperationGasComponents } from './cost'

export class StaleSponsoredResult extends Error {
  constructor() {
    super('The transfer changed.')
    this.name = 'StaleSponsoredResult'
  }
}

export interface SponsoredFeeTierQuote {
  readonly maxFeePerGas: bigint
  readonly maxPriorityFeePerGas: bigint
}

export interface SponsoredGasPriceQuote {
  readonly selected: SponsoredFeeTierQuote
  readonly tiers: Readonly<Record<'low' | 'standard' | 'fast', SponsoredFeeTierQuote>>
}

export interface SponsoredTokenRate {
  readonly exchangeRate: bigint
  readonly postOpGas: bigint
}

export interface SponsoredPaymasterStub {
  readonly paymaster: `0x${string}`
  readonly paymasterData: `0x${string}`
  readonly paymasterVerificationGasLimit: bigint
  readonly paymasterPostOpGasLimit: bigint
}

export interface SponsoredUserOperationStatus {
  readonly state: 'missing' | 'queued' | 'submitted' | 'included' | 'rejected'
}

export interface SponsoredUserOperationReceipt {
  readonly success: boolean
  readonly transactionHash?: string
}

export interface SponsoredWorkerCall {
  readonly chainId: string
  readonly numericChainId: number
  readonly signal?: AbortSignal
  readonly deadlineAt: number
  readonly bypassCircuit?: boolean
  readonly latestKey?: string
  readonly recordCircuit?: boolean
}

export interface SponsoredGasWorker {
  getGasPrice(
    tier: 'low' | 'standard' | 'fast',
    call: SponsoredWorkerCall
  ): Promise<SponsoredGasPriceQuote>
  getTokenRate(token: `0x${string}`, call: SponsoredWorkerCall): Promise<SponsoredTokenRate>
  getStubPaymaster(
    userOperation: Readonly<Record<string, unknown>>,
    token: `0x${string}`,
    call: SponsoredWorkerCall
  ): Promise<SponsoredPaymasterStub>
  estimateGas(
    userOperation: Readonly<Record<string, unknown>>,
    call: SponsoredWorkerCall
  ): Promise<UserOperationGasComponents>
  getPaymasterData(
    userOperation: Readonly<Record<string, unknown>>,
    token: `0x${string}`,
    call: SponsoredWorkerCall
  ): Promise<{ readonly paymaster: `0x${string}`; readonly paymasterData: `0x${string}` }>
  sendUserOperation(
    userOperation: Readonly<Record<string, unknown>>,
    call: SponsoredWorkerCall
  ): Promise<string>
  getUserOperationStatus(
    userOperationHash: string,
    call: SponsoredWorkerCall
  ): Promise<SponsoredUserOperationStatus>
  getUserOperationReceipt(
    userOperationHash: string,
    call: SponsoredWorkerCall
  ): Promise<SponsoredUserOperationReceipt | null>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseQuantity(value: unknown): bigint {
  if (typeof value === 'bigint' && value >= 0n) return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value)
  if (typeof value !== 'string')
    throw new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
  if (/^0x[0-9a-fA-F]+$/.test(value)) return BigInt(value)
  if (/^(0|[1-9][0-9]*)$/.test(value)) return BigInt(value)
  throw new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
}

function parseAddress(value: unknown): `0x${string}` {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
  }
  return value as `0x${string}`
}

function parseHex(value: unknown): `0x${string}` {
  if (typeof value !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(value)) {
    throw new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
  }
  return value as `0x${string}`
}

function chainHex(chainId: number): string {
  return `0x${chainId.toString(16)}`
}

async function call(
  client: EvmGasWorkerClient,
  method: string,
  params: readonly unknown[],
  options: SponsoredWorkerCall
): Promise<unknown> {
  let response: Awaited<ReturnType<EvmGasWorkerClient['request']>>
  try {
    response = await client.request(method, params, options as EvmGasWorkerCallOptions)
  } catch (error) {
    if (error instanceof GasWorkerError) throw mapWorkerError(error)
    throw error
  }
  if (response.stale) throw new StaleSponsoredResult()
  return response.result
}

function readTier(value: unknown): SponsoredFeeTierQuote {
  if (!isRecord(value)) {
    throw new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
  }
  const maxFeePerGas = parseQuantity(value.maxFeePerGas)
  const maxPriorityFeePerGas = parseQuantity(value.maxPriorityFeePerGas ?? value.maxPriorityFee)
  if (maxPriorityFeePerGas > maxFeePerGas) {
    throw new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
  }
  return Object.freeze({ maxFeePerGas, maxPriorityFeePerGas })
}

function readGas(value: unknown): UserOperationGasComponents {
  if (!isRecord(value)) {
    throw new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
  }
  return Object.freeze({
    preVerificationGas: parseQuantity(value.preVerificationGas),
    verificationGasLimit: parseQuantity(
      value.verificationGasLimit ?? value.verificationGas ?? value.accountVerificationGasLimit
    ),
    callGasLimit: parseQuantity(value.callGasLimit),
    paymasterVerificationGasLimit: parseQuantity(
      value.paymasterVerificationGasLimit ?? value.paymasterVerificationGas ?? 0
    ),
    paymasterPostOpGasLimit: parseQuantity(
      value.paymasterPostOpGasLimit ?? value.paymasterPostOpGas ?? 0
    )
  })
}

function quoteList(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value
  if (!isRecord(value)) return []
  if (Array.isArray(value.quotes)) return value.quotes
  if (Array.isArray(value.tokens)) return value.tokens
  return []
}

function normalizeStatus(value: unknown): SponsoredUserOperationStatus['state'] {
  const text =
    typeof value === 'string'
      ? value
      : isRecord(value) && typeof value.status === 'string'
        ? value.status
        : ''
  const normalized = text.toLowerCase().replace(/[\s-]+/g, '_')
  if (
    normalized === '' ||
    normalized === 'not_found' ||
    normalized === 'not_submitted' ||
    normalized === 'null'
  ) {
    return 'missing'
  }
  if (normalized === 'queued' || normalized === 'pending') return 'queued'
  if (normalized === 'submitted' || normalized === 'preconfirmed') return 'submitted'
  if (normalized === 'included' || normalized === 'mined' || normalized === 'confirmed')
    return 'included'
  if (normalized === 'rejected' || normalized === 'failed' || normalized === 'reverted')
    return 'rejected'
  return 'missing'
}

export function createSponsoredGasWorker(client: EvmGasWorkerClient): SponsoredGasWorker {
  const entryPoint = EVM_GAS_PAYMENT_PROTOCOL.entryPoint
  return {
    async getGasPrice(tier, options) {
      const result = await call(client, 'pimlico_getUserOperationGasPrice', [], options)
      if (!isRecord(result))
        throw mapWorkerError(
          new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
        )
      const tiers = {
        low: readTier(result.slow ?? result.low),
        standard: readTier(result.standard),
        fast: readTier(result.fast)
      } as const
      return Object.freeze({ selected: tiers[tier], tiers })
    },
    async getTokenRate(token, options) {
      const result = await call(
        client,
        'pimlico_getTokenQuotes',
        [{ tokens: [token] }, entryPoint, chainHex(options.numericChainId)],
        options
      )
      const quotes = quoteList(result)
      const match = quotes.find(item => {
        if (!isRecord(item)) return false
        const quoted = item.token ?? item.address
        return typeof quoted === 'string' && quoted.toLowerCase() === token.toLowerCase()
      })
      if (!isRecord(match)) {
        throw mapWorkerError(
          new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
        )
      }
      const exchangeRate = parseQuantity(
        match.exchangeRate ?? match.exchangeRateNativeToToken ?? match.rate
      )
      const postOpGas = parseQuantity(match.postOpGas ?? match.postOpGasLimit ?? 0)
      if (exchangeRate === 0n) {
        throw mapWorkerError(
          new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
        )
      }
      return Object.freeze({ exchangeRate, postOpGas })
    },
    async getStubPaymaster(userOperation, token, options) {
      const result = await call(
        client,
        'pm_getPaymasterStubData',
        [userOperation, entryPoint, chainHex(options.numericChainId), { token }],
        options
      )
      if (!isRecord(result))
        throw mapWorkerError(
          new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
        )
      return Object.freeze({
        paymaster: parseAddress(result.paymaster),
        paymasterData: parseHex(result.paymasterData ?? '0x'),
        paymasterVerificationGasLimit: parseQuantity(result.paymasterVerificationGasLimit ?? 0),
        paymasterPostOpGasLimit: parseQuantity(result.paymasterPostOpGasLimit ?? 0)
      })
    },
    async estimateGas(userOperation, options) {
      const result = await call(
        client,
        'eth_estimateUserOperationGas',
        [userOperation, entryPoint],
        options
      )
      return readGas(result)
    },
    async getPaymasterData(userOperation, token, options) {
      const result = await call(
        client,
        'pm_getPaymasterData',
        [userOperation, entryPoint, chainHex(options.numericChainId), { token }],
        options
      )
      if (!isRecord(result))
        throw mapWorkerError(
          new GasWorkerError('unavailable', 'USDC fee quote unavailable.', { retryable: true })
        )
      return Object.freeze({
        paymaster: parseAddress(result.paymaster ?? EVM_GAS_PAYMENT_PROTOCOL.paymaster),
        paymasterData: parseHex(result.paymasterData)
      })
    },
    async sendUserOperation(userOperation, options) {
      const result = await call(
        client,
        'eth_sendUserOperation',
        [userOperation, entryPoint],
        options
      )
      if (typeof result !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(result)) {
        throw mapWorkerError(
          new GasWorkerError('timeout', 'Request timed out.', { retryable: true })
        )
      }
      return result.toLowerCase()
    },
    async getUserOperationStatus(userOperationHash, options) {
      const result = await call(
        client,
        'pimlico_getUserOperationStatus',
        [userOperationHash],
        options
      )
      if (result == null) return Object.freeze({ state: 'missing' })
      return Object.freeze({ state: normalizeStatus(result) })
    },
    async getUserOperationReceipt(userOperationHash, options) {
      const result = await call(client, 'eth_getUserOperationReceipt', [userOperationHash], options)
      if (result == null) return null
      if (!isRecord(result)) return null
      const success = result.success === true
      const receipt = isRecord(result.receipt) ? result.receipt : result
      const transactionHash = receipt.transactionHash
      return Object.freeze({
        success,
        ...(typeof transactionHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(transactionHash)
          ? { transactionHash: transactionHash.toLowerCase() }
          : {})
      })
    }
  }
}
