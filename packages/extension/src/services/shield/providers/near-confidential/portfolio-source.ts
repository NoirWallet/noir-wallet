import { toConfidentialPortfolioBalances } from './balances'

type BalanceSnapshot = Readonly<{
  balances: Parameters<typeof toConfidentialPortfolioBalances>[0]
  updatedAt: number
  fresh?: boolean
  known?: boolean
}>

type SignerSnapshot = Readonly<{ signerId: string; snapshot: BalanceSnapshot }>

// Every EVM signer shares the unsuffixed balance record.
const CONFIDENTIAL_EVM_BALANCE_SIGNER = `0x${'0'.repeat(40)}`

export function isKnownConfidentialBalanceSource(snapshot: BalanceSnapshot): boolean {
  return snapshot.known ?? snapshot.fresh ?? snapshot.updatedAt > 0
}

export function toConfidentialPortfolioSources(
  evmSnapshot: BalanceSnapshot,
  nearSnapshots: readonly SignerSnapshot[]
) {
  const sources = [
    { signerId: CONFIDENTIAL_EVM_BALANCE_SIGNER, snapshot: evmSnapshot },
    ...nearSnapshots
  ].filter(source => isKnownConfidentialBalanceSource(source.snapshot))
  if (sources.length === 0) return null
  const freshness = sources.every(({ snapshot }) => snapshot.fresh) ? 'fresh' : 'stale'
  return {
    groups: sources.map(({ signerId, snapshot }) => ({
      signerId,
      balances: toConfidentialPortfolioBalances(snapshot.balances)
    })),
    freshness,
    updatedAt: Math.min(...sources.map(({ snapshot }) => snapshot.updatedAt))
  } as const
}
