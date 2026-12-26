/** Convert a decimal amount into integer base units. */
export function parseFourMemeUnits(amount: string, decimals: number): string {
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amount)) {
    throw new Error('Shield amount is invalid.')
  }
  const [whole, fraction = ''] = amount.split('.')
  if (fraction.length > decimals) throw new Error('Shield amount is invalid.')
  const combined = `${whole}${fraction.padEnd(decimals, '0')}`
  return combined.replace(/^0+(?=\d)/, '') || '0'
}

/** Convert integer base units into a decimal string. */
export function formatFourMemeUnits(raw: string, decimals: number): string {
  if (!/^\d+$/.test(raw)) throw new Error('Shield amount is invalid.')
  if (decimals === 0) return raw
  const padded = raw.padStart(decimals + 1, '0')
  const whole = padded.slice(0, -decimals)
  const fraction = padded.slice(-decimals).replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole
}

/** Convert a decimal balance string, including zero, into integer base units. */
export function fourMemeDecimalToRaw(amount: string, decimals: number): bigint {
  if (!/^\d+(?:\.\d+)?$/.test(amount)) return 0n
  const [whole, fraction = ''] = amount.split('.')
  const scale = 10n ** BigInt(decimals)
  const fractionRaw = (fraction + '0'.repeat(decimals)).slice(0, decimals)
  return BigInt(whole || '0') * scale + BigInt(fractionRaw || '0')
}
