import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import {
  isAccountNetworkEnabled,
  supportsZcashViewingKeyExport
} from '@/core/wallet/account-network-selection'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import type { AccountData, WalletItem } from '@/types'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import type { MenuItemDescriptor } from './menu'

export type AccountRemovalPhase = 'idle' | 'confirming' | 'removing'
export type RetainedAccount = { wallet: WalletItem; account: AccountData }
export type DetailCapabilities = {
  readonly isHardwareWallet: boolean
  readonly hardwareVendor: string | null
  readonly isLedgerWallet: boolean
  readonly isCurrentAccount: boolean
  readonly zcashEnabled: boolean
  readonly showPrivateKey: boolean
  readonly derivationIndex: number | undefined
  readonly canExportViewingKey: boolean
}

export type FullDetailScope = {
  readonly kind: 'full'
  readonly walletId: string
  readonly accountId: string
  readonly accountName: string
  readonly wallet?: WalletItem
  readonly account?: AccountData
  readonly catalogAccount?: AccountNetworksView
  readonly retained: boolean
  readonly refresh: () => Promise<void>
  readonly capabilities: DetailCapabilities
  readonly menuItems: readonly MenuItemDescriptor[]
}

export type FallbackDetailScope = {
  readonly kind: 'fallback'
  readonly walletId: string | null
  readonly accountId: string | null
  readonly loading: boolean
  readonly account?: {
    readonly walletId: string
    readonly accountId: string
    readonly name: string
  }
}

export type DetailScope = FullDetailScope | FallbackDetailScope

export function resolveRetainedAccount(
  live: RetainedAccount | null,
  snapshot: RetainedAccount | null,
  walletId: string | null,
  accountId: string | null,
  removal: AccountRemovalPhase
): RetainedAccount | null {
  if (live) return live
  if (
    removal === 'removing' &&
    snapshot?.wallet.id === walletId &&
    snapshot.account.id === accountId
  ) {
    return snapshot
  }
  return null
}

export function resolveCatalogAccount(
  live: AccountNetworksView | undefined,
  snapshot: AccountNetworksView | undefined,
  walletId: string | null,
  accountId: string | null,
  removal: AccountRemovalPhase
): AccountNetworksView | undefined {
  if (live) return live
  if (
    removal === 'removing' &&
    snapshot?.walletId === walletId &&
    snapshot.accountId === accountId
  ) {
    return snapshot
  }
  return undefined
}

export function isFullCatalogAccount(account: AccountNetworksView | undefined): boolean {
  return account?.walletSource.kind === 'private-key' || account?.walletSource.kind === 'hardware'
}

export function resolveCapabilities(input: {
  readonly walletId: string
  readonly accountId: string
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
  readonly wallet?: WalletItem
  readonly account?: AccountData
  readonly catalogAccount?: AccountNetworksView
}): DetailCapabilities {
  const catalogHardware =
    input.catalogAccount?.walletSource.kind === 'hardware'
      ? input.catalogAccount.walletSource.hardware
      : null
  const isHardwareWallet =
    isZcashHardwareKeySource(input.wallet?.keySource) || catalogHardware != null
  const hardwareVendor =
    input.wallet?.keySource === 'ledger' || input.wallet?.keySource === 'keystone'
      ? input.wallet.keySource
      : (catalogHardware?.vendor ?? null)

  return {
    isHardwareWallet,
    hardwareVendor,
    isLedgerWallet: hardwareVendor === 'ledger',
    isCurrentAccount:
      input.walletId === input.currentWalletId && input.accountId === input.currentAccountId,
    zcashEnabled: Boolean(
      input.account && isAccountNetworkEnabled(input.account, DEFAULT_NETWORK, 'zcash')
    ),
    showPrivateKey: !isHardwareWallet,
    derivationIndex: input.account?.derivationIndex ?? input.catalogAccount?.accountIndex,
    canExportViewingKey: Boolean(
      input.wallet &&
      input.account &&
      supportsZcashViewingKeyExport(input.wallet, input.account, DEFAULT_NETWORK)
    )
  }
}
