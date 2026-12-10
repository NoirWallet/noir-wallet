import type { EvmNetworkConfig } from '@/config/networks'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import { dappManager } from '@/core/dapp/dapp-manager'
import { isShieldUnlockRetryError } from '@/core/dapp/shield-provider'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { mergeShieldedReceiveAddressHistory } from '@/core/wallet/shielded-address-history'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import type { BalanceStore } from '@/store/balance/background'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { createBackgroundConfidentialFundingCoordinator } from '@/services/shield/providers/near-confidential/background/factory'
import type { ConfidentialFundingCoordinator } from '@/services/shield/providers/near-confidential/background/coordinator'
import type { ChromeConfidentialFundingStore } from '@/services/shield/providers/near-confidential/background/store'
import { credentialSession } from '../wallet/credentials/credential-session'
import { handleShieldDAppRequest, resolveShieldDappScope } from '../approvals/shield-dapp-handler'
import { broadcastShieldZcashDeposit } from './shield-zcash-deposit-broadcast'
import type { transactionMonitor } from '../transactions/transaction-monitor'

export function createBackgroundShieldFundingRuntime(deps: {
  readonly evmNetworks: readonly EvmNetworkConfig[]
  readonly customEvmNetworks: readonly EvmNetworkConfig[]
  readonly userEvmAssets: readonly AssetDefinitionInput[]
  readonly protocolAssets: readonly AssetDefinitionInput[]
  readonly protocolTokens: readonly NearIntentsToken[]
  readonly endpointSettings: ChainEndpointSettings
  readonly store: ChromeConfidentialFundingStore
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
          shieldedRefundAddressHistory: history.flatMap(({ shielded, fullUnified }) => [
            shielded,
            fullUnified
          ])
        }
      }
    }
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
    summary: Readonly<Record<string, string>>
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
  const requestShield = async () =>
    handleShieldDAppRequest({
      method: input.method,
      params: input.params,
      coordinator: input.getCoordinator(),
      origin: input.origin,
      scope: await readShieldScope(),
      readScope: readShieldScope,
      readAuthorizationRevision: (origin, scope) =>
        dappManager.getWalletAccountAuthorizationRevision(origin, {
          walletId: scope.keyDomainId,
          accountId: scope.accountId
        }),
      requestApproval: async (action, summary) => {
        const decision = await input.requestExternalApproval(input.origin, action, summary)
        return decision.approved
      }
    })
  try {
    return await requestShield()
  } catch (error) {
    if (!isShieldUnlockRetryError(error)) throw error
    await input.promptUnlock()
    await rehydrateWalletStore()
    return await requestShield()
  }
}

export { createConfidentialFundingHandlers } from '@/services/shield/providers/near-confidential/background/messages'
