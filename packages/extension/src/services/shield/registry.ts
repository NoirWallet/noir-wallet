import { nearConfidentialShield } from './providers/near-confidential/config'
import { zcashShield } from './providers/zcash-shield/config'
import type { ShieldProviderDefinition } from './definition'
import { SHIELD_PROVIDER_IDS, type ShieldProviderId } from './types'

export { SHIELD_PROVIDER_IDS, type ShieldProviderId } from './types'

export const SHIELD_PROVIDERS: Readonly<
  Record<ShieldProviderId, ShieldProviderDefinition<ShieldProviderId>>
> = Object.freeze({
  'near-confidential': nearConfidentialShield,
  'zcash-shield': zcashShield
})

export function isShieldProviderId(value: unknown): value is ShieldProviderId {
  return SHIELD_PROVIDER_IDS.some(id => id === value)
}

export function listShieldProviders(): readonly ShieldProviderDefinition<ShieldProviderId>[] {
  return SHIELD_PROVIDER_IDS.map(id => SHIELD_PROVIDERS[id]).sort(
    (left, right) => left.order - right.order
  )
}

export function nativePoolProviderId(): ShieldProviderId {
  const provider = listShieldProviders().find(
    item => item.features.shieldAmount === 'all-shieldable'
  )
  if (!provider) throw new Error('Native pool shield provider is not registered')
  return provider.id
}

export function remoteShieldProviderId(): ShieldProviderId {
  const provider = listShieldProviders().find(
    item => item.features.balanceSource === 'remote-holdings'
  )
  if (!provider) throw new Error('Remote shield provider is not registered')
  return provider.id
}
