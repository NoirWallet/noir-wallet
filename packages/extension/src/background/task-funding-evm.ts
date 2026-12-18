// EVM (BSC) task legs: what the Task Funding loop needs from the chain and from the leg's key.

import type { TaskPeaScope } from '@/core/accounts/task-pea'
import type { TaskFundingAsset } from '@/core/services/task-funding'
import type {
  EvmJsonRpcReader,
  TaskFundingEvmSummary,
  TaskFundingEvmTransaction
} from '@noir-wallet/bsc-trade'

export interface TaskFundingEvmPort extends EvmJsonRpcReader {
  // CAIP-2, such as eip155:56.
  readonly chainId: string
  nativeAsset(): TaskFundingAsset | null
  // Shield ZEC, which a task here can be funded from and returned to.
  shieldZecAsset(): TaskFundingAsset | null
  sign(
    input: Readonly<{
      scope: TaskPeaScope
      appId: string
      transaction: TaskFundingEvmTransaction
      check: (summary: TaskFundingEvmSummary) => void
    }>
  ): Promise<Readonly<{ signedTransaction: string; hash: string }>>
}
