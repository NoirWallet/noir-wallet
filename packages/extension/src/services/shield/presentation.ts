import { formatFiatAmount } from '@/lib/number-format'
import { nearConfidentialPresentation } from './providers/near-confidential/presentation'
import { zcashShieldPresentation } from './providers/zcash-shield/presentation'
import type { ShieldProviderId, ShieldProviderPresentation } from './types'

export type {
  ShieldChainIcon,
  ShieldProviderPresentation,
  ShieldSupportToken,
  ShieldSupportView
} from './types'

export const SHIELD_PROVIDER_PRESENTATION: Readonly<
  Record<ShieldProviderId, ShieldProviderPresentation>
> = Object.freeze({
  'near-confidential': nearConfidentialPresentation,
  'zcash-shield': zcashShieldPresentation
})

export function formatShieldProviderFiat(fiat: string | null | undefined, hidden: boolean): string {
  if (hidden) return '••••'
  if (fiat == null) return '—'
  return formatFiatAmount(fiat, { showSign: true })
}
