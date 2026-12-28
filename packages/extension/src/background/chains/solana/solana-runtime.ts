import { solanaState } from './runtime-state'
import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import {
  createConfiguredSolanaRpcClient,
  ChromeSessionSolanaPendingTransferStore
} from '@/infrastructure/chains/solana'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { SolanaTransactionMonitor } from '@/services/chains/solana/solana-transaction-monitor'
import { getTrustedChainAdapter } from '../index'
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
  controller: () => solanaState.controller,
  invalidationOrder: 2,
  pending: {
    store: new ChromeSessionSolanaPendingTransferStore(),
    label: CHAIN_FAMILY_POLICY.solana.label
  },
  swapFilter: () => () => true,
  accountNotifications: {
    chainId: () => resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK).chainId,
    notify: origin => solanaState.dapp?.notifyAccountsChanged(origin)
  },
  monitor: {
    phase: 'startup',
    fastRecheck: true,
    alarm: SOLANA_TRANSACTION_MONITOR_ALARM,
    current: () => solanaState.monitor,
    onError: error => console.warn('[Solana Transaction Monitor] Poll failed:', error)
  },
  mountBefore: 'swap',
  mount: ({ settings }) => {
    const enabled = areSolanaOperationsEnabled()
    const controller = createBackgroundSolanaTransferController(
      backgroundState.intentsProtocolAssets,
      settings
    )
    solanaState.controller = enabled ? controller : null
    const scope = resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
    const { chainId, rpcUrl } = scope
    solanaState.monitor = createBackgroundNativeTransactionMonitor({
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
    return () => {
      const handler = enabled ? createBackgroundSolanaDAppHandler(settings) : null
      solanaState.dapp = handler
      if (!handler) return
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
