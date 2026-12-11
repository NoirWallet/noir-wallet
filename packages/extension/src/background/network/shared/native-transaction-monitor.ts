import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import { createConfiguredNearRpcClient, NearTransactionMonitor } from '@/infrastructure/chains/near'
import {
  createConfiguredSolanaRpcClient,
  SolanaTransactionMonitor
} from '@/infrastructure/chains/solana'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  NEAR_TRANSACTION_MONITOR_ALARM,
  SOLANA_TRANSACTION_MONITOR_ALARM
} from '@/core/transactions/monitor-alarms'
import type { NativeTransferRecoveryResult } from '@/background/network/shared/native-transfer-controller'
import { loadTransactionMonitorScopes } from './transaction-monitor-scopes'
const POLL_DELAY_MINUTES = 0.5

function createMonitorAdapter(family: 'near' | 'solana', endpointSettings?: unknown) {
  const repository = new IndexedDbTransactionRepository()
  if (family === 'near') {
    const { chainId, rpcUrl } = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
    return {
      chainId,
      alarm: NEAR_TRANSACTION_MONITOR_ALARM,
      label: 'NEAR',
      monitor: new NearTransactionMonitor({
        repository,
        chainId,
        rpc: createConfiguredNearRpcClient({ chainId, rpcUrl })
      })
    }
  }

  const { chainId, rpcUrl } = resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, endpointSettings)
  return {
    chainId,
    alarm: SOLANA_TRANSACTION_MONITOR_ALARM,
    label: 'Solana',
    monitor: new SolanaTransactionMonitor({
      repository,
      chainId,
      rpc: createConfiguredSolanaRpcClient({ chainId, rpcUrl })
    })
  }
}

export function createBackgroundNativeTransactionMonitor(
  family: 'near' | 'solana',
  controller: { recoverSignedTransfers(): Promise<NativeTransferRecoveryResult> },
  endpointSettings?: unknown
) {
  const storageRepository = new IndexedDbStorageV2Repository()
  const { chainId, alarm, label, monitor } = createMonitorAdapter(family, endpointSettings)

  async function poll() {
    const recovery = await controller.recoverSignedTransfers()
    const scopes = await loadTransactionMonitorScopes(storageRepository, { chainId, family })
    const result = await monitor.poll(scopes)
    const errors = recovery.errors + result.errors
    if (errors > 0) console.warn(`[${label} Transaction Monitor] ${errors} observation(s) failed`)
    if (recovery.pending > 0 || result.checked > 0 || errors > 0) {
      await chrome.alarms.create(alarm, { delayInMinutes: POLL_DELAY_MINUTES })
    } else {
      await chrome.alarms.clear(alarm)
    }
    return Object.freeze({
      checked: result.checked + recovery.attempted,
      applied: result.applied + recovery.broadcast,
      unchanged: result.unchanged + recovery.pending,
      errors
    })
  }

  return { init: poll, handleAlarm: poll }
}
