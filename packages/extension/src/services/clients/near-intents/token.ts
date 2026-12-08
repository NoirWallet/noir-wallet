import type { NearIntentsToken } from './types'

export function resolveTokenIconUrl(token: NearIntentsToken): string | undefined {
  return token.icon ?? token.coingeckoIcon ?? undefined
}
