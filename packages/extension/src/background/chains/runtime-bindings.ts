import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { ChainLifecycle } from '@/core/chains/contracts/lifecycle'
import type {
  resolveActiveEvmNetworkConfig,
  resolveEvmNetworkCatalog
} from '@/core/chains/evm-runtime-config'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import type { ChainRef } from '@/core/swap/rhea-swap-request'
import type { TransactionAccountScope } from '@/core/transactions/domain'
import type { handleEvmDAppNetworkRequest } from '../dapp/dapp-network'
import type { DAppSessionScope } from '../dapp/dapp-session-capabilities'
import type { RuntimeHandler, RuntimeHandlerMap } from '../messaging/types'

interface ApprovalController {
  cancelAllAwaitingApprovals(): Promise<number>
  cancelAwaitingApprovalsForScope(scope: TransactionAccountScope): Promise<number>
  cancelAwaitingApprovalsExceptScope(scope: TransactionAccountScope): Promise<number>
}

export interface RuntimeContext {
  settings: ChainEndpointSettings
  catalog: ReturnType<typeof resolveEvmNetworkCatalog>
  activeEvm: ReturnType<typeof resolveActiveEvmNetworkConfig>
  bitcoinRpcUrl: string | undefined
  userAssets: readonly AssetDefinitionInput[]
  updateSettings: Parameters<typeof handleEvmDAppNetworkRequest>[0]
}

export interface FamilyRuntime extends ChainLifecycle<
  RuntimeContext,
  Pick<RuntimeContext, 'catalog' | 'activeEvm'>,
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
  readonly supportsSwap?: (apiChainId: ChainRef, catalog: RuntimeContext['catalog']) => boolean
}
