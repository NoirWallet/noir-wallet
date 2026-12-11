import { getZcashChainId } from '@/core/chains/registry'
import { resolveZcashBalanceRead, type ReadZcashBalance } from '@/core/chains/zcash/balance'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useAccountDataStore } from '@/store/account-data-store'
import { useWalletStore } from '@/store/wallet-store'

export const readActiveZcashBalance: ReadZcashBalance = ({ chainId, keyDomainId, accountId }) => {
  const wallet = useWalletStore.getState()
  if (
    wallet.currentNetwork !== DEFAULT_NETWORK ||
    chainId !== getZcashChainId(wallet.currentNetwork) ||
    wallet.currentWalletId !== keyDomainId ||
    wallet.currentAccountId !== accountId
  ) {
    return { status: 'loading', balance: null, updatedAt: 0 }
  }
  const data = useAccountDataStore.getState()
  return resolveZcashBalanceRead(
    data.getBalance(wallet.currentNetwork, keyDomainId, accountId),
    data.getWalletSyncState(wallet.currentNetwork, keyDomainId)
  )
}
