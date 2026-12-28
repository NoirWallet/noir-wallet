import type { EvmNetworkConfig } from '@/config/networks'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { BalanceReaderContext } from '@/infrastructure/chains/readers'
import { createConfiguredEvmRpcClient } from '@/infrastructure/chains/evm'
import { formatLogError, logger } from '@/lib/logger'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { createNearBalanceSource, createSolanaBalanceSource } from '@/services/balance/rpc-sources'
import { useAccountDataStore } from '@/store/account-data-store'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { useWalletStore } from '@/store/wallet-store'
import { accountIdentityReaders } from '../account/account-networks'
import { createBackgroundBitcoinPortfolioCoordinator } from '../chains/bitcoin/bitcoin-transfer'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { markWalletNeedsCatchUp } from '../transactions/tx-sync'

export function createPortfolioReaderContext(
  common: BalanceReaderContext['common'],
  evmNetworks: readonly EvmNetworkConfig[],
  endpointSettings: ChainEndpointSettings | undefined,
  nearPortfolioOptions: Parameters<typeof createNearBalanceSource>[2]
): BalanceReaderContext {
  return {
    common,
    network: DEFAULT_NETWORK,
    evmNetworks,
    evmRpc: config => createConfiguredEvmRpcClient(DEFAULT_NETWORK, config),
    identityReaders: accountIdentityReaders,
    bitcoin: () => ({
      portfolio: createBackgroundBitcoinPortfolioCoordinator(),
      onError: error => {
        const { currentWalletId, currentAccountId } = useWalletStore.getState()
        logger.warn(
          `Bitcoin portfolio refresh failed: ${formatLogError(error)}`,
          currentWalletId ?? undefined,
          currentAccountId ?? undefined
        )
      },
      onSettled: source => {
        if (source) void notifyBalanceChanged(source.chainAccount.scope, 'bitcoin')
      }
    }),
    sources: {
      solana: () => createSolanaBalanceSource(DEFAULT_NETWORK, endpointSettings),
      near: () => createNearBalanceSource(DEFAULT_NETWORK, endpointSettings, nearPortfolioOptions)
    },
    zcash: readZcashBalanceState,
    invalidateLocal: async scope => {
      await markWalletNeedsCatchUp(scope.keyDomainId, scope.accountId)
      backgroundZcashWalletRuntime.requestSync()
    }
  }
}

const readZcashBalanceState: BalanceReaderContext['zcash'] = scope => {
  const wallet = useWalletStore.getState()
  if (
    wallet.currentWalletId !== scope.keyDomainId ||
    wallet.currentAccountId !== scope.accountId ||
    wallet.currentNetwork !== DEFAULT_NETWORK
  ) {
    return { balance: null, status: 'loading', updatedAt: 0 }
  }
  const accountData = useAccountDataStore.getState()
  const balance = accountData.getBalance(DEFAULT_NETWORK, scope.keyDomainId, scope.accountId)
  const sync = accountData.getWalletSyncState(DEFAULT_NETWORK, scope.keyDomainId)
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
}
