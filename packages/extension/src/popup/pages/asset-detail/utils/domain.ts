import type { AssetDomain } from '@/services/portfolio/asset-domains'

export const DETAIL_MODES: readonly { value: AssetDomain; label: string }[] = [
  { value: 'all', label: 'Total' },
  { value: 'shield', label: 'Shield' },
  { value: 'public', label: 'Public' },
  { value: 'private', label: 'Incognito' }
]

export function visibleDetailModes(showIncognito: boolean) {
  return DETAIL_MODES.filter(mode => mode.value !== 'private' || showIncognito)
}

export function resolveDetailMode(input: {
  readonly initialDomain: AssetDomain
  readonly showIncognito: boolean
  readonly confidentialOnly: boolean
  readonly availableDomains: readonly AssetDomain[] | null
}): AssetDomain {
  if (input.initialDomain === 'private' && !input.showIncognito) return 'all'
  if (input.confidentialOnly && input.initialDomain === 'public') return 'shield'
  if (input.availableDomains && !input.availableDomains.includes(input.initialDomain)) return 'all'
  return input.initialDomain
}
