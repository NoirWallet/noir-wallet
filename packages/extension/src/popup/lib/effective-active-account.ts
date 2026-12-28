import type { ActiveAccountIdentity } from '@/core/accounts/active-account-identity'

export {
  resolveEffectiveActiveAccountIdentity,
  type ActiveAccountIdentity
} from '@/core/accounts/active-account-identity'

export function shouldSkipAccountListSwitch(input: {
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
  readonly catalogActive: ActiveAccountIdentity | null
  readonly target: ActiveAccountIdentity
}): boolean {
  const catalogMatches =
    input.catalogActive?.walletId === input.target.walletId &&
    input.catalogActive.accountId === input.target.accountId
  if (!catalogMatches) return false
  if (input.currentWalletId && input.currentAccountId) {
    return (
      input.currentWalletId === input.target.walletId &&
      input.currentAccountId === input.target.accountId
    )
  }
  // Native current accounts leave the wallet-store pointer empty.
  return true
}
