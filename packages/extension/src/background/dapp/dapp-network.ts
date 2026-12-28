import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { credentialSession } from '../wallet/credential-session'
import {
  connectionHasEvmAuthorization,
  evmNetworkAccess,
  evmNetworkAuthorizationSnapshot,
  getConnectionChainAuthorization,
  type AccountRef
} from '@/core/dapp/dapp-manager'
import { dappManager, getCurrentTabDAppForWallet } from './dapp-runtime'
import { dappHandler } from './dapp-handler'
import { dappApprovalMetadata, type DAppTabInfo } from './dapp-document'
import { evmDAppOperationStore } from './evm/evm-dapp-operation-store'
import { backgroundState } from '../bootstrap/runtime-state'
import { backgroundServices } from '../bootstrap/services'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import {
  chainEndpointSettingsCoordinator,
  evmDAppNetworkSwitchCoordinator
} from '../bootstrap/context'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { accountContextTransition } from '../account/account-context-transition'
import {
  CurrentDAppEvmNetworkCoordinator,
  evmDAppNetworkActorAuthorized,
  resolveCurrentDAppEvmNetworkState,
  type CurrentDAppEvmNetworkState,
  type EvmDAppNetworkActor
} from './wallet-dapp-evm-networks'
import {
  DAppExecutionModeTransitionCoordinator,
  type DAppExecutionMode,
  type DAppExecutionModeScope,
  type DAppExecutionModeState
} from '@/core/dapp/dapp-execution-mode'
import { dappExecutionModeCoordinator, dappExecutionModeRequestGate } from './dapp-execution-mode'
import {
  EVM_DAPP_RUNTIME_METHODS,
  Eip1193ProviderError,
  toEip1193ErrorShape,
  type EvmDAppRuntimeMethod,
  type ParsedEip1193ChainRequest
} from '@/core/dapp/eip1193'
import {
  BITCOIN_DAPP_RUNTIME_METHODS,
  BitcoinProviderError,
  toBitcoinProviderErrorShape
} from '@/core/dapp/bitcoin-provider'
import {
  NEAR_DAPP_RUNTIME_METHODS,
  SOLANA_DAPP_RUNTIME_METHODS,
  NativeTransferProviderError,
  toNativeTransferProviderErrorShape
} from '@/core/dapp/native-transfer-provider'
import {
  CAIP25_RUNTIME_METHODS,
  Caip25ProviderError,
  caip25SessionAllowsMethod
} from '@/core/dapp/caip25'
import { WORKBENCH_RUNTIME_METHODS, isWorkbenchRuntimeMethod } from '@/core/dapp/workbench'
import {
  SHIELD_DAPP_RUNTIME_METHODS,
  ShieldProviderError,
  toShieldProviderErrorShape
} from '@/core/dapp/shield-provider'
import type { ProviderChain } from '@/core/dapp/provider-events'
import { ZCASH_DAPP_RUNTIME_METHODS } from '@/lib/runtime-message-security'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import { handleDAppRequest, promptUnlock } from './dapp-entry'
import { handleDAppDisconnect } from '../wallet/session-transitions'
import {
  areNearOperationsEnabled,
  areSolanaOperationsEnabled,
  bitcoinFeatureRuntimePolicy,
  evmFeatureRuntimePolicy
} from '../bootstrap/feature-flags'
import { toCaip25ErrorShape } from './multichain-session-dapp-handler'
import { handleShieldDappChainRequest } from './shield/shield-runtime'

export async function readEvmDAppNetworkActor(): Promise<EvmDAppNetworkActor | null> {
  const active = await backgroundState.accountNetworksCoordinator.readActiveAccount()
  if (!active) return null
  return {
    walletId: active.reference.walletId,
    accountId: active.reference.accountId,
    chainIds: active.chainIds
  }
}

export async function readEvmDAppNetworkUnlockEpoch(
  walletId: string | null
): Promise<string | undefined> {
  if (!walletId) return undefined
  const binding = await credentialSession.getCredentialBinding(walletId).catch(() => null)
  if (binding) return binding.globalUnlockEpoch
  // Hardware key domains are absent from the software credential list.
  return (await credentialSession.getUnlockEpoch()) ?? undefined
}

async function readEvmDAppNetworkExecutionMode(
  actor: AccountRef | null
): Promise<DAppExecutionMode> {
  if (!actor) return 'main'
  const state = await dappExecutionModeCoordinator.read({
    network: DEFAULT_NETWORK,
    keyDomainId: actor.walletId,
    accountId: actor.accountId
  })
  return state.mode
}

export const currentDAppEvmNetworks = new CurrentDAppEvmNetworkCoordinator({
  read: async (): Promise<CurrentDAppEvmNetworkState | null> => {
    await rehydrateWalletStore()
    const dapp = await getCurrentTabDAppForWallet()
    if (!dapp || 'disconnectedBySite' in dapp) return null
    const networkState = await dappManager.getEvmNetworkState(dapp.origin)
    if (!networkState) return null
    const actor = await readEvmDAppNetworkActor()
    const sourceChainId = (await backgroundState.evmDAppOrigins.get(dapp.origin)).getCaip2ChainId()
    const catalog = resolveEvmNetworkCatalog(
      DEFAULT_NETWORK,
      await chainEndpointSettingsCoordinator.read()
    )
    return resolveCurrentDAppEvmNetworkState({
      connection: dapp,
      sourceChainId,
      actor,
      executionMode: await readEvmDAppNetworkExecutionMode(actor),
      networkMode: DEFAULT_NETWORK,
      networkModeMatches: useWalletStore.getState().currentNetwork === DEFAULT_NETWORK,
      authorizationRevision: await dappManager.getAuthorizationRevision(dapp.origin),
      unlockEpoch: await credentialSession.getUnlockEpoch(),
      runtimeKey: backgroundState.currentDAppEvmRuntimeGeneration,
      catalog
    })
  },
  commit: (chainId, context, validate) => commitEvmDAppActiveChain(chainId, context, true, validate)
})

export async function notifyEvmAccountsChanged(): Promise<void> {
  const connections = await dappManager.getAllConnections()
  await Promise.allSettled(
    connections.filter(connectionHasEvmAuthorization).map(async connection => {
      const handler = await backgroundState.evmDAppOrigins.get(connection.origin)
      await handler.notifyAccountsChanged(connection.origin)
    })
  )
}

export async function notifyEvmSiteChainChanged(
  origin: string,
  previousChainId: string
): Promise<void> {
  const handler = await backgroundState.evmDAppOrigins.get(origin)
  const chainId = handler.getCaip2ChainId()
  if (chainId === previousChainId) return
  await handler.notifyChainChanged(Number(parseChainId(chainId).reference), origin)
  await handler.notifyAccountsChanged(origin)
}

export async function requireActiveDAppExecutionModeScope(): Promise<DAppExecutionModeScope> {
  const account = await backgroundState.accountNetworksCoordinator.readActiveAccount()
  if (!account) throw new Error('No active wallet account')
  return Object.freeze({
    network: DEFAULT_NETWORK,
    keyDomainId: account.reference.walletId,
    accountId: account.reference.accountId
  })
}

export async function notifyDAppExecutionModeChanged(
  scope: DAppExecutionModeScope,
  state: DAppExecutionModeState
): Promise<void> {
  dappHandler.cancelPendingApprovalsForContext(scope.keyDomainId, scope.accountId, 'evm')
  dappHandler.cancelPendingApprovalsForContext(scope.keyDomainId, scope.accountId, 'near')
  void backgroundServices.multichainStartupReady
    .then(() => backgroundState.multichainRuntimeReady)
    .then(() =>
      accountContextTransition.runActiveOperation(async () => {
        const active = await requireActiveDAppExecutionModeScope()
        if (
          active.network !== scope.network ||
          active.keyDomainId !== scope.keyDomainId ||
          active.accountId !== scope.accountId ||
          (await dappExecutionModeCoordinator.read(scope)).mode !== state.mode
        ) {
          return
        }
        await Promise.allSettled([
          notifyEvmAccountsChanged(),
          backgroundState.nearDAppHandler?.notifyAccountsChanged(),
          backgroundState.multichainSessionDAppHandler?.notifyAllSessionsChanged({
            storedAuthorizationOnly: true
          })
        ])
      })
    )
    .catch(() => {})
}

export const dappExecutionModeTransitionCoordinator = new DAppExecutionModeTransitionCoordinator(
  dappExecutionModeCoordinator,
  {
    count: async scope => {
      const inMemory = dappHandler.countPendingApprovalsForContext(
        scope.keyDomainId,
        scope.accountId,
        'evm'
      )
      const nearPending = dappHandler.countPendingApprovalsForContext(
        scope.keyDomainId,
        scope.accountId,
        'near'
      )
      const persisted = await evmDAppOperationStore.listForScope(scope.keyDomainId, scope.accountId)
      return Math.max(inMemory, persisted.length) + nearPending
    },
    cancel: async scope => {
      const inMemory = dappHandler.cancelPendingApprovalsForContext(
        scope.keyDomainId,
        scope.accountId,
        'evm'
      )
      const nearCancelled = dappHandler.cancelPendingApprovalsForContext(
        scope.keyDomainId,
        scope.accountId,
        'near'
      )
      const persisted = await evmDAppOperationStore.listForScope(scope.keyDomainId, scope.accountId)
      for (const operation of persisted) {
        await backgroundState.evmTransferRouter?.rejectForScope(operation.transactionId, {
          keyDomainId: parseKeyDomainId(scope.keyDomainId),
          accountId: parseAccountId(scope.accountId)
        })
        await evmDAppOperationStore.delete(operation.transactionId)
      }
      return Math.max(inMemory, persisted.length) + nearCancelled
    }
  },
  notifyDAppExecutionModeChanged,
  dappExecutionModeRequestGate
)

type ChainProvider = Exclude<ProviderChain, 'multichain' | 'shield'>
type ProviderRequest<Method extends string = string> = {
  readonly method: Method
  readonly params?: readonly unknown[] | Readonly<Record<string, unknown>>
}
type ProviderError = string | { readonly code: number; readonly message: string }
type ScopedPermissionError = (message: string) => Error

interface ProviderBinding {
  readonly waitsForMultichain: boolean
  readonly releaseGate?: { readonly name: string; readonly enabled: () => boolean }
  readonly notifySessionChanges?: true
  readonly toError: (error: unknown) => ProviderError
  readonly dispatch: (
    request: ProviderRequest,
    origin: string,
    tabInfo: DAppTabInfo,
    expectedChainId?: string
  ) => Promise<unknown>
}

function bindProvider<Method extends string>(
  methods: readonly Method[],
  policy: Omit<ProviderBinding, 'dispatch'> & {
    readonly unsupported: (message: string) => Error
    readonly permission?: {
      readonly chainId: () => string
      readonly error: ScopedPermissionError
    }
  },
  dispatch: (
    request: ProviderRequest<NoInfer<Method>>,
    origin: string,
    tabInfo: DAppTabInfo,
    expectedChainId?: string
  ) => Promise<unknown>
): ProviderBinding {
  const allowed = new Map(methods.map(method => [method as string, method]))
  return {
    ...policy,
    async dispatch(request, origin, tabInfo, expectedChainId) {
      const method = allowed.get(request.method)
      if (method === undefined) throw policy.unsupported('Unsupported dApp method.')
      if (policy.permission) {
        await assertCaip25MethodPermission(
          policy.permission.chainId(),
          method,
          origin,
          policy.permission.error
        )
      }
      return dispatch({ ...request, method }, origin, tabInfo, expectedChainId)
    }
  }
}

function arrayRequest<Method extends string>({ method, params }: ProviderRequest<Method>) {
  return { method, ...(Array.isArray(params) ? { params } : {}) }
}

async function dispatchEvmRequest(
  request: ProviderRequest<EvmDAppRuntimeMethod>,
  origin: string,
  tabInfo: DAppTabInfo,
  expectedChainId?: string
): Promise<unknown> {
  const isConnect =
    request.method === 'eth_requestAccounts' || request.method === 'wallet_requestPermissions'
  const previousChainId = isConnect
    ? (await backgroundState.evmDAppOrigins.get(origin)).getCaip2ChainId()
    : null
  const result = await backgroundState.evmDAppOrigins.request(
    request,
    origin,
    tabInfo,
    async activeChainId => {
      if (expectedChainId && expectedChainId !== activeChainId) {
        throw new Eip1193ProviderError(4901, 'The site network changed. Review the request again.')
      }
      await assertCaip25MethodPermission(
        activeChainId,
        request.method,
        origin,
        message => new Eip1193ProviderError(4100, message)
      )
    }
  )
  if (previousChainId !== null) await notifyEvmSiteChainChanged(origin, previousChainId)
  if (request.method === 'wallet_revokePermissions')
    backgroundState.evmDAppOrigins.invalidate(origin)
  return result
}

const nativeTransferPolicy = {
  waitsForMultichain: true,
  notifySessionChanges: true,
  toError: toNativeTransferProviderErrorShape,
  unsupported: (message: string) => new NativeTransferProviderError(4200, message)
} as const

const providerBindings = {
  zcash: bindProvider(
    ZCASH_DAPP_RUNTIME_METHODS.filter(method => method !== 'zcash_exportViewingKey'),
    {
      waitsForMultichain: false,
      notifySessionChanges: true,
      toError: error => (error instanceof Error ? error.message : 'dApp request failed'),
      unsupported: message => new Error(message),
      permission: {
        chainId: () => getZcashChainId(DEFAULT_NETWORK),
        error: message => new Error(message)
      }
    },
    (request, origin, tabInfo) =>
      request.method === 'zcash_disconnect'
        ? handleDAppDisconnect(origin)
        : handleDAppRequest(request, origin, tabInfo)
  ),
  evm: bindProvider(
    EVM_DAPP_RUNTIME_METHODS,
    {
      waitsForMultichain: true,
      notifySessionChanges: true,
      toError: toEip1193ErrorShape,
      unsupported: message => new Eip1193ProviderError(4200, message),
      releaseGate: { name: 'EVM', enabled: () => evmFeatureRuntimePolicy.newOperationsEnabled }
    },
    dispatchEvmRequest
  ),
  bitcoin: bindProvider(
    BITCOIN_DAPP_RUNTIME_METHODS,
    {
      waitsForMultichain: true,
      notifySessionChanges: true,
      toError: toBitcoinProviderErrorShape,
      unsupported: message => new BitcoinProviderError(4200, message),
      releaseGate: {
        name: 'Bitcoin',
        enabled: () => bitcoinFeatureRuntimePolicy.newOperationsEnabled
      },
      permission: {
        chainId: () => getBitcoinChainId(DEFAULT_NETWORK),
        error: message => new BitcoinProviderError(4100, message)
      }
    },
    (request, origin, tabInfo) =>
      backgroundState.bitcoinDAppHandler.request(arrayRequest(request), origin, tabInfo)
  ),
  solana: bindProvider(
    SOLANA_DAPP_RUNTIME_METHODS,
    {
      ...nativeTransferPolicy,
      releaseGate: { name: 'Solana', enabled: areSolanaOperationsEnabled },
      permission: {
        chainId: () => resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK).chainId,
        error: message => new NativeTransferProviderError(4100, message)
      }
    },
    async (request, origin, tabInfo) => {
      const handler = backgroundState.solanaDAppHandler
      if (!handler) throw new Error('Solana dApp runtime is unavailable')
      return handler.request(arrayRequest(request), origin, tabInfo)
    }
  ),
  near: bindProvider(
    NEAR_DAPP_RUNTIME_METHODS,
    {
      ...nativeTransferPolicy,
      releaseGate: { name: 'NEAR', enabled: areNearOperationsEnabled },
      permission: {
        chainId: () => resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId,
        error: message => new NativeTransferProviderError(4100, message)
      }
    },
    async (request, origin, tabInfo) => {
      const handler = backgroundState.nearDAppHandler
      if (!handler) throw new Error('NEAR dApp runtime is unavailable')
      return handler.request(arrayRequest(request), origin, tabInfo)
    }
  ),
  multichain: bindProvider(
    [...CAIP25_RUNTIME_METHODS, ...WORKBENCH_RUNTIME_METHODS],
    {
      waitsForMultichain: true,
      toError: toCaip25ErrorShape,
      unsupported: message => new Caip25ProviderError(4200, message)
    },
    async (request, origin, tabInfo) => {
      const { method } = request
      if (isWorkbenchRuntimeMethod(method)) {
        const handler = backgroundState.workbenchDAppHandler
        if (!tabInfo.access?.allowWorkbench || !handler) {
          throw new Caip25ProviderError(
            4200,
            'The Noir workbench methods are unavailable in this wallet build.'
          )
        }
        return handler.request({ ...request, method }, origin)
      }
      const handler = backgroundState.multichainSessionDAppHandler
      if (!handler) throw new Error('Multichain session runtime is unavailable')
      const previousChainId =
        method === 'wallet_createSession'
          ? (await backgroundState.evmDAppOrigins.get(origin)).getCaip2ChainId()
          : null
      const result = await handler.request({ ...request, method }, origin, tabInfo)
      if (previousChainId !== null) await notifyEvmSiteChainChanged(origin, previousChainId)
      return result
    }
  ),
  shield: bindProvider(
    SHIELD_DAPP_RUNTIME_METHODS,
    {
      waitsForMultichain: false,
      toError: toShieldProviderErrorShape,
      unsupported: message => new ShieldProviderError(4200, message)
    },
    (request, origin, tabInfo) => {
      const { sourceDocument } = tabInfo
      return handleShieldDappChainRequest({
        checkDocument: sourceDocument?.check,
        method: request.method,
        params: request.params,
        origin,
        getCoordinator: () => backgroundState.confidentialFundingCoordinator,
        promptUnlock: () => promptUnlock({ sourceWindowId: tabInfo.windowId }),
        readActiveAccount: () => backgroundState.accountNetworksCoordinator.readActiveAccount(),
        requestExternalApproval: (approvalOrigin, action, summary, options) =>
          dappHandler.requestExternalApproval(approvalOrigin, action, summary, {
            ...options,
            sourceDocument
          })
      })
    }
  )
} satisfies Record<ProviderChain, ProviderBinding>

export function getDAppProviderBinding(chain: ProviderChain): ProviderBinding {
  if (!Object.prototype.hasOwnProperty.call(providerBindings, chain)) {
    throw new Error('Unsupported dApp provider.')
  }
  return providerBindings[chain]
}

export async function prepareDAppProvider(
  binding: ProviderBinding
): Promise<ProviderError | undefined> {
  if (binding.waitsForMultichain) {
    await backgroundServices.multichainStartupReady
    await backgroundState.multichainRuntimeReady
  }
  if (binding.releaseGate && !binding.releaseGate.enabled()) {
    return {
      code: 4200,
      message: `The ${binding.releaseGate.name} provider is unavailable in this wallet build.`
    }
  }
}

export async function dispatchDAppChainRequest(
  chain: ChainProvider,
  request: ProviderRequest,
  origin: string,
  tabInfo: DAppTabInfo,
  expectedChainId?: string
): Promise<unknown> {
  const binding = getDAppProviderBinding(chain)
  if (!binding.notifySessionChanges) throw new Error('Unsupported dApp session provider.')
  return binding.dispatch(request, origin, tabInfo, expectedChainId)
}

const CAIP25_CONNECTION_METHODS = new Set([
  'zcash_requestAccounts',
  'zcash_disconnect',
  'eth_requestAccounts',
  'wallet_requestPermissions',
  'wallet_revokePermissions',
  'wallet_switchEthereumChain',
  'wallet_addEthereumChain',
  'connect',
  'requestAccounts',
  'disconnect',
  'switchNetwork',
  'switchChain'
])

async function assertCaip25MethodPermission(
  chainId: string,
  method: string,
  origin: string,
  permissionError: ScopedPermissionError
): Promise<void> {
  if (CAIP25_CONNECTION_METHODS.has(method)) return
  const session = await dappManager.getCaip25Session(origin)
  const scope = session?.scopes.find(candidate => candidate.chainId === chainId)
  if (!scope || caip25SessionAllowsMethod(session, chainId, method)) return
  throw permissionError(`${method} is not authorized for CAIP-25 scope ${chainId}.`)
}

export async function handleEvmDAppNetworkRequest(
  updateChainEndpointSettings: (
    update: () => Promise<ChainEndpointSettings>
  ) => Promise<ChainEndpointSettings>,
  requested: ParsedEip1193ChainRequest,
  origin: string,
  action: 'switch' | 'add',
  tabInfo: DAppTabInfo
): Promise<void> {
  const runtime = await backgroundState.evmDAppOrigins.get(origin)
  const networkState = await dappManager.getEvmNetworkState(origin)
  const actor = await readEvmDAppNetworkActor()
  const accountIdentity = [
    actor?.walletId ?? null,
    actor?.accountId ?? null,
    useWalletStore.getState().currentNetwork
  ] as const
  const sourceChainId = runtime.getCaip2ChainId()
  let expectedRuntimeKey = backgroundState.multichainRuntimeKey
  let expectedRuntimeGeneration = backgroundState.currentDAppEvmRuntimeGeneration
  const authorizationRevision = await dappManager.getAuthorizationRevision(origin)
  const executionMode = await readEvmDAppNetworkExecutionMode(actor)
  const connection = await dappManager.getConnection(origin)
  const authorizationSnapshot = connection && evmNetworkAuthorizationSnapshot(connection)
  const grant =
    connection && getConnectionChainAuthorization(connection, sourceChainId, executionMode)
  const access =
    connection &&
    evmDAppNetworkActorAuthorized(actor, grant?.accounts) &&
    actor.chainIds.includes(sourceChainId)
      ? evmNetworkAccess(connection, `eip155:${requested.numericChainId}`, actor)
      : null
  if (action === 'switch' && !access) {
    throw new Eip1193ProviderError(
      4100,
      'Connect the current EVM account before switching networks.'
    )
  }
  if (action === 'switch' && access === 'unavailable') {
    throw new Eip1193ProviderError(4100, 'The selected network is not authorized for this account.')
  }
  const unlockEpoch = await readEvmDAppNetworkUnlockEpoch(actor?.walletId ?? null)
  const switchOnAdd = action === 'add' && !!unlockEpoch && !!access && access !== 'unavailable'
  const validateRequest = async (): Promise<void> => {
    await tabInfo.sourceDocument?.check()
    const currentActor = await readEvmDAppNetworkActor()
    const currentConnection = await dappManager.getConnection(origin)
    if (
      expectedRuntimeKey !== backgroundState.multichainRuntimeKey ||
      expectedRuntimeGeneration !== backgroundState.currentDAppEvmRuntimeGeneration ||
      ((switchOnAdd || action === 'switch') && !currentActor?.chainIds.includes(sourceChainId)) ||
      sourceChainId !== (await backgroundState.evmDAppOrigins.get(origin)).getCaip2ChainId() ||
      JSON.stringify(accountIdentity) !==
        JSON.stringify([
          currentActor?.walletId ?? null,
          currentActor?.accountId ?? null,
          useWalletStore.getState().currentNetwork
        ]) ||
      authorizationSnapshot !==
        (currentConnection && evmNetworkAuthorizationSnapshot(currentConnection)) ||
      executionMode !== (await readEvmDAppNetworkExecutionMode(currentActor)) ||
      unlockEpoch !== (await readEvmDAppNetworkUnlockEpoch(currentActor?.walletId ?? null)) ||
      authorizationRevision !== (await dappManager.getAuthorizationRevision(origin))
    ) {
      throw new Eip1193ProviderError(
        4001,
        'Wallet context changed. Review the network request again.'
      )
    }
  }
  await validateRequest()
  await evmDAppNetworkSwitchCoordinator.run(
    requested,
    origin,
    action,
    JSON.stringify([
      accountIdentity,
      sourceChainId,
      expectedRuntimeGeneration,
      authorizationRevision,
      authorizationSnapshot,
      executionMode,
      unlockEpoch,
      switchOnAdd
    ]),
    {
      switchOnAdd,
      readSettings: () => chainEndpointSettingsCoordinator.read(),
      isChainAuthorized: async () => access === 'approved',
      validateRequest,
      commitCustomNetwork: async network => {
        const saved = await updateChainEndpointSettings(async () => {
          await validateRequest()
          return chainEndpointSettingsCoordinator.saveCustomEvmNetwork(
            network,
            undefined,
            validateRequest
          )
        })
        expectedRuntimeKey = getChainEndpointRuntimeKey(saved)
        expectedRuntimeGeneration = backgroundState.currentDAppEvmRuntimeGeneration
      },
      commitActiveChain: (chainId, site, approvedByUser) => {
        if (!actor || !authorizationSnapshot || !access || access === 'unavailable') {
          throw new Eip1193ProviderError(
            4100,
            'The selected network is not authorized for this account.'
          )
        }
        return commitEvmDAppActiveChain(
          chainId,
          {
            origin: site,
            walletId: actor.walletId,
            accountId: actor.accountId,
            activeChainId: networkState?.activeChainId ?? null,
            authorizationRevision,
            authorizationSnapshot
          },
          approvedByUser,
          validateRequest,
          tabInfo
        )
      },
      requestApproval: async (approvalOrigin, approvalAction, data) => {
        await validateRequest()
        return dappHandler.requestExternalApproval(approvalOrigin, approvalAction, {
          ...data,
          executionMode,
          ...dappApprovalMetadata(tabInfo)
        })
      }
    }
  )
}

export function commitEvmDAppActiveChain(
  chainId: string,
  context: AccountRef & {
    readonly origin: string
    readonly activeChainId: string | null
    readonly authorizationRevision: number
    readonly authorizationSnapshot: string
  },
  approvedByUser: boolean,
  validateRequest: () => Promise<void>,
  tabInfo?: DAppTabInfo
): Promise<void> {
  return accountContextTransition.runActiveOperation(async () => {
    const { origin, walletId, accountId } = context
    const actor = await readEvmDAppNetworkActor()
    if (
      !actor?.chainIds.includes(chainId) ||
      actor.walletId !== walletId ||
      actor.accountId !== accountId
    ) {
      throw new Eip1193ProviderError(4100, 'The selected network is unavailable for this account.')
    }
    await validateRequest()
    await dappManager.setEvmActiveChain(origin, chainId, {
      approve: approvedByUser,
      account: { walletId, accountId },
      expectedAuthorizationSnapshot: context.authorizationSnapshot,
      expectedActiveChainId: context.activeChainId,
      expectedRevision: context.authorizationRevision
    })
    backgroundState.evmDAppOrigins.invalidate(origin)
    dappHandler.cancelPendingApprovals(origin, 'evm')
    const handler = await backgroundState.evmDAppOrigins.get(origin)
    await handler.notifyChainChanged(Number(parseChainId(chainId).reference), origin)
    await handler.notifyAccountsChanged(origin)
    await backgroundState.multichainSessionDAppHandler?.notifySessionChanged(origin, {
      request: tabInfo
    })
  })
}
