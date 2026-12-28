import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { getSolanaNetworkConfig } from '@/config/networks'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { createConfiguredSolanaRpcClient } from '@/infrastructure/chains/solana'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { SolanaTransactionMonitor } from '@/services/chains/solana/solana-transaction-monitor'
import { getTrustedChainAdapter } from '../index'
import { networkSwitchSolanaPending } from '../../bootstrap/context'
import { areSolanaOperationsEnabled } from '../../bootstrap/feature-flags'
import { backgroundState } from '../../bootstrap/runtime-state'
import { dispatchDAppChainRequest } from '../../dapp/dapp-network'
import {
  createDAppSessionScope,
  SOLANA_SESSION_METHODS
} from '../../dapp/dapp-session-capabilities'
import { createBackgroundSolanaDAppHandler } from '../../dapp/solana/solana-dapp'
import { solanaTransferHandlers } from '../../messaging/handlers/transfers/solana'
import {
  createBackgroundNativeTransactionMonitor,
  SOLANA_TRANSACTION_MONITOR_ALARM
} from '../native/native-transaction-monitor'
import type { FamilyRuntime } from '../runtime-bindings'
import { createBackgroundSolanaTransferController } from './solana-transfer'

export const solanaRuntime: FamilyRuntime = {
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
      const { chainId, rpcUrl } = getSolanaNetworkConfig(
        DEFAULT_NETWORK === 'mainnet' ? 'mainnet' : 'devnet'
      )
      backgroundState.solanaTransactionMonitor = controller
        ? createBackgroundNativeTransactionMonitor({
            family: 'solana',
            chainId,
            alarm: SOLANA_TRANSACTION_MONITOR_ALARM,
            label: CHAIN_FAMILY_POLICY.solana.label,
            controller: getTrustedChainAdapter({
              family: 'solana',
              capability: 'recovery',
              scope: controller
            }).recovery,
            monitor: new SolanaTransactionMonitor({
              repository: new IndexedDbTransactionRepository(),
              chainId,
              rpc: createConfiguredSolanaRpcClient({ chainId, rpcUrl })
            })
          })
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
      const handler = controller ? createBackgroundSolanaDAppHandler(settings) : null
      backgroundState.solanaDAppHandler = handler
      if (!handler) return
      const scope = resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
      return [
        createDAppSessionScope(
          {
            family: 'solana',
            chainId: scope.chainId,
            chainName: scope.displayName,
            iconChain: 'solana',
            methods: SOLANA_SESSION_METHODS,
            invoke: dispatchDAppChainRequest.bind(null, 'solana')
          },
          handler
        )
      ]
    }
  }
}
