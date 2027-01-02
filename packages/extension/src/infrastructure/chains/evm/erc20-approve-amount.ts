import { decodeErc20CalldataRequest } from '@/core/chains/evm/contract-call-classification'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'

const UINT256_MAX = (1n << 256n) - 1n
const RAW_UINT = /^(?:0|[1-9][0-9]*)$/
const DECIMAL_AMOUNT = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/

export function unlimitedSpendingCapRaw(): string {
  return UINT256_MAX.toString()
}

export function formatSpendingCap(amountRaw: string, decimals: number): string {
  if (amountRaw === unlimitedSpendingCapRaw()) return 'Unlimited'
  return formatBaseUnitDecimalAmount(amountRaw, decimals)
}

/** Decimal token amount. Zero is valid. Unlimited is a separate raw uint256 path. */
export function parseSpendingCapInput(text: string, decimals: number): string {
  if (typeof text !== 'string' || text.length === 0 || text.trim() !== text) {
    throw new Error('Enter a spending cap.')
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new Error('Spending cap must be a number.')
  }
  if (text.startsWith('-')) throw new Error('Spending cap cannot be negative.')
  if (!DECIMAL_AMOUNT.test(text)) throw new Error('Spending cap must be a number.')
  const [whole, fraction = ''] = text.split('.')
  if (fraction.length > decimals) throw new Error('Spending cap has too many decimal places.')
  const raw = `${whole}${fraction.padEnd(decimals, '0')}`.replace(/^0+(?=\d)/, '')
  return raw.length === 0 ? '0' : raw
}

function parseUint256(amountRaw: string): bigint {
  if (typeof amountRaw !== 'string' || !RAW_UINT.test(amountRaw)) {
    throw new Error('Spending cap is outside uint256.')
  }
  const amount = BigInt(amountRaw)
  if (amount > UINT256_MAX) throw new Error('Spending cap is outside uint256.')
  return amount
}

/**
 * Replaces only the uint256 amount word of an exact ERC-20 approve.
 * The selector and spender word stay in place.
 */
export function replaceErc20ApproveAmount(calldata: string, amountRaw: string): string {
  const decoded = decodeErc20CalldataRequest(calldata)
  if (!decoded || decoded.kind !== 'approve') {
    throw new Error('Calldata is not an ERC-20 approve.')
  }
  const amount = parseUint256(amountRaw)
  const body = calldata.slice(2).toLowerCase()
  const prefix = body.slice(0, 8 + 64)
  const next = `0x${prefix}${amount.toString(16).padStart(64, '0')}`
  const check = decodeErc20CalldataRequest(next)
  if (
    !check ||
    check.kind !== 'approve' ||
    check.spender !== decoded.spender ||
    check.amountRaw !== amount.toString() ||
    next.slice(0, 10) !== `0x${body.slice(0, 8)}`
  ) {
    throw new Error('Calldata is not an ERC-20 approve.')
  }
  return next
}
