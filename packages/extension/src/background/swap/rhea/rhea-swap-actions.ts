import { createBackgroundBatchExecution } from './rhea-swap-batch'
import type { AccountContextInvalidation } from '@/core/accounts/account-context'
import { readBoundSwapBuild } from '../transfer-binding'
import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveSolanaRuntimeNetworkConfig } from '@/core/chains/solana/runtime-config'
import { createConfiguredSolanaRpcClient } from '@/infrastructure/chains/solana'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { createEvmMessageExecution } from '../../chains/evm/evm-signing'
import { createSolanaSigner } from '../../chains/native/native-signing'
import { SOLANA_TRANSACTION_MONITOR_ALARM } from '../../chains/native/native-transaction-monitor'
import { loadActiveSolanaTransferContext } from '../../chains/solana/solana-transfer'
import { createRheaOrderExecution, parsePendingOrder } from './rhea-swap-order'
import { ChromeSessionRheaSwapPendingStore } from './rhea-swap-pending-store'
import type { RheaSwapSessionCoordinator } from './rhea-swap-session-coordinator'
import { createTransactionExecution, parsePendingTransaction } from './rhea-swap-transaction'
import { RHEA_SWAP_TRANSACTION_MONITOR_ALARM } from './rhea-swap-transaction-monitor'

export function createRheaSwapActions(
  service: RheaSwapSessionCoordinator,
  settings: ChainEndpointSettings | undefined,
  enabled: { solana: boolean; near: boolean },
  refresh: Parameters<typeof createBackgroundBatchExecution>[2]
) {
  const storage = new IndexedDbStorageV2Repository()
  const repository = new IndexedDbTransactionRepository()
  const monitor = (alarm?: string) => async () => {
    await chrome.alarms.create(RHEA_SWAP_TRANSACTION_MONITOR_ALARM, { delayInMinutes: 0.1 })
    if (alarm) await chrome.alarms.create(alarm, { delayInMinutes: 0.1 })
  }
  const order = createRheaOrderExecution({
    service,
    repository,
    execution: createEvmMessageExecution(),
    pending: new ChromeSessionRheaSwapPendingStore('evm', parsePendingOrder),
    scheduleMonitoring: monitor()
  })
  function transactionAction() {
    const network = resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK, settings)
    const rpc = createConfiguredSolanaRpcClient({
      chainId: network.chainId,
      rpcUrl: network.rpcUrl
    })
    return createTransactionExecution({
      service,
      repository,
      rpc,
      signer: createSolanaSigner(rpc),
      pending: new ChromeSessionRheaSwapPendingStore('solana', parsePendingTransaction),
      loadContext: () => loadActiveSolanaTransferContext(storage, network.chainId),
      scheduleMonitoring: monitor(SOLANA_TRANSACTION_MONITOR_ALARM)
    })
  }
  const batch = enabled.near ? createBackgroundBatchExecution(service, settings, refresh) : null
  const actions = {
    'near-transaction-batch': batch && { kind: 'batch', execution: batch },
    'evm-signature': { kind: 'message', execution: order },
    'solana-transaction': enabled.solana && { kind: 'transaction', execution: transactionAction() }
  } as const
  const executions = Object.values(actions).flatMap(action => (action ? [action.execution] : []))
  const all = batch?.direct ? [...executions, batch.direct] : executions
  function requireBatch() {
    if (!batch) throw new Error('NEAR exchange is unavailable')
    return batch
  }
  function resolve(kind: string) {
    const action =
      Object.prototype.hasOwnProperty.call(actions, kind) && actions[kind as keyof typeof actions]
    if (!action) throw new Error('RHEA Swap execution is unavailable')
    return action
  }
  return {
    order,
    async readEstimate(message: Readonly<Record<string, unknown>>) {
      const execution = requireBatch()
      const sender = message.sender as string
      const handle = message.quoteHandle as string
      switch (message.type) {
        case 'READ_RHEA_SWAP_NEAR_NATIVE_HOLD':
          return { holdRaw: await execution.readNearDirectNativeHold(handle, sender) }
        case 'READ_RHEA_SWAP_NEAR_NETWORK_FEE':
          return { networkFeeRaw: await execution.readNearDirectNetworkFee(handle, sender) }
        case 'READ_NEAR_WRAP_EXCHANGE_SPENDABLE':
          return { spendableRaw: await execution.readDirectExchangeSpendable(sender, message.kind) }
        default:
          throw new Error('Unknown swap estimate')
      }
    },
    async exchange(input: unknown) {
      const { direct } = requireBatch()
      if (!direct) throw new Error('Direct exchange is unavailable')
      return {
        kind: 'exchange',
        review: await direct.prepare(
          'near-wrap:' + crypto.randomUUID(),
          input as Parameters<typeof direct.prepare>[1]
        )
      }
    },
    async hasSignedPending(handle: string) {
      return (await Promise.all(executions.map(item => item.hasSignedPending(handle)))).some(
        Boolean
      )
    },
    recoveries: all.map(execution => execution.recoverSigned),
    async invalidate(request?: AccountContextInvalidation) {
      await Promise.all(
        all.map(execution =>
          execution.invalidate(scope => {
            if (!request) return true
            const matches =
              request.scope.walletId === scope.keyDomainId &&
              request.scope.accountId === scope.accountId
            return request.mode === 'scope' ? matches : !matches
          })
        )
      )
    },
    async prepare(
      handle: string,
      binding: RheaSwapTransactionBinding,
      mode: unknown,
      options?: Readonly<{ stationPaysGas?: boolean; allowInactiveSender?: boolean }>
    ) {
      const { build } = await readBoundSwapBuild(service, binding)
      const action = resolve(build.execution.kind)
      return {
        kind: action.kind,
        review: await action.execution.prepare(handle, binding, mode, options)
      }
    },
    async readNearPendingFunding(handle: string) {
      return batch ? batch.readPendingFunding(handle) : null
    },
    async confirm(
      handle: string,
      fingerprint: string,
      validate: () => Promise<void>,
      options?: Readonly<{ stationPaysGas?: boolean }>
    ) {
      if (handle.startsWith('near-wrap:'))
        return requireBatch().direct.confirm(handle, fingerprint, { validate })
      const { execution } = await service.readPreparedBuild(handle, true)
      return resolve(execution.kind).execution.confirm(handle, fingerprint, {
        validate,
        ...(options?.stationPaysGas === true ? { stationPaysGas: true } : {})
      })
    },
    async cancel(handle: string) {
      if (handle.startsWith('near-wrap:')) return requireBatch().direct.cancel(handle)
      await Promise.all(executions.map(execution => execution.cancel(handle)))
    }
  }
}
