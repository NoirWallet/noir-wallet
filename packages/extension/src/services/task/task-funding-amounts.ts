// Amount rules for funding task legs from Shield and for sweeping them back.

export const TASK_FUNDING_MAX_LEGS = 20
// Every share stays within ±15% of the mean share.
const SPREAD_PERCENT = 15n
// A share that is a multiple of 10^(decimals - 4) shows at most four decimal places and reads as
// chosen by hand. Splits never produce one, so amounts cannot be matched by their round shape.
const KEPT_DECIMAL_PLACES = 4
const MAX_SPLIT_ATTEMPTS = 64

export type RandomBytes = (length: number) => Uint8Array

function cryptoRandomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length))
}

function requirePositiveRaw(value: string, label: string): bigint {
  if (!/^[1-9][0-9]{0,77}$/.test(value)) throw new Error(`${label} must be a positive raw amount`)
  return BigInt(value)
}

function requireDecimals(decimals: number): number {
  if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new Error('Token decimals are invalid')
  }
  return decimals
}

// Uniform in [0, bound) by rejection sampling, so no share is biased towards a range edge.
function randomBelow(bound: bigint, randomBytes: RandomBytes): bigint {
  if (bound <= 0n) throw new Error('Random bound must be positive')
  if (bound === 1n) return 0n
  const bits = (bound - 1n).toString(2).length
  const bytes = Math.ceil(bits / 8)
  const mask = (1n << BigInt(bits)) - 1n
  for (let attempt = 0; attempt < 128; attempt += 1) {
    const buffer = randomBytes(bytes)
    if (buffer.length !== bytes) throw new Error('Random source returned the wrong length')
    let value = 0n
    for (const byte of buffer) value = (value << 8n) | BigInt(byte)
    value &= mask
    if (value < bound) return value
  }
  throw new Error('Random source did not produce a usable value')
}

export function taskFundingRoundUnit(decimals: number): bigint {
  return 10n ** BigInt(Math.max(1, requireDecimals(decimals) - KEPT_DECIMAL_PLACES))
}

export function isRoundTaskFundingAmount(amountRaw: string, decimals: number): boolean {
  return (
    requirePositiveRaw(amountRaw, 'Task funding amount') % taskFundingRoundUnit(decimals) === 0n
  )
}

/** Indexes of amounts that are round or repeat an earlier amount of the same batch. */
export function findUnsafeTaskFundingAmounts(
  amounts: readonly string[],
  decimals: number
): readonly number[] {
  const seen = new Set<string>()
  const unsafe: number[] = []
  amounts.forEach((amount, index) => {
    if (seen.has(amount) || isRoundTaskFundingAmount(amount, decimals)) unsafe.push(index)
    seen.add(amount)
  })
  return Object.freeze(unsafe)
}

export interface TaskFundingSplit {
  readonly amounts: readonly string[]
  // At most count * roundUnit below the requested total: round tails are removed, never added.
  readonly totalRaw: string
}

/**
 * Splits a Shield spend into one share per leg. Shares stay within ±15% of the mean, are pairwise
 * distinct and never round; removing a round tail lowers the total by less than one round unit.
 */
export function splitTaskFundingAmount(
  input: Readonly<{
    totalRaw: string
    count: number
    decimals: number
    randomBytes?: RandomBytes
  }>
): TaskFundingSplit {
  const { count } = input
  if (!Number.isSafeInteger(count) || count < 1 || count > TASK_FUNDING_MAX_LEGS) {
    throw new Error(`Task funding needs one to ${TASK_FUNDING_MAX_LEGS} legs`)
  }
  const total = requirePositiveRaw(input.totalRaw, 'Task funding total')
  const unit = taskFundingRoundUnit(input.decimals)
  const randomBytes = input.randomBytes ?? cryptoRandomBytes
  const legs = BigInt(count)
  const minimum = (total * (100n - SPREAD_PERCENT) + 100n * legs - 1n) / (100n * legs)
  const maximum = (total * (100n + SPREAD_PERCENT)) / (100n * legs)
  if (minimum <= unit || minimum > maximum) {
    throw new Error('Task funding total is too small to split across these legs')
  }
  for (let attempt = 0; attempt < MAX_SPLIT_ATTEMPTS; attempt += 1) {
    const shares: bigint[] = []
    let remaining = total
    for (let index = 0; index < count - 1; index += 1) {
      const left = legs - BigInt(index) - 1n
      const low = remaining - maximum * left > minimum ? remaining - maximum * left : minimum
      const high = remaining - minimum * left < maximum ? remaining - minimum * left : maximum
      if (low > high) break
      const share = low + randomBelow(high - low + 1n, randomBytes)
      shares.push(share)
      remaining -= share
    }
    if (shares.length !== count - 1 || remaining < minimum || remaining > maximum) continue
    shares.push(remaining)
    const stripped = shares.map(share =>
      share % unit === 0n ? share - 1n - randomBelow(unit - 1n, randomBytes) : share
    )
    if (stripped.some(share => share < minimum)) continue
    const amounts = stripped.map(String)
    if (new Set(amounts).size !== amounts.length) continue
    return Object.freeze({
      amounts: Object.freeze(amounts),
      totalRaw: stripped.reduce((sum, share) => sum + share, 0n).toString()
    })
  }
  throw new Error('Task funding total cannot be split safely')
}

/**
 * Lamports a sweep may send so the leg ends with exactly zero. Solana deletes an account that
 * reaches zero, while any balance between zero and the rent-exempt minimum makes the transfer fail,
 * so the sweep must leave nothing behind.
 */
export function solanaSweepLamports(balanceLamports: string, feeLamports: string): string | null {
  const balance = BigInt(balanceLamports)
  const fee = BigInt(feeLamports)
  if (balance < 0n || fee <= 0n) throw new Error('Sweep balance or fee is invalid')
  return balance > fee ? (balance - fee).toString() : null
}
