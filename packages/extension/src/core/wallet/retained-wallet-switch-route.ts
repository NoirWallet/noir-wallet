export type RetainedWalletSwitchRoute = 'zcash-store' | 'storage-v2'

export function retainedWalletSwitchRoute(input: {
  readonly walletAccountIds: readonly string[]
  readonly snapshotAccounts: readonly { readonly keyDomainId: string; readonly id: string }[]
  readonly walletId: string
  readonly accountId: string
}): RetainedWalletSwitchRoute {
  if (input.walletAccountIds.includes(input.accountId)) return 'zcash-store'
  if (
    input.snapshotAccounts.some(
      account => account.keyDomainId === input.walletId && account.id === input.accountId
    )
  ) {
    return 'storage-v2'
  }
  throw new Error('Account not found')
}
