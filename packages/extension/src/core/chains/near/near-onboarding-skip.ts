import {
  getDefaultImportNetworkFamilies,
  parseSelectedChainIds,
  parseSelectedNetworkFamilies,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'

export type NearOnboardingSkipEntry =
  | { readonly kind: 'deferred-import' }
  | { readonly kind: 'deferred-create' }
  | { readonly kind: 'recovery-import' }
  | { readonly kind: 'recovery-create' }
  | { readonly kind: 'choice' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'private-key' }

export function nearOnboardingSkipVisible(entry: NearOnboardingSkipEntry): boolean {
  return (
    entry.kind === 'deferred-import' ||
    entry.kind === 'deferred-create' ||
    entry.kind === 'recovery-import' ||
    entry.kind === 'recovery-create'
  )
}

export function nearOnboardingSkipDisabled(input: {
  readonly write: 'idle' | 'writing' | 'written'
  readonly skipping: boolean
}): boolean {
  return input.write === 'writing' || input.skipping
}

export function familiesAfterSkippingNear(input: {
  readonly selected: readonly AccountNetworkFamily[] | null | undefined
  readonly available: readonly AccountNetworkFamily[]
  readonly wordCount: 12 | 24
}): readonly AccountNetworkFamily[] {
  const remaining = (input.selected ?? []).filter(family => family !== 'near')
  const families =
    remaining.length > 0
      ? remaining
      : getDefaultImportNetworkFamilies(input.wordCount, input.available).filter(
          family => family !== 'near'
        )
  return parseSelectedNetworkFamilies(families)
}

export function chainIdsForFamilies(input: {
  readonly families: readonly AccountNetworkFamily[]
  readonly chains: readonly { readonly id: string; readonly family: AccountNetworkFamily }[]
  readonly currentChainIds?: readonly string[]
}): readonly string[] {
  const remaining = new Set(input.families)
  const familyById = new Map(input.chains.map(chain => [chain.id, chain.family]))
  const selected: string[] = []
  for (const chainId of input.currentChainIds ?? []) {
    const family = familyById.get(chainId)
    if (family === undefined || !remaining.has(family) || selected.includes(chainId)) continue
    selected.push(chainId)
  }
  for (const family of input.families) {
    if (selected.some(chainId => familyById.get(chainId) === family)) continue
    const fallback = input.chains.filter(chain => chain.family === family).map(chain => chain.id)
    if (fallback.length === 0) {
      throw new Error('Select at least one supported chain')
    }
    selected.push(...fallback)
  }
  return parseSelectedChainIds(selected)
}
