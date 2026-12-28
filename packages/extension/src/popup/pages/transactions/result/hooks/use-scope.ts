import { useAccountDataStore } from '@/store/account-data-store'
import { useSettingsStore } from '@/store/settings-store'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { resolveEffectiveActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import {
  buildResultActivityView,
  isResultTransactionInScope,
  resolveResultAccountKey,
  resolveResultTransactionId,
  resolveSnapshotRecoveryTarget,
  resolveSwapProgress,
  resolveZcashResultViewForData
} from '../utils/scope'

export function useScope() {
  const {
    data,
    returnPath,
    retry,
    clear,
    updateStep,
    updateSwapStatus,
    updateConfidentialFunding
  } = useTransactionResultStore()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const wallets = useWalletStore(state => state.wallets)
  const { activeAccount } = useActiveAccountNetworks()
  const effectiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const { model: resultPortfolio } = usePortfolioSnapshot(effectiveWalletId, effectiveAccountId, {
    enabled: data?.type === 'swap',
    autoRefresh: false
  })
  const endpointSettings = useSettingsStore(state => state.chainEndpointSettings)
  const resultAccountKey = resolveResultAccountKey(data)
  const resultTransactionId = resolveResultTransactionId(data)
  const resultTransaction = useAccountDataStore(state => {
    if (
      !isResultTransactionInScope({
        resultAccountKey,
        resultTransactionId,
        effectiveWalletId,
        effectiveAccountId,
        currentNetwork
      })
    )
      return undefined
    return state
      .getTransactions(resultAccountKey!)
      .find(tx => tx.id === resultTransactionId && tx.network === currentNetwork)
  })
  const resultActivityView = buildResultActivityView({
    resultTransaction,
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork,
    endpointSettings
  })
  const resultView = resolveZcashResultViewForData(data, resultTransaction)
  const resultStep = resultView?.step ?? 'idle'
  const swapProgress = resolveSwapProgress({ data, resultTransaction })
  const snapshotRecoveryTarget = resolveSnapshotRecoveryTarget({
    data,
    resultStep,
    resultAccountKey,
    resultTransactionId,
    resultTransaction,
    wallets,
    currentNetwork
  })
  const isSyncing = useAccountDataStore(state =>
    currentWalletId ? state.getWalletSyncState(currentNetwork, currentWalletId).isSyncing : false
  )

  return {
    data,
    returnPath,
    retry,
    clear,
    updateStep,
    updateSwapStatus,
    updateConfidentialFunding,
    currentNetwork,
    currentWalletId,
    currentAccountId,
    wallets,
    activeAccount,
    effectiveWalletId,
    effectiveAccountId,
    resultPortfolio,
    resultAccountKey,
    resultTransactionId,
    resultTransaction,
    resultActivityView,
    resultView,
    resultStep,
    snapshotRecoveryTarget,
    isSyncing,
    ...swapProgress
  }
}
