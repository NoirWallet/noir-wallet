import type { EvmNetworkConfig } from '@/config/networks'
import { SOLANA_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import { connectionAuthorizesAccountForWalletStatus, dappManager } from '@/core/dapp/dapp-manager'
import { isShieldUnlockRetryError } from '@/core/dapp/shield-provider'
import type { SwapToken } from '@/core/services/intents-api'
import type { CreateExternalShieldDepositInput } from '@/core/services/confidential-funding'
import { ExternalShieldDepositError } from '@/core/services/confidential-funding/confidential-external-deposit'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { mergeShieldedReceiveAddressHistory } from '@/core/wallet/shielded-address-history'
import { getBonsaiReceiveAddress, type ZcashReceiverLookup } from '@/core/zcash/account-addresses'
import { isBonsaiEnabled } from '@/infrastructure/chains/rpc-endpoints'
import { logger } from '@/lib/logger'
import { ConfidentialFundingApiError } from '@/services/confidential/confidential-http'
import { shieldDepositErrorMessage } from '@/services/confidential/shield-receive'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { accountContextTransition } from './account-context-transition'
import type { BalanceStore } from '@/store/balance/background'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { createBackgroundConfidentialFundingCoordinator } from './confidential-funding'
import type {
  ConfidentialFundingCoordinator,
  PrepareConfidentialFundingInput
} from './confidential-funding-coordinator'
import { getConfidentialFundingMessageHandler } from './confidential-funding-messages'
import type { ChromeConfidentialFundingStore } from './confidential-funding-store'
import { credentialSession } from './credential-session'
import {
  handleShieldDAppRequest,
  resolveShieldDappScope,
  type ShieldDepositApproval
} from './shield-dapp-handler'
import {
  broadcastShieldZcashDeposit,
  quoteShieldZcashDeposit
} from './shield-zcash-deposit-broadcast'
import type { transactionMonitor } from './transaction-monitor'

export function createBackgroundShieldFundingRuntime(deps: {
  readonly evmNetworks: readonly EvmNetworkConfig[]
  readonly customEvmNetworks: readonly EvmNetworkConfig[]
  readonly userEvmAssets: readonly AssetDefinitionInput[]
  readonly protocolAssets: readonly AssetDefinitionInput[]
  readonly protocolTokens: readonly SwapToken[]
  readonly endpointSettings: ChainEndpointSettings
  readonly store: ChromeConfidentialFundingStore
  readonly zcashReceivers: ZcashReceiverLookup
  readonly balanceStore: Pick<BalanceStore, 'invalidate' | 'isActiveAccount'>
}): ConfidentialFundingCoordinator | null {
  return createBackgroundConfidentialFundingCoordinator(
    deps.evmNetworks,
    deps.customEvmNetworks,
    deps.userEvmAssets,
    deps.protocolAssets,
    deps.protocolTokens,
    deps.endpointSettings,
    async target => {
      if (target.balanceUpdated) {
        if (await deps.balanceStore.isActiveAccount(target))
          await notifyBalanceChanged(target, 'confidential')
        return
      }
      await deps.balanceStore.invalidate(
        {
          network: DEFAULT_NETWORK,
          keyDomainId: target.keyDomainId,
          accountId: target.accountId
        },
        target.chainIds,
        { domain: target.domain ?? 'chain' }
      )
    },
    deps.store,
    {
      quoteZcashShieldDeposit: quoteShieldZcashDeposit,
      broadcastZcashShieldDeposit: broadcastShieldZcashDeposit,
      getNativeZecActiveAccount: () => {
        const state = useWalletStore.getState()
        const walletId = state.currentWalletId
        const accountId = state.currentAccountId
        const network = state.currentNetwork
        const account = walletId && accountId ? state.getAccount(walletId, accountId) : undefined
        const zcashAccount =
          account && isAccountNetworkEnabled(account, network, 'zcash') ? account : undefined
        const addresses = zcashAccount?.addresses
        const bonsaiReceiveAddress =
          walletId && zcashAccount && isBonsaiEnabled(network)
            ? getBonsaiReceiveAddress(state.getWallet(walletId), accountId, network)
            : undefined
        const history = mergeShieldedReceiveAddressHistory(
          zcashAccount?.networkShieldedReceiveAddressHistory?.[network]
        )
        return {
          network,
          walletId,
          accountId,
          refundAddresses: [
            addresses?.transparent,
            addresses?.shielded,
            addresses?.fullUnified
          ].filter((address): address is string => Boolean(address)),
          bonsaiReceiveAddress,
          ownsBonsaiReceiver: (address: string) =>
            Boolean(bonsaiReceiveAddress) &&
            !!walletId &&
            !!accountId &&
            deps.zcashReceivers.ownsBonsaiReceiver({ walletId, accountId, address }),
          shieldedRefundAddressHistory: history.flatMap(({ shielded, fullUnified }) => [
            shielded,
            fullUnified
          ])
        }
      }
    },
    { solanaShield: __ENABLED_CHAIN_FEATURE_FLAGS__.includes(SOLANA_CHAIN_FEATURE_FLAG) }
  )
}

export function attachShieldFundingRuntime(
  coordinator: ConfidentialFundingCoordinator | null,
  options: {
    readonly transactionMonitor: Pick<typeof transactionMonitor, 'setConfidentialBalanceRefresher'>
    readonly resumeRecovery: boolean
  }
): void {
  options.transactionMonitor.setConfidentialBalanceRefresher(
    coordinator
      ? scope =>
          coordinator.refreshBalances(
            {
              network: DEFAULT_NETWORK,
              keyDomainId: scope.walletId,
              accountId: scope.accountId
            },
            false
          )
      : undefined
  )
  if (options.resumeRecovery) {
    void coordinator?.resumeAll().catch(error => {
      console.warn(
        '[Confidential Funding] Startup recovery failed:',
        error instanceof Error ? error.name : 'UnknownError'
      )
    })
  }
}

export async function handleShieldDappChainRequest(input: {
  readonly checkDocument?: () => Promise<void>
  readonly method: string
  readonly params: unknown
  readonly origin: string
  readonly getCoordinator: () => ConfidentialFundingCoordinator | null
  readonly promptUnlock: () => Promise<void>
  readonly readActiveAccount: () => Promise<Readonly<{
    reference: Readonly<{ walletId: string; accountId: string }>
  }> | null>
  readonly requestExternalApproval: (
    origin: string,
    action: string,
    summary: Readonly<Record<string, string>>,
    options?: { readonly shieldDeposit?: ShieldDepositApproval }
  ) => Promise<Readonly<{ approved: boolean }>>
}): Promise<unknown> {
  if (!(await credentialSession.hasUnlockSession())) await input.promptUnlock()
  await rehydrateWalletStore()
  const readShieldScope = async () => {
    const wallet = useWalletStore.getState()
    if (wallet.currentNetwork !== DEFAULT_NETWORK) return null
    const active = await input.readActiveAccount()
    return resolveShieldDappScope({
      network: wallet.currentNetwork,
      activeAccount: active
        ? {
            walletId: active.reference.walletId,
            accountId: active.reference.accountId
          }
        : null,
      retainedWalletId: wallet.currentWalletId,
      retainedAccountId: wallet.currentAccountId
    })
  }
  // Signing acquires this same account-context lock. Holding it around
  // the handler deadlocks the first Shield session and drops the dApp response.
  const requestShield = async () => {
    let authorizationRevision: number | undefined
    return handleShieldDAppRequest({
      method: input.method,
      params: input.params,
      coordinator: input.getCoordinator(),
      origin: input.origin,
      scope: await readShieldScope(),
      readScope: readShieldScope,
      walletConnected: async (origin, scope) => {
        await input.checkDocument?.()
        const revision =
          input.method === 'shield_receive' ||
          input.method === 'shield_transfer' ||
          input.method === 'shield_approveFourMeme' ||
          input.method === 'shield_signFourMemeMessage' ||
          input.method === 'shield_executeFourMemeMcaFunding' ||
          input.method === 'shield_setFourMemeStatus' ||
          input.method === 'shield_getFourMemePayer' ||
          input.method === 'shield_getFourMemeMcaFunding' ||
          input.method === 'shield_quoteFourMemeMcaSetup' ||
          input.method === 'shield_getFourMemeMcaSetupStatus'
            ? await dappManager.getAuthorizationRevision(origin)
            : undefined
        if (authorizationRevision !== undefined && authorizationRevision !== revision) return false
        const connection = await dappManager.getConnection(origin)
        if (!connection || connection.origin !== origin) return false
        const authorized = connectionAuthorizesAccountForWalletStatus(connection, {
          walletId: scope.keyDomainId,
          accountId: scope.accountId
        })
        if (authorized) authorizationRevision = revision
        return authorized
      },
      requestApproval: async (action, summary, options) => {
        const decision = await input.requestExternalApproval(input.origin, action, summary, options)
        return decision.approved
      }
    })
  }
  try {
    return await requestShield()
  } catch (error) {
    if (!isShieldUnlockRetryError(error)) throw error
    await input.promptUnlock()
    await rehydrateWalletStore()
    return await requestShield()
  }
}

/**
 * Routes confidential funding runtime messages. Returns false when the message
 * type is not owned by confidential funding so the caller keeps dispatching.
 */
export function routeConfidentialFundingMessage(
  message: Readonly<Record<string, unknown>> & { readonly type: string },
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
  deps: {
    readonly getCoordinator: () => ConfidentialFundingCoordinator | null
    readonly refreshIntentsProtocolAssets: (force: boolean) => Promise<void>
  }
): boolean {
  const handler = getConfidentialFundingMessageHandler(message.type)
  if (!handler) return false
  if (
    (message.type === 'PREPARE_NATIVE_ZEC_INTENTS_SWAP' ||
      message.type === 'GET_NATIVE_ZEC_INTENTS_SWAP' ||
      message.type === 'GET_NATIVE_ZEC_INTENTS_SWAP_STATUS' ||
      message.type === 'CANCEL_NATIVE_ZEC_INTENTS_SWAP') &&
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page'
  ) {
    sendResponse({ error: 'Unauthorized native ZEC Intents Swap request' })
    return true
  }
  const coordinator = deps.getCoordinator()
  if (!coordinator) {
    sendResponse({ error: 'Confidential funding is unavailable in this network' })
    return true
  }
  if (
    message.type === 'CHECK_CONFIDENTIAL_FUNDING_SUBMISSION' &&
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page'
  ) {
    sendResponse({ error: 'Unauthorized confidential funding request' })
    return true
  }
  const operation = Promise.resolve().then(async () => {
    if (
      message.type === 'CREATE_EXTERNAL_SHIELD_DEPOSIT' &&
      !coordinator.hasExternalDepositAsset(
        (message.request as CreateExternalShieldDepositInput).source
      )
    ) {
      // The receive page can refresh its catalog after this runtime was constructed.
      await deps.refreshIntentsProtocolAssets(true)
    }
    if (
      (message.type === 'PREVIEW_CONFIDENTIAL_FUNDING' ||
        message.type === 'PREPARE_CONFIDENTIAL_FUNDING') &&
      !coordinator.hasCurrentFundingAssets(message.request as PrepareConfidentialFundingInput)
    ) {
      await deps.refreshIntentsProtocolAssets(true)
    }
    const currentCoordinator = deps.getCoordinator()
    if (!currentCoordinator) throw new Error('Confidential funding is unavailable in this network')
    return handler(
      {
        coordinator: currentCoordinator,
        accountContextTransition
      },
      message as never
    )
  })
  void operation
    .then(result => sendResponse({ result }))
    .catch(error => {
      if (!(error instanceof ConfidentialFundingApiError))
        logger.error(`[Confidential Funding] ${message.type} failed`, undefined, undefined, error)
      if (error instanceof ExternalShieldDepositError) {
        return sendResponse({
          error: shieldDepositErrorMessage(error, message.request),
          depositStage: error.stage
        })
      }
      sendResponse({
        error: error instanceof Error ? error.message : 'Confidential funding request failed'
      })
    })
  return true
}
