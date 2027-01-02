import type { ShieldEligibility, ShieldOperation, ShieldProviderDefinition } from './provider-types'
import { nearConfidentialProvider } from './providers/near-confidential'
import { zcashShieldProvider } from './providers/zcash-shield'

export const shieldProviders = Object.freeze({
  [nearConfidentialProvider.id]: nearConfidentialProvider,
  [zcashShieldProvider.id]: zcashShieldProvider
} satisfies Record<string, ShieldProviderDefinition>)

export type ShieldProvider = keyof typeof shieldProviders
export const registeredShieldProviders = Object.freeze(Object.values(shieldProviders))
export const shieldPickerOrder = Object.freeze(
  [...registeredShieldProviders]
    .sort((left, right) => left.pickerOrder - right.pickerOrder)
    .map(provider => provider.id)
)

export function parseShieldProvider(value: string | null): ShieldProvider | null {
  return registeredShieldProviders.find(provider => provider.id === value)?.id ?? null
}

export function readShieldEntry(params: URLSearchParams) {
  return { assetId: params.get('assetId'), provider: parseShieldProvider(params.get('provider')) }
}

export function supportsShieldOperation(id: ShieldProvider, operation: ShieldOperation): boolean {
  const provider: ShieldProviderDefinition = shieldProviders[id]
  return provider.operations.includes(operation)
}

export function acceptsShieldRoute(path: string, search: string): boolean {
  if (!search) return true
  const params = new URLSearchParams(search)
  if (!params.has('provider')) return true
  const operation = path.slice(1)
  if (operation === 'swap' && params.get('balanceDomain') !== 'shield') return true
  if (operation === 'send' && (params.get('sourceMode') ?? params.get('mode')) !== 'shield')
    return true
  if (operation === 'receive' && params.get('mode') !== 'shield') return true
  if (
    operation !== 'shield' &&
    operation !== 'unshield' &&
    operation !== 'swap' &&
    operation !== 'send' &&
    operation !== 'receive'
  )
    return true
  const id = parseShieldProvider(params.get('provider'))
  return id !== null && supportsShieldOperation(id, operation)
}

export function eligibleShieldProviders(request: ShieldEligibility): readonly ShieldProvider[] {
  return registeredShieldProviders
    .filter(
      provider =>
        supportsShieldOperation(provider.id, request.operation) && provider.isEligible(request)
    )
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
