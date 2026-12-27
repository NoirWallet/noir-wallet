import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { credentialLifecycle } from '../wallet/credential-lifecycle'
import { accountContextTransition } from './account-context-transition'
import type { WalletAccountContext } from '@/core/accounts/account-context'
import { networkSwitchFallback } from '@/store/wallet-network-projection'
import { isAccountProjected } from '@/core/wallet/account-network-selection'

async function commitSelection(
  target: WalletAccountContext,
  previous: WalletAccountContext | null
) {
  const { walletId, accountId } = target
  await backgroundZcashWalletRuntime.switchAccountAuthoritatively(walletId, accountId)
  try {
    return await credentialLifecycle.selectActiveAccount(walletId, accountId)
  } catch (error) {
    if (previous && (previous.walletId !== walletId || previous.accountId !== accountId)) {
      try {
        await backgroundZcashWalletRuntime.switchAccountAuthoritatively(
          previous.walletId,
          previous.accountId
        )
      } catch {
        throw new Error('Active Account selection failed and the V1 pointer rollback failed')
      }
    }
    throw error
  }
}

export async function selectProjectedAccountForNetworkSwitch() {
  const { wallets, currentWalletId, currentAccountId } = useWalletStore.getState()
  if (!currentWalletId || !currentAccountId) return
  const target = networkSwitchFallback(wallets, currentWalletId, currentAccountId)
  if (!target) return
  const previous = { walletId: currentWalletId, accountId: currentAccountId }
  await commitSelection(target, previous)
  return () => commitSelection(previous, target)
}

export async function switchActiveAccountPersistently(
  walletId: string,
  accountId: string,
  reuseScan = false
) {
  await rehydrateWalletStore()
  await backgroundZcashWalletRuntime.initialize()

  const target = Object.freeze({ walletId, accountId })
  let previous: WalletAccountContext | null = null
  return accountContextTransition.runAccountSwitch(target, {
    readCurrent: () => {
      const state = useWalletStore.getState()
      previous =
        state.currentWalletId && state.currentAccountId
          ? { walletId: state.currentWalletId, accountId: state.currentAccountId }
          : null
      return previous
    },
    validateTarget: () => {
      const wallet = useWalletStore.getState().getWallet(walletId)
      if (!wallet) throw new Error('Wallet not found')
      const account = wallet.accounts.find(item => item.id === accountId)
      if (!account) throw new Error('Account not found')
      if (!isAccountProjected(wallet, account)) {
        throw new Error('Connect this hardware wallet on the current network first.')
      }
    },
    commit: async () => {
      if (
        reuseScan &&
        (useWalletStore.getState().currentWalletId !== walletId ||
          (backgroundZcashWalletRuntime.isWalletSyncing(walletId) &&
            !backgroundZcashWalletRuntime.canSwitchDuringSync(walletId, accountId)))
      ) {
        throw new Error('Account switch was superseded. Please try again.')
      }
      return commitSelection(target, previous)
    }
  })
}
