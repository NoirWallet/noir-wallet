import { readAdapters } from '@/infrastructure/chains/readers'
import { useAccountDataStore } from '@/store/account-data-store'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types'
import { markWalletNeedsCatchUp } from '../../transactions/tx-sync'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'

export function createBackgroundZcashBalanceReader(network: Network) {
  return readAdapters.zcash.balance(
    network,
    scope => {
      const wallet = useWalletStore.getState()
      if (
        wallet.currentWalletId !== scope.keyDomainId ||
        wallet.currentAccountId !== scope.accountId ||
        wallet.currentNetwork !== network
      ) {
        return { balance: null, status: 'loading', updatedAt: 0 }
      }
      const accountData = useAccountDataStore.getState()
      const balance = accountData.getBalance(network, scope.keyDomainId, scope.accountId)
      const sync = accountData.getWalletSyncState(network, scope.keyDomainId)
      const updatedAt = sync.lastSyncTime ?? 0
      if (sync.syncReason === 'network_error') {
        return { balance, status: 'error', errorCode: 'network-unavailable', updatedAt }
      }
      if (sync.syncReason === 'sync_stall') {
        return { balance, status: 'error', errorCode: 'unknown', updatedAt }
      }
      if (sync.isSyncing || sync.lastSyncTime === null || balance === null) {
        return { balance, status: 'loading', updatedAt }
      }
      return { balance, status: 'ready', updatedAt }
    },
    async scope => {
      await markWalletNeedsCatchUp(scope.keyDomainId, scope.accountId)
      backgroundZcashWalletRuntime.requestSync()
    }
  )
}
