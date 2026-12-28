import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { networkSwitchSolanaPending } from '../../bootstrap/context'
import { areSolanaOperationsEnabled } from '../../bootstrap/feature-flags'
import { backgroundState } from '../../bootstrap/runtime-state'
import { createBackgroundSolanaDAppHandler } from '../../dapp/solana/solana-dapp'
import { solanaTransferHandlers } from '../../messaging/handlers/transfers/solana'
import {
  createBackgroundNativeTransactionMonitor,
  SOLANA_TRANSACTION_MONITOR_ALARM
} from '../native/native-transaction-monitor'
import type { FamilyRuntime } from '../runtime-bindings'
import { createBackgroundSolanaTransferController } from './solana-transfer'

export const solanaRuntime: FamilyRuntime<'solana'> = {
  enabled: areSolanaOperationsEnabled(),
  handlers: solanaTransferHandlers,
  controller: () => backgroundState.solanaTransferController,
  invalidationOrder: 2,
  pending: { store: networkSwitchSolanaPending, label: CHAIN_FAMILY_POLICY.solana.label },
  supportsSwap: () => true,
  monitor: {
    phase: 'startup',
    alarm: SOLANA_TRANSACTION_MONITOR_ALARM,
    current: () => backgroundState.solanaTransactionMonitor,
    onError: error => console.warn('[Solana Transaction Monitor] Poll failed:', error),
    configure: () => {
      const controller = backgroundState.solanaTransferController
      backgroundState.solanaTransactionMonitor = controller
        ? createBackgroundNativeTransactionMonitor('solana', controller)
        : null
    }
  },
  mountBefore: 'swap',
  mount: ({ settings }) => {
    const controller = areSolanaOperationsEnabled()
      ? createBackgroundSolanaTransferController(backgroundState.intentsProtocolAssets, settings)
      : null
    backgroundState.solanaTransferController = controller
    return () => {
      backgroundState.solanaDAppHandler = controller
        ? createBackgroundSolanaDAppHandler(settings)
        : null
      const scope = controller
        ? resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
        : undefined
      return {
        solana: backgroundState.solanaDAppHandler,
        ...(scope && {
          solanaScope: { chainId: scope.chainId, chainName: scope.displayName, iconChain: 'solana' }
        })
      }
    }
  }
}
