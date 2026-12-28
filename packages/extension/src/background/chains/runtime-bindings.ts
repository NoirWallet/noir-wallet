import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { ChainLifecycle } from '@/core/chains/contracts/lifecycle'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import type { ChainRef } from '@/core/swap/rhea-swap-request'
import type { TransactionAccountScope } from '@/core/transactions/domain'
import type { DAppSessionScope } from '../dapp/dapp-session-capabilities'
import type { RuntimeHandler, RuntimeHandlerMap } from '../messaging/types'

interface ApprovalController {
  clearPendingTransfers(): Promise<number>
  cancelAllAwaitingApprovals(): Promise<number>
  cancelAwaitingApprovalsForScope(scope: TransactionAccountScope): Promise<number>
  cancelAwaitingApprovalsExceptScope(scope: TransactionAccountScope): Promise<number>
}

export interface RuntimeContext {
  settings: ChainEndpointSettings
  userAssets: readonly AssetDefinitionInput[]
  updateSettings: (update: () => Promise<ChainEndpointSettings>) => Promise<ChainEndpointSettings>
}

export interface FamilyRuntime extends ChainLifecycle<
  RuntimeContext,
  ChainEndpointSettings,
  readonly DAppSessionScope[]
> {
  readonly enabled: boolean
  readonly handlers?: RuntimeHandlerMap
  readonly accountHandlers?: RuntimeHandlerMap
  readonly routeAccountMessage?: RuntimeHandler
  readonly controller?: () => ApprovalController | null
  readonly invalidationOrder?: number
  readonly pending?: {
    store: { list(): Promise<readonly { phase: string }[]> }
    label: string
  }
  readonly swapFilter?: (settings: ChainEndpointSettings) => (apiChainId: ChainRef) => boolean
  readonly accountNotifications?: {
    chainId: () => string
    notify: (origin?: string) => Promise<void> | undefined
  }
}
