import { isRecord } from '@/lib/record'

export function parseCoinGeckoContractIcon(
  value: unknown,
  platform: string,
  contractAddress: string
): string | null {
  if (
    !isRecord(value) ||
    !isRecord(value.platforms) ||
    typeof value.platforms[platform] !== 'string' ||
    value.platforms[platform].toLowerCase() !== contractAddress ||
    !isRecord(value.image) ||
    typeof value.image.small !== 'string'
  ) {
    return null
  }
  try {
    const url = new URL(value.image.small)
    return url.protocol === 'https:' && url.hostname === 'coin-images.coingecko.com'
      ? url.href
      : null
  } catch {
    return null
  }
}

export function coinGeckoRetryDelay(value: string | null, now: number): number {
  const seconds = value === null ? NaN : Number(value)
  const date = value === null ? NaN : Date.parse(value)
  const delay = Number.isFinite(seconds) ? seconds * 1_000 : date - now
  return Math.min(60 * 60 * 1_000, Math.max(60_000, Number.isFinite(delay) ? delay : 60_000))
}
