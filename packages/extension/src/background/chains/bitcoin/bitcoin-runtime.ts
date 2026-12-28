import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { formatLogError, logger } from '@/lib/logger'
import { useWalletStore } from '@/store/wallet-store'
import { networkSwitchBitcoinPending } from '../../bootstrap/context'
import { bitcoinFeatureRuntimePolicy } from '../../bootstrap/feature-flags'
import { backgroundState } from '../../bootstrap/runtime-state'
import { createBackgroundBitcoinDAppHandler } from '../../dapp/bitcoin/bitcoin-dapp'
import { bitcoinTransferHandlers } from '../../messaging/handlers/transfers/bitcoin'
import type { FamilyRuntime } from '../runtime-bindings'
import {
  BackgroundBitcoinTransactionMonitor,
  BITCOIN_TRANSACTION_MONITOR_ALARM
} from './bitcoin-transaction-monitor'
import {
  createBackgroundBitcoinTransferController,
  hasBackgroundBitcoinTransferCapability,
  reloadBackgroundBitcoinRuntime
} from './bitcoin-transfer'

export const bitcoinRuntime: FamilyRuntime<'bitcoin'> = {
  enabled: bitcoinFeatureRuntimePolicy.newOperationsEnabled,
  handlers: bitcoinTransferHandlers,
  controller: () => backgroundState.bitcoinTransferController,
  invalidationOrder: 3,
  pending: { store: networkSwitchBitcoinPending, label: CHAIN_FAMILY_POLICY.bitcoin.label },
  reload: ({ bitcoinRpcUrl }, cancel) => reloadBackgroundBitcoinRuntime(bitcoinRpcUrl, cancel),
  monitor: {
    phase: 'reload',
    alarm: BITCOIN_TRANSACTION_MONITOR_ALARM,
    current: () => backgroundState.bitcoinTransactionMonitor,
    onError: error => {
      const { currentWalletId, currentAccountId } = useWalletStore.getState()
      logger.warn(
        `Bitcoin transaction monitor failed: ${formatLogError(error)}`,
        currentWalletId ?? undefined,
        currentAccountId ?? undefined
      )
    },
    configure: ({ bitcoinRpcUrl }) => {
      backgroundState.bitcoinTransactionMonitor = new BackgroundBitcoinTransactionMonitor(
        bitcoinRpcUrl
      )
    }
  },
  mountBefore: 'swap',
  mount: ({ bitcoinRpcUrl }) => {
    backgroundState.bitcoinTransferController =
      bitcoinFeatureRuntimePolicy.newOperationsEnabled && hasBackgroundBitcoinTransferCapability()
        ? createBackgroundBitcoinTransferController()
        : null
    return () => {
      backgroundState.bitcoinDAppHandler = createBackgroundBitcoinDAppHandler(
        backgroundState.bitcoinTransferController,
        bitcoinRpcUrl
      )
      return {
        bitcoin: backgroundState.bitcoinDAppHandler,
        bitcoinEnabled: bitcoinFeatureRuntimePolicy.newOperationsEnabled
      }
    }
  }
}
