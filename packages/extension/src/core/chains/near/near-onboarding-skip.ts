import {
  parseSelectedChainIds,
  parseSelectedNetworkFamilies,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'

export type NearOnboardingSkipEntry =
  | { readonly kind: 'deferred-import' }
  | { readonly kind: 'deferred-create' }
  | { readonly kind: 'recovery-import' }
  | { readonly kind: 'recovery-create' }
  | { readonly kind: 'add-account' }
  | { readonly kind: 'choice' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'private-key' }

export function nearOnboardingSkipVisible(input: {
  readonly entry: NearOnboardingSkipEntry
  readonly selected: readonly AccountNetworkFamily[] | null
}): boolean {
  if (
    input.entry.kind !== 'deferred-import' &&
    input.entry.kind !== 'deferred-create' &&
    input.entry.kind !== 'recovery-import' &&
    input.entry.kind !== 'recovery-create' &&
    input.entry.kind !== 'add-account'
  ) {
    return false
  }
  return input.selected !== null && input.selected.some(family => family !== 'near')
}

export function nearOnboardingSkipDisabled(input: {
  readonly write: 'idle' | 'writing' | 'written'
  readonly skipping: boolean
  readonly pending: boolean
}): boolean {
  return input.write === 'writing' || input.skipping || input.pending
}

export function familiesAfterSkippingNear(
  selected: readonly AccountNetworkFamily[] | null | undefined
): readonly AccountNetworkFamily[] {
  return parseSelectedNetworkFamilies((selected ?? []).filter(family => family !== 'near'))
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
