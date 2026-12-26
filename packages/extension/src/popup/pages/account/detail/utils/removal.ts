import type { WalletItem } from '@/types'
import type { AccountNetworksCatalogView } from '@/services/account/account-networks-client'

export type RemovalConfirmDraft = {
  readonly titleKey: 'account.removeWallet' | 'account.removeAccount'
  readonly message:
    | { readonly type: 'hardware'; readonly name: string; readonly appendLastWalletNotice: boolean }
    | { readonly type: 'account'; readonly name: string }
    | { readonly type: 'imported'; readonly name: string; readonly appendLastWalletNotice: boolean }
  readonly catalogAccountIds: readonly string[]
  readonly removesWallet: boolean
}

export function removesEntireWallet(wallet: WalletItem | undefined): boolean {
  return !wallet || wallet.accounts.length === 1
}

export function requiresBackupVerification(
  wallet: WalletItem | undefined,
  isHardwareWallet: boolean
): boolean {
  return Boolean(wallet && !isHardwareWallet)
}

export function readWalletRemovalInventory(input: {
  readonly catalog: AccountNetworksCatalogView | null
  readonly walletId: string
  readonly accountId: string
}):
  | {
      readonly ok: true
      readonly accountIds: readonly string[]
      readonly catalogWalletName: string
      readonly removesLastWallet: boolean
    }
  | { readonly ok: false } {
  const currentCatalogAccount = input.catalog?.accounts.find(
    item => item.walletId === input.walletId && item.accountId === input.accountId
  )
  const walletCatalogAccountIds = (input.catalog?.accounts ?? [])
    .filter(item => item.walletId === input.walletId)
    .map(item => item.accountId)
  if (
    !input.catalog ||
    !currentCatalogAccount ||
    walletCatalogAccountIds.length === 0 ||
    !walletCatalogAccountIds.some(id => id === input.accountId)
  ) {
    return { ok: false }
  }
  return {
    ok: true,
    accountIds: Object.freeze(walletCatalogAccountIds),
    catalogWalletName: currentCatalogAccount.walletDisplayName,
    removesLastWallet: !input.catalog.accounts.some(item => item.walletId !== input.walletId)
  }
}

export function buildRemovalConfirmDraft(input: {
  readonly wallet?: WalletItem
  readonly isHardwareWallet: boolean
  readonly accountName: string
  readonly catalogWalletName: string
  readonly catalogRemovesLastWallet: boolean
  readonly accountId: string
  readonly accountIds: readonly string[] | null
  readonly removesWallet: boolean
}): RemovalConfirmDraft {
  const catalogHardwareRemoval = !input.wallet && input.isHardwareWallet
  const removalName = catalogHardwareRemoval ? input.catalogWalletName : input.accountName
  return {
    titleKey: input.removesWallet ? 'account.removeWallet' : 'account.removeAccount',
    message: input.wallet
      ? input.removesWallet
        ? {
            type: 'hardware',
            name: input.wallet.name,
            appendLastWalletNotice: input.catalogRemovesLastWallet
          }
        : { type: 'account', name: input.accountName }
      : catalogHardwareRemoval
        ? {
            type: 'hardware',
            name: removalName,
            appendLastWalletNotice: input.catalogRemovesLastWallet
          }
        : {
            type: 'imported',
            name: input.accountName,
            appendLastWalletNotice: input.catalogRemovesLastWallet
          },
    catalogAccountIds: input.accountIds ?? [input.accountId],
    removesWallet: input.removesWallet
  }
}

export function resolveRemovalExitPath(
  hasRetainedWallet: boolean,
  hasNativeWallet: boolean
): '/onboarding' | '/account-list' {
  return !hasRetainedWallet && !hasNativeWallet ? '/onboarding' : '/account-list'
}
