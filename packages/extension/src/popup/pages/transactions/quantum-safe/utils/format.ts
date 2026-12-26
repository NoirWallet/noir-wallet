import { ZEC_DECIMALS } from '@/config/wallet'
import { formatBaseUnitDecimalAmount, formatFiatAmount } from '@/lib/number-format'

export const zecAsset = { symbol: 'ZEC', nativeChain: 'zcash', networkName: 'Zcash' } as const
export const maxAttempts = 3

export function formatZec(zats: string) {
  return formatBaseUnitDecimalAmount(zats, ZEC_DECIMALS)
}

export function formatMigrationFiat(value: string, price: number) {
  return formatFiatAmount(Number(value) * price, { showSign: true })
}
