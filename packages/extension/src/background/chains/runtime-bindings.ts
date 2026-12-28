import type { AdapterFamily, CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { ChainLifecycle } from '@/core/chains/contracts/lifecycle'
import type {
  ReceiveTargetFamily,
  ReceiveTargetSelection
} from '@/core/chains/contracts/receive-target'
import type { TransferMessage } from '@/core/chains/transfer-messages'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import type { ChainRef } from '@/core/swap/rhea-swap-request'
import type { TransactionAccountScope } from '@/core/transactions/domain'
import type { ReceiveTargetSelector } from '../account/receive-target-selection'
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

type ReceiveBinding<Family extends AdapterFamily> = Family extends ReceiveTargetFamily
  ? { address: string } extends ReceiveTargetSelection<Family>
    ? { createReceiveTargetSelector?: () => ReceiveTargetSelector<Family> }
    : { createReceiveTargetSelector: () => ReceiveTargetSelector<Family> }
  : { createReceiveTargetSelector?: never }

type RuntimeRequirements<Family extends AdapterFamily> =
  (typeof CHAIN_FAMILY_POLICY)[Family] extends { multichainSend: true }
    ? Required<Pick<FamilyRuntime, 'controller' | 'pending' | 'monitor'>> & {
        readonly handlers: Record<TransferMessage<Family>, RuntimeHandler>
      }
    : 'fastRecheck' extends keyof (typeof CHAIN_FAMILY_POLICY)[Family]
      ? Required<Pick<FamilyRuntime, 'monitor'>>
      : unknown

export type RuntimeBindings = {
  [Family in AdapterFamily]?: FamilyRuntime & ReceiveBinding<Family> & RuntimeRequirements<Family>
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
