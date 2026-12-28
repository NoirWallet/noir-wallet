import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import { revealSettledSwapDestinationAsset } from '../../bootstrap/multichain-runtime'
import { backgroundState } from '../../bootstrap/runtime-state'
import { backgroundServices } from '../../bootstrap/services'
import { getZcashAccountScopes } from '../../bootstrap/startup'
import { backgroundZcashWalletRuntime } from '../../chains/zcash/zcash-wallet-runtime'
import { catchUpAfterOnChainTx, markWalletNeedsCatchUp } from '../../transactions/tx-sync'
import { recoverRheaWithdrawActivity } from './rhea-swap'
import { RheaSwapTransactionMonitor } from './rhea-swap-transaction-monitor'
import { prepareRheaSwapZcashDestinationCatchUp } from './rhea-swap-zcash-sync'

export function createRheaSwapTransactionMonitor(): RheaSwapTransactionMonitor | null {
  const rheaSwapSessions = backgroundServices.rheaSwapSessions
  if (!rheaSwapSessions) return null
  return new RheaSwapTransactionMonitor(rheaSwapSessions, {
    loadZcashAccountScopes: getZcashAccountScopes,
    recoverWithdrawActivity: recoverRheaWithdrawActivity,
    recheckEvmTransactions: async () => {
      await backgroundState.evmTransactionMonitor?.init()
    },
    revealDestinationAsset: revealSettledSwapDestinationAsset,
    prepareZcashDestinationCatchUp: scope =>
      prepareRheaSwapZcashDestinationCatchUp(scope, {
        getNetwork: () => backgroundZcashWalletRuntime.getNetwork(),
        accountExists: (walletId, accountId) =>
          Boolean(useWalletStore.getState().getAccount(walletId, accountId)),
        getActiveScope: () => {
          const state = useWalletStore.getState()
          return {
            network: state.currentNetwork,
            walletId: state.currentWalletId,
            accountId: state.currentAccountId
          }
        },
        markNeedsCatchUp: markWalletNeedsCatchUp,
        catchUp: catchUpAfterOnChainTx,
        onCatchUpError: console.error
      }),
    refreshPortfolio: async ({ scope, chainIds }) => {
      await backgroundServices.balanceStore.invalidate(
        { network: DEFAULT_NETWORK, ...scope },
        chainIds
      )
    }
  })
}
