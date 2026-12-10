import type { EvmNetworkConfig } from '@/config/networks'
import { dappManager } from '@/core/dapp/dapp-manager'
import type { ChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { mergeShieldedReceiveAddressHistory } from '@/core/wallet/shielded-address-history'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import type { BalanceStore } from '@/store/balance/background'
import { notifyBalanceChanged } from '@/store/balance/updates'
import { createBackgroundConfidentialFundingCoordinator } from '../providers/near-confidential/background/factory'
import type { ConfidentialFundingCoordinator } from '../providers/near-confidential/background/coordinator'
import type { ChromeConfidentialFundingStore } from '../providers/near-confidential/background/store'
import type { SwapShieldRuntime } from '@/ports/runtime/swap-shield'
import { broadcastShieldZcashDeposit } from './zcash-deposit-broadcast'

export function createBackgroundShieldFundingRuntime(deps: {
  readonly evmNetworks: readonly EvmNetworkConfig[]
  readonly customEvmNetworks: readonly EvmNetworkConfig[]
  readonly userEvmAssets: readonly AssetDefinitionInput[]
  readonly protocolAssets: readonly AssetDefinitionInput[]
  readonly protocolTokens: readonly NearIntentsToken[]
  readonly endpointSettings: ChainEndpointSettings
  readonly store: ChromeConfidentialFundingStore
  readonly balanceStore: Pick<BalanceStore, 'invalidate' | 'isActiveAccount'>
  readonly runtime: SwapShieldRuntime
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
      readShieldAuthorizationRevision: (origin, scope) =>
        dappManager.getWalletAccountAuthorizationRevision(origin, {
          walletId: scope.keyDomainId,
          accountId: scope.accountId
        }),
      broadcastZcashShieldDeposit: input =>
        broadcastShieldZcashDeposit({ ...input, wallet: deps.runtime.wallet }),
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
    },
    deps.runtime
  )
}

export function attachShieldFundingRuntime(
  coordinator: ConfidentialFundingCoordinator | null,
  options: {
    readonly transactionMonitor: {
      setConfidentialBalanceRefresher(
        refresher:
          | ((scope: { readonly walletId: string; readonly accountId: string }) => Promise<unknown>)
          | undefined
      ): void
    }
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
