import { getAccountDisplayName } from '@/lib/format'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import type { AccountAddresses, AccountData, WalletItem } from '@/types'
import type { ShieldedReceiveAddress } from '@/types/wallet'

export type MissingZcashSettingsScope = {
  readonly kind: 'missing'
}

export type ReadyZcashSettingsScope = {
  readonly kind: 'ready'
  readonly walletId: string
  readonly accountId: string
  readonly wallet: WalletItem
  readonly account: AccountData
  readonly accountName: string
  readonly isCurrentAccount: boolean
  readonly shieldedAddresses: readonly ShieldedReceiveAddress[]
  readonly currentAddresses: AccountAddresses
}

export type ZcashSettingsScope = MissingZcashSettingsScope | ReadyZcashSettingsScope

export function resolveZcashSettingsScope(input: {
  readonly walletId: string | null
  readonly accountId: string | null
  readonly wallets: readonly WalletItem[]
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
  readonly accountDisplayNames: Record<string, string>
}): ZcashSettingsScope {
  const wallet = input.walletId
    ? input.wallets.find(candidate => candidate.id === input.walletId)
    : undefined
  const account =
    wallet && input.accountId
      ? wallet.accounts.find(candidate => candidate.id === input.accountId)
      : undefined

  if (!input.walletId || !input.accountId || !wallet || !account) {
    return { kind: 'missing' }
  }

  return {
    kind: 'ready',
    walletId: wallet.id,
    accountId: account.id,
    wallet,
    account,
    accountName: getAccountDisplayName(
      wallet.id,
      account.id,
      account.name,
      input.accountDisplayNames
    ),
    isCurrentAccount: wallet.id === input.currentWalletId && account.id === input.currentAccountId,
    shieldedAddresses: account.networkShieldedReceiveAddressHistory?.[DEFAULT_NETWORK] ?? [],
    currentAddresses: account.networkAddresses?.[DEFAULT_NETWORK] ?? account.addresses
  }
}
