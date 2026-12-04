import { policyError } from './errors'
import { isAddress, sameAddress } from './hex'

/**
 * Selectors from viem `toFunctionSelector` for the canonical signatures:
 * - execute(address,uint256,bytes) => 0xb61d27f6
 * - executeBatch((address,uint256,bytes)[]) => 0x34fcd5be
 * - approve(address,uint256) => 0x095ea7b3
 * - transfer(address,uint256) => 0xa9059cbb
 */
export const SPONSORED_CALL_SELECTORS = {
  execute: '0xb61d27f6',
  executeBatch: '0x34fcd5be',
  approve: '0x095ea7b3',
  transfer: '0xa9059cbb'
} as const

const WORD = 64
const MAX_CALLDATA_BYTES = 4096
const MAX_CALLS = 3

interface InnerCall {
  readonly target: string
  readonly value: bigint
  readonly data: string
}

export interface SponsoredCallPolicy {
  readonly paymaster: string
  /** Fee token from paymaster context. Approves must target it when it is present. */
  readonly feeToken?: string
  readonly isFeeToken: (address: string) => boolean
}

export function assertSponsoredCallData(callData: string, policy: SponsoredCallPolicy): void {
  if (!/^0x[0-9a-fA-F]*$/.test(callData) || (callData.length - 2) % 2 !== 0) rejectCallData()
  const hex = callData.slice(2).toLowerCase()
  if (hex.length < 8 || hex.length / 2 > MAX_CALLDATA_BYTES) rejectCallData()
  const selector = `0x${hex.slice(0, 8)}`
  const args = hex.slice(8)
  const calls =
    selector === SPONSORED_CALL_SELECTORS.execute
      ? one(decodeExecute(args))
      : selector === SPONSORED_CALL_SELECTORS.executeBatch
        ? decodeBatch(args)
        : null
  if (!calls) rejectCallData()
  assertSequence(calls, policy)
}

function one(call: InnerCall | null): InnerCall[] | null {
  return call ? [call] : null
}

function rejectCallData(): never {
  throw policyError('Call data is not allowed')
}

function sliceWord(hex: string, byteOffset: number): string | null {
  const start = byteOffset * 2
  if (start < 0 || start + WORD > hex.length) return null
  return hex.slice(start, start + WORD)
}

function readUint(word: string): bigint | null {
  if (!/^[0-9a-f]{64}$/.test(word)) return null
  return BigInt(`0x${word}`)
}

function readAddress(word: string): string | null {
  if (!/^0{24}[0-9a-f]{40}$/.test(word)) return null
  const address = `0x${word.slice(24)}`
  return isAddress(address) ? address : null
}

/** ABI `bytes` at a byte offset. Only empty calldata or a 68-byte ERC-20 call is accepted. */
function readDynamicBytes(hex: string, byteOffset: number): { data: string; end: number } | null {
  const lengthWord = sliceWord(hex, byteOffset)
  if (!lengthWord) return null
  const length = readUint(lengthWord)
  if (length !== 0n && length !== 68n) return null
  const size = Number(length)
  const dataStart = byteOffset + 32
  const dataEnd = dataStart + size
  const padded = Math.ceil(size / 32) * 32
  const tail = dataStart + padded
  if (tail * 2 > hex.length) return null
  if (!/^0*$/.test(hex.slice(dataEnd * 2, tail * 2))) return null
  return { data: hex.slice(dataStart * 2, dataEnd * 2), end: tail }
}

function decodeTuple(hex: string, start: number): { call: InnerCall; end: number } | null {
  const targetWord = sliceWord(hex, start)
  const valueWord = sliceWord(hex, start + 32)
  const offsetWord = sliceWord(hex, start + 64)
  if (!targetWord || !valueWord || !offsetWord) return null
  const target = readAddress(targetWord)
  const value = readUint(valueWord)
  const offset = readUint(offsetWord)
  if (!target || value === null || offset !== 96n) return null
  const bytes = readDynamicBytes(hex, start + 96)
  if (!bytes) return null
  return { call: { target, value, data: bytes.data }, end: bytes.end }
}

function decodeExecute(args: string): InnerCall | null {
  const decoded = decodeTuple(args, 0)
  if (!decoded || decoded.end * 2 !== args.length) return null
  return decoded.call
}

function decodeBatch(args: string): InnerCall[] | null {
  const head = sliceWord(args, 0)
  const lengthWord = sliceWord(args, 32)
  if (!head || !lengthWord) return null
  const offset = readUint(head)
  const length = readUint(lengthWord)
  if (offset !== 32n || length === null || length < 1n || length > BigInt(MAX_CALLS)) return null
  const count = Number(length)
  const table = 64
  const offsets: number[] = []
  for (let index = 0; index < count; index += 1) {
    const word = sliceWord(args, table + index * 32)
    if (!word) return null
    const elementOffset = readUint(word)
    if (elementOffset === null || elementOffset % 32n !== 0n) return null
    offsets.push(Number(elementOffset))
  }
  let cursor = table + count * 32
  const calls: InnerCall[] = []
  for (let index = 0; index < count; index += 1) {
    if (offsets[index] !== cursor - table) return null
    const decoded = decodeTuple(args, table + offsets[index])
    if (!decoded) return null
    calls.push(decoded.call)
    cursor = decoded.end
  }
  if (cursor * 2 !== args.length) return null
  return calls
}

function assertSequence(calls: readonly InnerCall[], policy: SponsoredCallPolicy): void {
  let approvals = 0
  let paid = false
  let approvalToken: string | undefined
  for (const call of calls) {
    const kind = classify(call, policy)
    if (kind === 'approve') {
      if (paid || approvals === 2) rejectCallData()
      if (approvalToken && !sameAddress(approvalToken, call.target)) rejectCallData()
      approvalToken = call.target
      approvals += 1
      continue
    }
    if (paid) rejectCallData()
    paid = true
  }
  if (!paid) rejectCallData()
}

function classify(call: InnerCall, policy: SponsoredCallPolicy): 'approve' | 'payment' {
  if (call.data.length === 0) {
    if (call.value > 0n) return 'payment'
    rejectCallData()
  }
  if (call.value !== 0n || call.data.length !== 136) rejectCallData()
  const selector = call.data.slice(0, 8)
  const argument = readAddress(call.data.slice(8, 72))
  const amount = readUint(call.data.slice(72))
  if (!argument || amount === null) rejectCallData()
  if (selector === SPONSORED_CALL_SELECTORS.approve.slice(2)) {
    if (!sameAddress(argument, policy.paymaster)) rejectCallData()
    if (policy.feeToken) {
      if (!sameAddress(call.target, policy.feeToken)) rejectCallData()
    } else if (!policy.isFeeToken(call.target)) {
      rejectCallData()
    }
    return 'approve'
  }
  if (selector === SPONSORED_CALL_SELECTORS.transfer.slice(2)) return 'payment'
  rejectCallData()
}
