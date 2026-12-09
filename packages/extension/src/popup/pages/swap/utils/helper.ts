import type { NearIntentsToken } from '@/services/clients/near-intents/types'

export function isZecToken(token: NearIntentsToken | null): boolean {
  if (!token) return false
  return token.blockchain === 'zec' || token.blockchain === 'zcash'
}
