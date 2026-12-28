import {
  evmNetworkAccess,
  evmNetworkAuthorizationSnapshot,
  getConnectionChainAuthorization,
  type AccountRef,
  type ConnectedDApp,
  type DAppManager
} from '@/core/dapp/dapp-manager'
import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'

type EvmNetworkMigrationManager = Pick<
  DAppManager,
  'getAllConnections' | 'getAuthorizationRevision' | 'getEvmNetworkState' | 'setEvmActiveChain'
>

export async function initializeEvmSiteNetworks(
  manager: EvmNetworkMigrationManager,
  fallbackChainId: string
): Promise<void> {
  const connections = await manager.getAllConnections()
  for (const connection of connections) {
    if (!connection.evmAuthorization) continue
    // A shared Account grant alone does not authorize the fallback network.
    if (!connection.chainAuthorizations?.some(item => item.chainId === fallbackChainId)) continue
    const revision = await manager.getAuthorizationRevision(connection.origin)
    if (await manager.getEvmNetworkState(connection.origin)) continue
    try {
      await manager.setEvmActiveChain(connection.origin, fallbackChainId, {
        approve: true,
        expectedActiveChainId: null,
        expectedRevision: revision
      })
    } catch (error) {
      if (
        (await manager.getAuthorizationRevision(connection.origin)) !== revision ||
        (await manager.getEvmNetworkState(connection.origin))
      )
        continue
      throw error
    }
  }
}

export interface EvmDAppNetworkActor {
  readonly walletId: string
  readonly accountId: string
  readonly chainIds: readonly string[]
}

export interface CurrentDAppEvmNetworkCatalogEntry {
  readonly chainId: string
  readonly displayName: string
  readonly iconChain: string
}

export interface CurrentDAppEvmNetworkReadInput {
  readonly connection: ConnectedDApp
  readonly sourceChainId: string
  readonly actor: EvmDAppNetworkActor | null
  readonly executionMode: DAppExecutionMode
  readonly networkMode: string
  readonly networkModeMatches: boolean
  readonly authorizationRevision: number
  readonly unlockEpoch: string | null
  readonly runtimeKey: string
  readonly catalog: readonly CurrentDAppEvmNetworkCatalogEntry[]
}

export function evmDAppNetworkActorAuthorized(
  actor: EvmDAppNetworkActor | null,
  accounts: readonly AccountRef[] | null | undefined
): actor is EvmDAppNetworkActor {
  return (
    !!actor &&
    !!accounts?.some(
      account => account.walletId === actor.walletId && account.accountId === actor.accountId
    )
  )
}

export function resolveCurrentDAppEvmNetworkState(
  input: CurrentDAppEvmNetworkReadInput
): CurrentDAppEvmNetworkState | null {
  const { connection } = input
  const grant = getConnectionChainAuthorization(
    connection,
    input.sourceChainId,
    input.executionMode
  )
  if (
    !evmDAppNetworkActorAuthorized(input.actor, grant?.accounts) ||
    !input.networkModeMatches ||
    !input.unlockEpoch ||
    !input.actor.chainIds.includes(input.sourceChainId)
  ) {
    return null
  }
  const actor = input.actor
  const options = input.catalog
    .filter(network => actor.chainIds.includes(network.chainId))
    .flatMap(({ chainId, displayName, iconChain }) => {
      const access = evmNetworkAccess(connection, chainId, actor)
      return access === 'unavailable'
        ? []
        : [{ chainId, displayName, iconChain, requiresApproval: access === 'request' }]
    })
  return {
    origin: connection.origin,
    activeChainId: input.sourceChainId,
    options,
    selectionContext: {
      origin: connection.origin,
      walletId: actor.walletId,
      accountId: actor.accountId,
      networkMode: input.networkMode,
      activeChainId: input.sourceChainId,
      authorizationRevision: input.authorizationRevision,
      authorizationSnapshot: evmNetworkAuthorizationSnapshot(connection),
      unlockEpoch: input.unlockEpoch,
      runtimeKey: JSON.stringify([input.runtimeKey, input.executionMode])
    }
  }
}

export interface CurrentDAppEvmNetworkSelectionContext {
  readonly origin: string
  readonly walletId: string
  readonly accountId: string
  readonly networkMode: string
  readonly activeChainId: string
  readonly authorizationRevision: number
  readonly authorizationSnapshot: string
  readonly unlockEpoch: string
  readonly runtimeKey: string
}

export interface CurrentDAppEvmNetworkState {
  readonly origin: string
  readonly activeChainId: string
  readonly options: readonly Readonly<{
    chainId: string
    displayName: string
    iconChain: string
    requiresApproval: boolean
  }>[]
  readonly selectionContext: CurrentDAppEvmNetworkSelectionContext
}

interface CurrentDAppEvmNetworkOptions {
  readonly read: () => Promise<CurrentDAppEvmNetworkState | null>
  readonly commit: (
    chainId: string,
    context: CurrentDAppEvmNetworkSelectionContext,
    validate: () => Promise<void>
  ) => Promise<void>
}

export class CurrentDAppEvmNetworkCoordinator {
  constructor(private readonly options: CurrentDAppEvmNetworkOptions) {}

  get(): Promise<CurrentDAppEvmNetworkState | null> {
    return this.options.read()
  }

  async set(
    chainId: string,
    context: CurrentDAppEvmNetworkSelectionContext
  ): Promise<CurrentDAppEvmNetworkState> {
    const validate = async () => {
      const current = await this.options.read()
      if (
        !current ||
        JSON.stringify(current.selectionContext) !== JSON.stringify(context) ||
        !current.options.some(option => option.chainId === chainId)
      ) {
        throw new Error('Site or wallet context changed. Select the network again.')
      }
    }
    await validate()
    if (chainId !== context.activeChainId) {
      await this.options.commit(chainId, context, validate)
    }
    const result = await this.options.read()
    if (!result || result.origin !== context.origin || result.activeChainId !== chainId) {
      throw new Error('Site or wallet context changed. Select the network again.')
    }
    return result
  }
}
