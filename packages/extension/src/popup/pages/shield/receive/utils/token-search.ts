import type { ShieldReceiveToken } from '@/services/confidential/shield-receive'

export function matchesShieldReceiveToken(token: ShieldReceiveToken, query: string): boolean {
  if (!query) return true
  return (
    [token.symbol, token.name, token.contractAddress].some(value =>
      value?.toLowerCase().includes(query)
    ) ||
    token.routes.some(
      route =>
        route.provider === 'near-confidential' &&
        route.asset.token.contractAddress?.toLowerCase().includes(query)
    )
  )
}

export function filterShieldReceiveTokens(
  tokens: readonly ShieldReceiveToken[],
  query: string
): readonly ShieldReceiveToken[] {
  return tokens.filter(token => matchesShieldReceiveToken(token, query))
}
