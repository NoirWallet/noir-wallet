import type { LedgerPublicAccount } from './ledger-hardware-credential'

export function ledgerNearFanOutSelection(
  ids: readonly string[]
): readonly [string, ...string[]] | null {
  if (ids.length === 0) return null
  const [first, ...rest] = ids
  if (first === undefined) return null
  const selection: [string, ...string[]] = [first, ...rest]
  return selection
}

export function ledgerNearAccountFanOut(input: {
  readonly confirmed: Extract<LedgerPublicAccount, { readonly family: 'near' }>
  readonly logicalAccountIndex: number
  readonly occupiedIndexes: readonly number[]
  readonly selectedAccountIds: readonly [string, ...string[]]
}): readonly Extract<LedgerPublicAccount, { readonly family: 'near' }>[] {
  const assigned: number[] = []
  return input.selectedAccountIds.map(accountId => {
    const accountIndex =
      assigned.length === 0
        ? input.logicalAccountIndex
        : Math.max(input.logicalAccountIndex, ...input.occupiedIndexes, ...assigned) + 1
    assigned.push(accountIndex)
    const nearAccountId = accountId === input.confirmed.address ? undefined : accountId
    return {
      family: 'near',
      accountIndex,
      derivationPath: input.confirmed.derivationPath,
      publicKey: input.confirmed.publicKey,
      address: input.confirmed.address,
      ...(input.confirmed.alignedIndex === undefined
        ? {}
        : { alignedIndex: input.confirmed.alignedIndex }),
      ...(nearAccountId === undefined ? {} : { nearAccountId })
    }
  })
}
