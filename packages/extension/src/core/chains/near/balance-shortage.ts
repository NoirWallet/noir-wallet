import { formatBaseUnitAmount } from '@/lib/number-format'

const NEAR_YOCTO_DECIMALS = 24
const NEAR_BALANCE_FRACTION_DIGITS = 6
const NEAR_BALANCE_AMOUNT = String.raw`\d{1,3}(?:,\d{3})*(?:\.\d{1,6})?`
const NEAR_BALANCE_SHORTAGE_PATTERN = new RegExp(
  `^Not enough NEAR\\. Available (${NEAR_BALANCE_AMOUNT}) NEAR\\. Required (${NEAR_BALANCE_AMOUNT}) NEAR\\.$`
)

export function formatNearBalanceShortage(balanceYocto: string, requiredYocto: string): string {
  const available = formatBaseUnitAmount(
    balanceYocto,
    NEAR_YOCTO_DECIMALS,
    NEAR_BALANCE_FRACTION_DIGITS
  )
  const required = formatBaseUnitAmount(
    requiredYocto,
    NEAR_YOCTO_DECIMALS,
    NEAR_BALANCE_FRACTION_DIGITS
  )
  return `Not enough NEAR. Available ${available} NEAR. Required ${required} NEAR.`
}

/** The display sentence from formatNearBalanceShortage, including grouped amounts. */
export function readNearBalanceShortage(
  message: string
): Readonly<{ available: string; required: string }> | null {
  const match = NEAR_BALANCE_SHORTAGE_PATTERN.exec(message)
  if (!match) return null
  return Object.freeze({ available: match[1], required: match[2] })
}
