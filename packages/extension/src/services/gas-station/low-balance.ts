import Big from '@/lib/big'

/** The funded Gas Station page warns when spendable USD is under $1.00. */
export function isLowGasStationBalance(available: string): boolean {
  try {
    return new Big(available).lt(1)
  } catch {
    return false
  }
}
