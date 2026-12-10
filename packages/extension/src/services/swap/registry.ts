import { nearIntentsSwapProvider } from './providers/near-intents/config'
import { rheaSwapProvider } from './providers/rhea/config'
import type { SwapProviderDefinition } from './definition'
import { SWAP_PROVIDER_IDS, type SwapProviderId } from './types/provider'

export { SWAP_PROVIDER_IDS, type SwapProviderId } from './types/provider'

export const SWAP_PROVIDERS: Readonly<Record<SwapProviderId, SwapProviderDefinition>> =
  Object.freeze({
    rhea: rheaSwapProvider,
    'near-intents': nearIntentsSwapProvider
  })

export function isSwapProviderId(value: unknown): value is SwapProviderId {
  return SWAP_PROVIDER_IDS.some(id => id === value)
}

export function listSwapProviders(): readonly SwapProviderDefinition[] {
  return SWAP_PROVIDER_IDS.map(id => SWAP_PROVIDERS[id]).sort(
    (left, right) => left.order - right.order
  )
}
