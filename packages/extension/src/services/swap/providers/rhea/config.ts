import type { SwapProviderDefinition } from '../../definition'
import { isRheaZecSwapSupported } from '../near-intents/config'

/** RHEA quotes every public pair. The background service itself is Mainnet-only. */
export const rheaSwapProvider: SwapProviderDefinition<'rhea'> = Object.freeze({
  id: 'rhea',
  order: 0,
  availability: Object.freeze({ networks: Object.freeze(['mainnet'] as const) }),
  supports: isRheaZecSwapSupported
})
