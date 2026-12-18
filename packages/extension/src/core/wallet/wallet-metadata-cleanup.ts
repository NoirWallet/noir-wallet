import type { WalletItem } from '@/types'
import { firstProjectedAccount } from './account-network-selection'

export interface WalletMetadataState {
  readonly wallets: readonly WalletItem[]
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
  readonly accountDisplayNames: Readonly<Record<string, string>>
}

export interface WalletMetadataCleanupResult {
  readonly wallets: WalletItem[]
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
  readonly accountDisplayNames: Record<string, string>
}

export interface ActiveAccountPointer {
  readonly walletId: string
  readonly accountId: string
}

export function decideWalletRemoval(input: {
  readonly targetWalletId: string
  readonly retainedWalletIds: readonly string[]
  readonly snapshot: {
    readonly keyDomainIds: readonly string[]
    readonly accountKeyDomainIds: readonly string[]
  } | null
}): 'incremental' | 'wipe' {
  if (input.retainedWalletIds.some(walletId => walletId !== input.targetWalletId)) {
    return 'incremental'
  }
  if (input.snapshot === null) return 'wipe'
  const remainingKeyDomains = input.snapshot.keyDomainIds.filter(
    keyDomainId => keyDomainId !== input.targetWalletId
  )
  const remainingAccounts = input.snapshot.accountKeyDomainIds.filter(
    keyDomainId => keyDomainId !== input.targetWalletId
  )
  if (remainingKeyDomains.length > 0 && remainingAccounts.length > 0) return 'incremental'
  return 'wipe'
}

/**
 * The account that must become the Storage V2 active account after a removal.
 * Removal updates the V1 pointer with `firstProjectedAccount`, which skips a
 * cold wallet that is not usable on this network. The Storage V2 snapshot uses
 * a different fallback, so the UI reloads addresses against the wrong account
 * unless this pointer is persisted before the catalog refresh.
 */
export function activeAccountSelectionAfterRemoval(
  previous: Pick<WalletMetadataState, 'currentWalletId' | 'currentAccountId'>,
  current: Pick<WalletMetadataState, 'currentWalletId' | 'currentAccountId'>,
  retainedAccounts: readonly { readonly keyDomainId: string; readonly accountId: string }[]
): ActiveAccountPointer | null {
  if (!current.currentWalletId || !current.currentAccountId) return null
  if (
    current.currentWalletId === previous.currentWalletId &&
    current.currentAccountId === previous.currentAccountId
  ) {
    return null
  }
  const retained = retainedAccounts.some(
    account =>
      account.keyDomainId === current.currentWalletId &&
      account.accountId === current.currentAccountId
  )
  return retained
    ? { walletId: current.currentWalletId, accountId: current.currentAccountId }
    : null
}

export function removeWalletMetadata(
  state: WalletMetadataState,
  walletId: string
): WalletMetadataCleanupResult {
  const removed = state.wallets.find(wallet => wallet.id === walletId)
  const wallets = state.wallets.filter(wallet => wallet.id !== walletId)
  const accountDisplayNames = { ...state.accountDisplayNames }
  for (const account of removed?.accounts ?? []) {
    delete accountDisplayNames[`${walletId}_${account.id}`]
  }
  const removedActive = state.currentWalletId === walletId
  const next = removedActive ? firstProjectedAccount(wallets) : null

  return {
    wallets,
    accountDisplayNames,
    currentWalletId: removedActive ? (next?.walletId ?? null) : state.currentWalletId,
    currentAccountId: removedActive ? (next?.accountId ?? null) : state.currentAccountId
  }
}

export function removeAccountMetadata(
  state: WalletMetadataState,
  walletId: string,
  accountId: string
): WalletMetadataCleanupResult {
  const accountDisplayNames = { ...state.accountDisplayNames }
  delete accountDisplayNames[`${walletId}_${accountId}`]
  const wallets = state.wallets.map(wallet =>
    wallet.id === walletId
      ? {
          ...wallet,
          accounts: wallet.accounts.filter(account => account.id !== accountId)
        }
      : wallet
  )
  const remainingWallet = wallets.find(wallet => wallet.id === walletId)
  const currentAccountRemoved =
    state.currentWalletId === walletId && state.currentAccountId === accountId
  const next = currentAccountRemoved
    ? (firstProjectedAccount(remainingWallet ? [remainingWallet] : []) ??
      firstProjectedAccount(wallets))
    : null

  return {
    wallets,
    accountDisplayNames,
    currentWalletId: currentAccountRemoved ? (next?.walletId ?? null) : state.currentWalletId,
    currentAccountId: currentAccountRemoved ? (next?.accountId ?? null) : state.currentAccountId
  }
}
