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

export function tokenName(value: unknown) {
  if (typeof value !== 'string') throw new InvalidHistoryItem()
  const name = value.normalize('NFC')
  if (!name || name.trim() !== name || [...name].length > 128 || DISPLAY_CONTROLS.test(name)) {
    throw new InvalidHistoryItem()
  }
  return name
}

export function tokenMetadata(symbol: unknown, decimals: unknown) {
  if (typeof symbol !== 'string' || typeof decimals !== 'number') return
  const normalized = symbol.normalize('NFC')
  if (
    normalized.length > 0 &&
    normalized.length <= 64 &&
    normalized.trim() === normalized &&
    [...normalized].length <= 32 &&
    !DISPLAY_CONTROLS.test(normalized) &&
    Number.isSafeInteger(decimals) &&
    decimals >= 0 &&
    decimals <= 255
  ) {
    return { symbol: normalized, decimals }
  }
}
