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
