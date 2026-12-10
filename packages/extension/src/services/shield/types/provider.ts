export const SHIELD_PROVIDER_IDS = ['near-confidential', 'zcash-shield'] as const
export type ShieldProviderId = (typeof SHIELD_PROVIDER_IDS)[number]
