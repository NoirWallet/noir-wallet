import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { credentialSession } from '../wallet/credential-session'
import { connectionHasEvmAuthorization } from '@/core/dapp/dapp-manager'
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
  type DAppExecutionModeScope,
  type DAppExecutionModeState
} from '@/core/dapp/dapp-execution-mode'
import { dappExecutionModeCoordinator, dappExecutionModeRequestGate } from './dapp-execution-mode'
import {
  Eip1193ProviderError,
  type EvmDAppRuntimeMethod,
  type ParsedEip1193ChainRequest
} from '@/core/dapp/eip1193'
import { BitcoinProviderError, type BitcoinDAppRuntimeMethod } from '@/core/dapp/bitcoin-provider'
import {
  NativeTransferProviderError,
  type NearDAppRuntimeMethod,
  type SolanaDAppRuntimeMethod
} from '@/core/dapp/native-transfer-provider'
import { caip25SessionAllowsMethod } from '@/core/dapp/caip25'
import {
  resolveNearRuntimeNetworkConfig,
  resolveSolanaRuntimeNetworkConfig
} from '@/core/chains/solana-near-runtime-config'
import { handleDAppRequest } from './dapp-entry'
import { handleDAppDisconnect } from '../wallet/session-transitions'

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

export const currentDAppEvmNetworks = new CurrentDAppEvmNetworkCoordinator({
  read: async (): Promise<CurrentDAppEvmNetworkState | null> => {
    await rehydrateWalletStore()
    const dapp = await getCurrentTabDAppForWallet()
    if (!dapp || 'disconnectedBySite' in dapp) return null
    const networkState = await dappManager.getEvmNetworkState(dapp.origin)
    if (!networkState) return null
    const actor = await readEvmDAppNetworkActor()
    const sourceChainId = (await backgroundState.evmDAppOrigins.get(dapp.origin)).getCaip2ChainId()
    const authorization = await dappManager.getChainAuthorization(dapp.origin, sourceChainId)
    const catalog = resolveEvmNetworkCatalog(
      DEFAULT_NETWORK,
      await chainEndpointSettingsCoordinator.read()
    )
    return resolveCurrentDAppEvmNetworkState({
      origin: dapp.origin,
      sourceChainId,
      actor,
      networkMode: DEFAULT_NETWORK,
      networkModeMatches: useWalletStore.getState().currentNetwork === DEFAULT_NETWORK,
      authorizedAccounts: authorization?.accounts ?? null,
      authorizationRevision: await dappManager.getAuthorizationRevision(dapp.origin),
      authorizationSnapshot: JSON.stringify(authorization),
      unlockEpoch: await credentialSession.getUnlockEpoch(),
      runtimeKey: backgroundState.currentDAppEvmRuntimeGeneration,
      catalog,
      caip25Scopes: dapp.caip25Session?.scopes ?? null
    })
  },
  commit: (chainId, context, validate) =>
    commitEvmDAppActiveChain(
      chainId,
      context.origin,
      true,
      context.activeChainId,
      context.authorizationRevision,
      validate,
      undefined
    )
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

export async function dispatchDAppChainRequest(
  chainId: 'zcash' | 'evm' | 'bitcoin' | 'solana' | 'near',
  request: {
    readonly method: string
    readonly params?: readonly unknown[] | Readonly<Record<string, unknown>>
  },
  origin: string,
  tabInfo: DAppTabInfo,
  expectedChainId?: string
): Promise<unknown> {
  if (chainId === 'evm') {
    const isConnect =
      request.method === 'eth_requestAccounts' || request.method === 'wallet_requestPermissions'
    const previousChainId = isConnect
      ? (await backgroundState.evmDAppOrigins.get(origin)).getCaip2ChainId()
      : null
    const result = await backgroundState.evmDAppOrigins.request(
      {
        method: request.method as EvmDAppRuntimeMethod,
        ...(request.params === undefined ? {} : { params: request.params })
      },
      origin,
      tabInfo,
      async activeChainId => {
        if (expectedChainId && expectedChainId !== activeChainId) {
          throw new Eip1193ProviderError(
            4901,
            'The site network changed. Review the request again.'
          )
        }
        await assertCaip25MethodPermission(chainId, request.method, origin, activeChainId)
      }
    )
    if (previousChainId !== null) await notifyEvmSiteChainChanged(origin, previousChainId)
    if (request.method === 'wallet_revokePermissions')
      backgroundState.evmDAppOrigins.invalidate(origin)
    return result
  }
  await assertCaip25MethodPermission(chainId, request.method, origin)
  const params = Array.isArray(request.params) ? request.params : undefined
  if (chainId === 'bitcoin') {
    return backgroundState.bitcoinDAppHandler.request(
      {
        method: request.method as BitcoinDAppRuntimeMethod,
        ...(params === undefined ? {} : { params })
      },
      origin,
      tabInfo
    )
  }
  if (chainId === 'solana') {
    if (!backgroundState.solanaDAppHandler) throw new Error('Solana dApp runtime is unavailable')
    return backgroundState.solanaDAppHandler.request(
      {
        method: request.method as SolanaDAppRuntimeMethod,
        ...(params === undefined ? {} : { params })
      },
      origin,
      tabInfo
    )
  }
  if (chainId === 'near') {
    if (!backgroundState.nearDAppHandler) throw new Error('NEAR dApp runtime is unavailable')
    return backgroundState.nearDAppHandler.request(
      {
        method: request.method as NearDAppRuntimeMethod,
        ...(params === undefined ? {} : { params })
      },
      origin,
      tabInfo
    )
  }
  return request.method === 'zcash_disconnect'
    ? handleDAppDisconnect(origin)
    : handleDAppRequest(request, origin, tabInfo)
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

export async function assertCaip25MethodPermission(
  family: 'zcash' | 'evm' | 'bitcoin' | 'solana' | 'near',
  method: string,
  origin: string,
  activeEvmChainId?: string
): Promise<void> {
  if (CAIP25_CONNECTION_METHODS.has(method)) return
  const chainId =
    family === 'zcash'
      ? getZcashChainId(DEFAULT_NETWORK)
      : family === 'evm'
        ? (activeEvmChainId ?? (await backgroundState.evmDAppOrigins.get(origin)).getCaip2ChainId())
        : family === 'bitcoin'
          ? getBitcoinChainId(DEFAULT_NETWORK)
          : family === 'solana'
            ? resolveSolanaRuntimeNetworkConfig(DEFAULT_NETWORK).chainId
            : resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId
  const session = await dappManager.getCaip25Session(origin)
  const scope = session?.scopes.find(candidate => candidate.chainId === chainId)
  if (!scope || caip25SessionAllowsMethod(session, chainId, method)) return
  const message = `${method} is not authorized for CAIP-25 scope ${chainId}.`
  if (family === 'evm') throw new Eip1193ProviderError(4100, message)
  if (family === 'bitcoin') throw new BitcoinProviderError(4100, message)
  if (family === 'solana' || family === 'near') {
    throw new NativeTransferProviderError(4100, message)
  }
  throw new Error(message)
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
  const grant = await dappManager.getChainAuthorization(origin, sourceChainId)
  const authorization = JSON.stringify(grant)
  const connected = evmDAppNetworkActorAuthorized(actor, grant?.accounts)
  if (action === 'switch' && !connected) {
    throw new Eip1193ProviderError(
      4100,
      'Connect the current EVM account before switching networks.'
    )
  }
  const unlockEpoch = await readEvmDAppNetworkUnlockEpoch(actor?.walletId ?? null)
  const switchOnAdd =
    action === 'add' &&
    connected &&
    !!unlockEpoch &&
    actor.chainIds.includes(sourceChainId) &&
    !(await dappManager.getCaip25Session(origin))
  const validateRequest = async (): Promise<void> => {
    await tabInfo.sourceDocument?.check()
    const currentActor = await readEvmDAppNetworkActor()
    if (
      expectedRuntimeKey !== backgroundState.multichainRuntimeKey ||
      expectedRuntimeGeneration !== backgroundState.currentDAppEvmRuntimeGeneration ||
      (switchOnAdd && !currentActor?.chainIds.includes(sourceChainId)) ||
      sourceChainId !== (await backgroundState.evmDAppOrigins.get(origin)).getCaip2ChainId() ||
      JSON.stringify(networkState) !==
        JSON.stringify(await dappManager.getEvmNetworkState(origin)) ||
      JSON.stringify(accountIdentity) !==
        JSON.stringify([
          currentActor?.walletId ?? null,
          currentActor?.accountId ?? null,
          useWalletStore.getState().currentNetwork
        ]) ||
      authorization !==
        JSON.stringify(await dappManager.getChainAuthorization(origin, sourceChainId)) ||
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
      authorization,
      unlockEpoch,
      switchOnAdd
    ]),
    {
      switchOnAdd,
      readSettings: () => chainEndpointSettingsCoordinator.read(),
      isChainAuthorized: async chainId => {
        const state = await dappManager.getEvmNetworkState(origin)
        return state?.approvedChainIds.includes(chainId) === true
      },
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
      commitActiveChain: (chainId, site, approvedByUser) =>
        commitEvmDAppActiveChain(
          chainId,
          site,
          approvedByUser,
          networkState?.activeChainId ?? null,
          authorizationRevision,
          validateRequest,
          tabInfo
        ),
      requestApproval: async (approvalOrigin, approvalAction, data) => {
        const executionMode = actor
          ? (
              await dappExecutionModeCoordinator.read({
                network: DEFAULT_NETWORK,
                keyDomainId: actor.walletId,
                accountId: actor.accountId
              })
            ).mode
          : 'main'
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
  origin: string,
  approvedByUser: boolean,
  expectedActiveChainId: string | null,
  expectedRevision: number,
  validateRequest: () => Promise<void>,
  tabInfo: DAppTabInfo | undefined
): Promise<void> {
  return accountContextTransition.runActiveOperation(async () => {
    await validateRequest()
    await dappManager.setEvmActiveChain(origin, chainId, {
      approve: approvedByUser,
      expectedActiveChainId,
      expectedRevision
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
