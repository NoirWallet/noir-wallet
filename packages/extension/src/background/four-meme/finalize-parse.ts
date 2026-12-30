import { decodeFunctionData, parseAbi } from 'viem'
import { isZcashPaymentAddress } from '@/core/zcash/address'
import type { FourMemeUnsignedTx } from './digest'

const BRIDGE_ABI = parseAbi([
  'function initTransfer(address,uint128,uint128,uint128,string,string)'
])
const BRIDGE_SELECTOR = '0xdeb915b8'
const ZCASH_TRANSFER_KINDS = new Set(['zcash_transfer', 'utxo_transfer'])
const DEPOSIT_KEYS = ['depositAddress', 'deposit_address'] as const
const NESTED_KEYS = ['tx', 'transaction', 'unsignedTx', 'deposit', 'data', 'txs'] as const

export interface FourMemeFinalizedExecution {
  readonly approve?: FourMemeUnsignedTx
  readonly transaction?: FourMemeUnsignedTx
  readonly zcashTransfer?: { readonly to: string; readonly amount: string }
  readonly depositAddress?: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return value
  }
}

function readTxValue(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'bigint') return value.toString()
  return '0'
}

function readTxData(record: Record<string, unknown>): string | undefined {
  if (typeof record.data === 'string' && record.data.length > 0) return record.data
  if (typeof record.input === 'string' && record.input.length > 0) return record.input
  return undefined
}

function transferKind(record: Record<string, unknown>): string {
  return typeof record.kind === 'string' ? record.kind.trim().toLowerCase() : ''
}

function readPaymentAddress(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const address = value.trim()
  return isZcashPaymentAddress(address, 'mainnet') ? address : undefined
}

function isZcashTransferRecord(record: Record<string, unknown>): boolean {
  if (ZCASH_TRANSFER_KINDS.has(transferKind(record))) return true
  const deposit = readDepositAddress(record)
  return Boolean(deposit) && !readTxData(record)
}

function readDepositAddress(record: Record<string, unknown> | null): string | undefined {
  if (!record) return undefined
  for (const key of DEPOSIT_KEYS) {
    const address = readPaymentAddress(record[key])
    if (address) return address
  }
  const to = readPaymentAddress(record.to)
  if (to && !readTxData(record)) return to
  return undefined
}

function readExplicitDepositValue(record: Record<string, unknown> | null): string | undefined {
  if (!record) return undefined
  for (const key of DEPOSIT_KEYS) {
    const value = record[key]
    if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  }
  return undefined
}

/** Read the report deposit address from finalize, including Shield EVM deposits. */
function findReportDepositAddress(value: unknown, depth = 0): string | undefined {
  if (depth > 5) return undefined
  const parsed = parseMaybeJson(value)
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      const found = findReportDepositAddress(item, depth + 1)
      if (found) return found
    }
    return undefined
  }
  const record = asRecord(parsed)
  if (!record) return undefined
  const direct = readExplicitDepositValue(record)
  if (direct) return direct
  const nestedDeposit = readExplicitDepositValue(asRecord(record.deposit))
  if (nestedDeposit) return nestedDeposit
  for (const key of NESTED_KEYS) {
    if (!(key in record) || key === 'deposit') continue
    const found = findReportDepositAddress(record[key], depth + 1)
    if (found) return found
  }
  return undefined
}

/** Walk only finalize deposit fields. The quoted sender is also a Zcash address. */
function findDepositAddress(value: unknown, depth = 0): string | undefined {
  if (depth > 5) return undefined
  const parsed = parseMaybeJson(value)
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      const found = findDepositAddress(item, depth + 1)
      if (found) return found
    }
    return undefined
  }
  const record = asRecord(parsed)
  if (!record) return undefined
  const direct = readDepositAddress(record)
  if (direct) return direct
  for (const key of NESTED_KEYS) {
    if (!(key in record)) continue
    const found = findDepositAddress(record[key], depth + 1)
    if (found) return found
  }
  return undefined
}

function unwrapFinalizePayload(data: unknown): unknown {
  let current = parseMaybeJson(Array.isArray(data) ? data[0] : data)
  for (let step = 0; step < 3; step += 1) {
    const record = asRecord(current)
    if (!record || !('data' in record)) break
    if (
      'tx' in record ||
      'transaction' in record ||
      'unsignedTx' in record ||
      'deposit' in record ||
      'depositAddress' in record ||
      'deposit_address' in record
    ) {
      break
    }
    current = parseMaybeJson(record.data)
  }
  return current
}

function readTx(value: unknown): FourMemeUnsignedTx | undefined {
  const record = asRecord(Array.isArray(value) ? value[0] : parseMaybeJson(value))
  if (!record || isZcashTransferRecord(record)) return undefined
  const data = readTxData(record)
  if (typeof record.to !== 'string' || !data) return undefined
  return Object.freeze({
    to: record.to,
    data,
    value: readTxValue(record.value),
    ...(typeof record.from === 'string' ? { from: record.from } : {})
  })
}

function hasBridgeSignature(data: string): boolean {
  if (!data.toLowerCase().startsWith(BRIDGE_SELECTOR)) return true
  try {
    const decoded = decodeFunctionData({ abi: BRIDGE_ABI, data: data as `0x${string}` })
    const bridgeMessage = decoded.args[5]
    const parsed = JSON.parse(bridgeMessage) as { b?: { s?: unknown } }
    const slot = parsed.b?.s
    return Array.isArray(slot) && typeof slot[1] === 'string' && slot[1].length > 0
  } catch {
    return false
  }
}

/** Safe finalize summary for the last execution diagnostic. */
export function summarizeFinalizedFourMemePayload(data: unknown): Readonly<{
  dataKeys: readonly string[]
  txKind: string | null
  depositPrefix: string | null
}> {
  const payload = unwrapFinalizePayload(data)
  const wrapped = asRecord(payload)
  const txSource = parseMaybeJson(
    wrapped && 'tx' in wrapped
      ? wrapped.tx
      : wrapped && 'transaction' in wrapped
        ? wrapped.transaction
        : payload
  )
  const txRecord = asRecord(Array.isArray(txSource) ? txSource[0] : txSource)
  const deposit = findReportDepositAddress(payload) ?? findDepositAddress(payload)
  return Object.freeze({
    dataKeys: Object.freeze(wrapped ? Object.keys(wrapped) : []),
    txKind: txRecord ? transferKind(txRecord) || null : null,
    depositPrefix: deposit ? deposit.slice(0, 4) : null
  })
}

/**
 * Omni Trade finalize returns either `{ tx }`, the transaction itself, or a
 * one-item array. Privacy Mode source calls must include the MCA signature.
 * Unshield finalize returns a Zcash deposit instead of a BNB Chain call.
 */
export function readFinalizedFourMemeExecution(
  data: unknown,
  amount: string
): FourMemeFinalizedExecution {
  const payload = unwrapFinalizePayload(data)
  const wrapped = asRecord(payload)
  const txSource = parseMaybeJson(
    wrapped && 'tx' in wrapped
      ? wrapped.tx
      : wrapped && 'transaction' in wrapped
        ? wrapped.transaction
        : wrapped && 'unsignedTx' in wrapped
          ? wrapped.unsignedTx
          : payload
  )
  const approveSource = wrapped && 'approve' in wrapped ? wrapped.approve : undefined
  const approveRecord = asRecord(approveSource)
  const approve = readTx(approveRecord?.tx ?? approveSource)
  const transaction = readTx(txSource)
  const zcashDepositAddress = findDepositAddress(payload)
  const zcashTransfer = zcashDepositAddress
    ? Object.freeze({ to: zcashDepositAddress, amount })
    : undefined
  // Report uses the finalize deposit field even when Shield returns an EVM address.
  const depositAddress = findReportDepositAddress(payload) ?? zcashDepositAddress
  if (transaction && !hasBridgeSignature(transaction.data)) {
    throw new Error('Privacy Mode execution failed.')
  }
  if (!transaction && !zcashTransfer) {
    throw new Error('Privacy Mode finalize did not return a Zcash deposit.')
  }
  return Object.freeze({
    ...(approve ? { approve } : {}),
    ...(transaction ? { transaction } : {}),
    ...(zcashTransfer ? { zcashTransfer } : {}),
    ...(depositAddress ? { depositAddress } : {})
  })
}
