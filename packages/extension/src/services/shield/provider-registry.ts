import type { ShieldProvider } from '@/services/portfolio/asset-domains'
import type { ShieldEligibility } from './provider-types'
import { nearConfidentialProvider } from './providers/near-confidential'
import { zcashShieldProvider } from './providers/zcash-shield'

export const shieldProviders = {
  'near-confidential': nearConfidentialProvider,
  'zcash-shield': zcashShieldProvider
} as const

export function eligibleShieldProviders(request: ShieldEligibility): readonly ShieldProvider[] {
  return Object.values(shieldProviders)
    .filter(provider => provider.isEligible(request))
    .map(provider => provider.id)
}

export function selectShieldProvider(
  available: readonly ShieldProvider[],
  requested: string | null,
  preferred: ShieldProvider
): ShieldProvider | null {
  const explicit = available.find(id => id === requested)
  if (explicit) return explicit
  return available.includes(preferred) ? preferred : (available[0] ?? null)
}
