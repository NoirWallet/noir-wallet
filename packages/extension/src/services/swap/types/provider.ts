export const SWAP_PROVIDER_IDS = ['rhea', 'near-intents'] as const

export type SwapProviderId = (typeof SWAP_PROVIDER_IDS)[number]
