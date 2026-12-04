import { ENTRY_POINT, PAYMASTER } from './constants'
import { GasWorkerError } from './errors'
import { isAddress, isBytes32, isHexData, isHexQuantity, isRecord, sameAddress } from './hex'
import { checksumToken, type ValidatedGasRpc } from './policy'

const GAS_TIERS = ['slow', 'standard', 'fast'] as const
const STATUS_VALUES = new Set([
  'not_found',
  'not_submitted',
  'submitted',
  'rejected',
  'included',
  'failed',
  'queued'
])
const HASH_STATUSES = new Set(['submitted', 'included', 'failed'])

export function sanitizeUpstreamResult(
  validated: ValidatedGasRpc,
  result: unknown,
  secret: string
): unknown {
  switch (validated.method) {
    case 'pimlico_getUserOperationGasPrice':
      return sanitizeGasPrice(result)
    case 'pimlico_getTokenQuotes':
      return sanitizeQuotes(validated.numericChainId, validated.quoteTokens ?? new Set(), result)
    case 'pm_getPaymasterStubData':
    case 'pm_getPaymasterData':
      return sanitizePaymaster(result)
    case 'eth_estimateUserOperationGas':
      return sanitizeEstimate(result)
    case 'eth_sendUserOperation':
      return sanitizeHash(result)
    case 'eth_getUserOperationReceipt':
      return sanitizeReceipt(validated.userOpHash ?? '', result, secret)
    case 'pimlico_getUserOperationStatus':
      return sanitizeStatus(result)
    default:
      return invalid()
  }
}

function invalid(): never {
  throw new GasWorkerError(502, 'upstream-unavailable', 'Upstream response was invalid')
}

function sanitizeGasPrice(result: unknown): Record<string, unknown> {
  if (!isRecord(result)) invalid()
  const sanitized: Record<string, unknown> = {}
  for (const tier of GAS_TIERS) {
    const value = result[tier]
    if (
      !isRecord(value) ||
      !isHexQuantity(value.maxFeePerGas) ||
      !isHexQuantity(value.maxPriorityFeePerGas)
    ) {
      invalid()
    }
    sanitized[tier] = {
      maxFeePerGas: value.maxFeePerGas,
      maxPriorityFeePerGas: value.maxPriorityFeePerGas
    }
  }
  return sanitized
}

function sanitizeQuotes(
  numericChainId: string,
  requested: ReadonlySet<string>,
  result: unknown
): { quotes: Record<string, string>[] } {
  if (!isRecord(result) || !Array.isArray(result.quotes)) invalid()
  const quotes: Record<string, string>[] = []
  for (const quote of result.quotes) {
    if (!isRecord(quote) || typeof quote.token !== 'string' || typeof quote.paymaster !== 'string')
      invalid()
    if (!sameAddress(quote.paymaster, PAYMASTER)) invalid()
    const token = checksumToken(numericChainId, quote.token)
    if (!token || !requested.has(quote.token.toLowerCase())) invalid()
    if (
      !isHexQuantity(quote.postOpGas) ||
      !isHexQuantity(quote.exchangeRate) ||
      !isHexQuantity(quote.exchangeRateNativeToUsd) ||
      !isHexQuantity(quote.balanceSlot) ||
      !isHexQuantity(quote.allowanceSlot)
    ) {
      invalid()
    }
    quotes.push({
      paymaster: PAYMASTER,
      token,
      postOpGas: quote.postOpGas,
      exchangeRate: quote.exchangeRate,
      exchangeRateNativeToUsd: quote.exchangeRateNativeToUsd,
      balanceSlot: quote.balanceSlot,
      allowanceSlot: quote.allowanceSlot
    })
  }
  return { quotes }
}

function sanitizePaymaster(result: unknown): Record<string, unknown> {
  if (
    !isRecord(result) ||
    typeof result.paymaster !== 'string' ||
    !sameAddress(result.paymaster, PAYMASTER)
  ) {
    invalid()
  }
  if (!isHexData(result.paymasterData, 2048)) invalid()
  const sanitized: Record<string, unknown> = {
    paymaster: PAYMASTER,
    paymasterData: result.paymasterData
  }
  for (const field of ['paymasterVerificationGasLimit', 'paymasterPostOpGasLimit']) {
    if (result[field] === undefined) continue
    if (!isHexQuantity(result[field])) invalid()
    sanitized[field] = result[field]
  }
  if (result.isFinal !== undefined) {
    if (typeof result.isFinal !== 'boolean') invalid()
    sanitized.isFinal = result.isFinal
  }
  return sanitized
}

function sanitizeEstimate(result: unknown): Record<string, string> {
  if (!isRecord(result)) invalid()
  const sanitized: Record<string, string> = {}
  for (const field of ['preVerificationGas', 'verificationGasLimit', 'callGasLimit']) {
    if (!isHexQuantity(result[field])) invalid()
    sanitized[field] = result[field]
  }
  for (const field of ['paymasterVerificationGasLimit', 'paymasterPostOpGasLimit']) {
    if (result[field] === undefined) continue
    if (!isHexQuantity(result[field])) invalid()
    sanitized[field] = result[field]
  }
  return sanitized
}

function sanitizeHash(result: unknown): string {
  if (!isBytes32(result)) invalid()
  return result.toLowerCase()
}

function sanitizeReceipt(
  userOpHash: string,
  result: unknown,
  secret: string
): Record<string, unknown> | null {
  if (result === null) return null
  if (!isRecord(result) || typeof result.userOpHash !== 'string') invalid()
  if (result.userOpHash.toLowerCase() !== userOpHash) invalid()
  if (typeof result.entryPoint !== 'string' || !sameAddress(result.entryPoint, ENTRY_POINT))
    invalid()
  if (!isAddress(result.sender) || typeof result.success !== 'boolean') invalid()
  if (
    !isHexQuantity(result.nonce) ||
    !isHexQuantity(result.actualGasCost) ||
    !isHexQuantity(result.actualGasUsed)
  ) {
    invalid()
  }
  if (
    result.paymaster !== undefined &&
    result.paymaster !== null &&
    (typeof result.paymaster !== 'string' || !sameAddress(result.paymaster, PAYMASTER))
  ) {
    invalid()
  }
  if (!isRecord(result.receipt) || !isBytes32(result.receipt.transactionHash)) invalid()
  const receipt: Record<string, unknown> = {
    transactionHash: result.receipt.transactionHash.toLowerCase()
  }
  if (result.receipt.blockNumber !== undefined) {
    if (!isHexQuantity(result.receipt.blockNumber)) invalid()
    receipt.blockNumber = result.receipt.blockNumber
  }
  if (result.receipt.blockHash !== undefined) {
    if (!isBytes32(result.receipt.blockHash)) invalid()
    receipt.blockHash = result.receipt.blockHash.toLowerCase()
  }
  if (result.receipt.status !== undefined) {
    if (!isHexQuantity(result.receipt.status)) invalid()
    receipt.status = result.receipt.status
  }
  const sanitized: Record<string, unknown> = {
    userOpHash,
    entryPoint: ENTRY_POINT,
    sender: result.sender,
    nonce: result.nonce,
    actualGasCost: result.actualGasCost,
    actualGasUsed: result.actualGasUsed,
    success: result.success,
    receipt
  }
  if (result.paymaster !== undefined && result.paymaster !== null) sanitized.paymaster = PAYMASTER
  if (result.reason !== undefined) {
    if (typeof result.reason !== 'string') invalid()
    const reason = redactPublicText(result.reason, secret)
    if (reason) sanitized.reason = reason
  }
  return sanitized
}

function sanitizeStatus(result: unknown): { status: string; transactionHash: string | null } {
  if (!isRecord(result) || typeof result.status !== 'string' || !STATUS_VALUES.has(result.status))
    invalid()
  const hash = result.transactionHash
  if (hash === null || hash === undefined) {
    if (HASH_STATUSES.has(result.status)) invalid()
    return { status: result.status, transactionHash: null }
  }
  if (!isBytes32(hash)) invalid()
  if (!HASH_STATUSES.has(result.status)) invalid()
  return { status: result.status, transactionHash: hash.toLowerCase() }
}

export function redactPublicText(message: string, secret: string): string {
  return message
    .split(secret)
    .join('')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/api\.pimlico\.io/gi, '')
    .replace(/apikey/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240)
}

export function publicUpstreamMessage(message: unknown, secret: string): string {
  const redacted = typeof message === 'string' ? redactPublicText(message, secret) : ''
  return redacted || 'Upstream request was rejected'
}
