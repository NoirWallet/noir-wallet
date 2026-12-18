import { isEvmAddress } from './history'

const UINT256_LIMIT = 1n << 256n
const DISPLAY_CONTROLS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/

export class InvalidHistoryItem extends Error {}

export function address(value: unknown): string {
  if (!isEvmAddress(value)) throw new InvalidHistoryItem()
  return value.toLowerCase()
}

export function hash(value: unknown): string {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new InvalidHistoryItem()
  }
  return value.toLowerCase()
}

export function decimal(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,77})$/.test(value) ||
    BigInt(value) >= UINT256_LIMIT
  ) {
    throw new InvalidHistoryItem()
  }
  return value
}

export function safeNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new InvalidHistoryItem()
  }
  return value
}

export function timestamp(seconds: unknown): number {
  return safeNumber(safeNumber(seconds) * 1_000)
}

export function calldata(value: unknown): string {
  if (typeof value !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(value)) {
    throw new InvalidHistoryItem()
  }
  return value.toLowerCase()
}

export function transferFields(contract: unknown, index: unknown) {
  const contractAddress = address(contract)
  if (/^0x0{40}$/.test(contractAddress)) throw new InvalidHistoryItem()
  const logIndex = typeof index === 'string' && /^\d+$/.test(index) ? Number(index) : index
  return {
    contractAddress,
    ...(typeof logIndex === 'number' &&
      Number.isSafeInteger(logIndex) &&
      logIndex >= 0 && { logIndex })
  }
}

function displayText(value: unknown, maxCodePoints: number) {
  if (typeof value !== 'string') return
  const normalized = value.normalize('NFC')
  if (
    normalized.length > 0 &&
    normalized.length <= maxCodePoints * 2 &&
    normalized.trim() === normalized &&
    [...normalized].length <= maxCodePoints &&
    !DISPLAY_CONTROLS.test(normalized)
  ) {
    return normalized
  }
}

export function tokenMetadata(symbol: unknown, decimals: unknown) {
  const normalized = displayText(symbol, 32)
  if (
    normalized &&
    typeof decimals === 'number' &&
    Number.isSafeInteger(decimals) &&
    decimals >= 0 &&
    decimals <= 255
  ) {
    return { symbol: normalized, decimals }
  }
}

export function balanceMetadata(name: unknown, symbol: unknown, decimals: unknown) {
  const normalized = displayText(name, 128)
  const metadata = tokenMetadata(symbol, decimals)
  if (normalized && metadata) return { name: normalized, ...metadata }
}
