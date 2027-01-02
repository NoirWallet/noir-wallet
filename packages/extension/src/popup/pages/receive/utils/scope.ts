import {
  resolveEffectiveActiveAccountIdentity,
  type ActiveAccountIdentity
} from '@/core/accounts/active-account-identity'

export type ReceiveEntryKind = 'shield' | 'listed' | 'active-public'

export type ActivePublicReceiveScope =
  | {
      readonly kind: 'ready'
      readonly receiveAccount: ActiveAccountIdentity
    }
  | {
      readonly kind: 'loading' | 'empty'
    }
  | {
      readonly kind: 'error'
      readonly refresh: () => Promise<void>
    }

export function classifyReceiveEntry(route: {
  readonly mode: string | null
  readonly walletId: string | null
  readonly accountId: string | null
}): ReceiveEntryKind {
  if (route.mode === 'shield') return 'shield'
  if (route.walletId === null && route.accountId === null) return 'active-public'
  return 'listed'
}

export function resolveActivePublicReceiveScope(input: {
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
  readonly nativeAccount: ActiveAccountIdentity | null
  readonly loading: boolean
  readonly error: boolean
  readonly contextChanging: boolean
  readonly refresh: () => Promise<void>
}): ActivePublicReceiveScope {
  const receiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId: input.currentWalletId,
    currentAccountId: input.currentAccountId,
    nativeAccount: input.nativeAccount
  })
  if (receiveAccount && !input.contextChanging) {
    return { kind: 'ready', receiveAccount }
  }
  if (input.error) return { kind: 'error', refresh: input.refresh }
  if (input.loading || input.contextChanging) return { kind: 'loading' }
  return { kind: 'empty' }
}
