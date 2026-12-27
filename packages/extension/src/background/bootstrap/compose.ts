import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { isRheaIntentsRoute } from '@/core/transactions/domain'
import { isAccountScopeForNetwork, resolveAccountScope } from '@/core/wallet/account-scope'
import { observeLegacyTransactionCommits } from '@/lib/indexed-db'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { invalidateVotingDrafts } from '@/lib/voting-draft'
import { observeTransactionGraphCommits } from '@/infrastructure/persistence/repositories/indexed-db-transaction-repository'
import { useWalletStore } from '@/store/wallet-store'
import { createBalanceStore } from '../portfolio/create-balance-store'
import { createAssetPriceStore } from '../portfolio/create-asset-price-store'
import { accountContextTransition } from '../account/account-context-transition'
import { createActivityNotifications } from '../activity/create-activity-notifications'
import { zcashTxMonitor } from '../chains/zcash/zcash-tx-monitor'
import { createWalletDAppConnection } from '../dapp/create-wallet-dapp-connection'
import { createGasStationFundingCoordinator } from '../gas-station/create-gas-station-funding-coordinator'
import { createBackgroundTransportRoutingSettings } from '../settings/create-transport-routing-settings'
import { createCombinedEvmSwap } from '../swap/create-combined-evm-swap'
import { getRheaSwapSessionCoordinator } from '../swap/rhea/rhea-swap'
import { createRheaSwapTransactionMonitor } from '../swap/rhea/create-rhea-swap-transaction-monitor'
import { readSwapDestinationReceipt } from '../swap/swap-receipt'
import { refreshLegacySwapReceipt, resolvePrivateWithdrawViewer } from '../swap/swap-runtime'
import { createTaskAuthorizations } from '../task/create-task-authorizations'
import { transactionMonitor } from '../transactions/transaction-monitor'
import { createAutoLockCoordinator } from '../wallet/create-auto-lock'
import { createWalletCleanupCoordinator } from '../wallet/create-wallet-cleanup'
import { backgroundState } from './runtime-state'
import { backgroundServices } from './services'

export function mountBackgroundServices(): void {
  backgroundServices.balanceStore = createBalanceStore()
  backgroundServices.taskAuthorizations = createTaskAuthorizations()
  backgroundServices.activityNotifications = createActivityNotifications()
  backgroundServices.assetPriceStore = createAssetPriceStore()
  backgroundServices.walletDAppConnection = createWalletDAppConnection()
}

export function mountNetworkBackgroundServices(): void {
  backgroundServices.rheaSwapSessions =
    DEFAULT_NETWORK === 'mainnet'
      ? getRheaSwapSessionCoordinator(resolvePrivateWithdrawViewer)
      : null
  backgroundServices.combinedEvmSwap = createCombinedEvmSwap()
  backgroundServices.gasStationFundingCoordinator = createGasStationFundingCoordinator()
  backgroundServices.rheaSwapTransactionMonitor = createRheaSwapTransactionMonitor()
}

export function mountAutoLockCoordinator(): void {
  backgroundServices.backgroundAutoLock = createAutoLockCoordinator()
}

export function observeBackgroundTransactionCommits(): void {
  const activityNotifications = backgroundServices.activityNotifications
  transactionMonitor.setSwapReceiptRefresher(refreshLegacySwapReceipt)
  observeTransactionGraphCommits((network, graph, previous) => {
    void activityNotifications.observeGraph(network, graph, previous).catch(() => {})
    if (backgroundState.networkRestartRequired || network !== DEFAULT_NETWORK) return
    const receipt = readSwapDestinationReceipt(graph)
    if (!receipt) return
    const prior = previous && readSwapDestinationReceipt(previous)
    if (
      prior?.hash === receipt.hash &&
      prior.chainId === receipt.chainId &&
      prior.recipient === receipt.recipient
    ) {
      return
    }
    void backgroundState.activityCoordinator
      ?.refreshSwapReceipt(graph.root.scope, receipt.chainId, receipt.recipient, receipt.hash)
      .catch(() => {})
  })
  observeLegacyTransactionCommits((accountKey, previous, current) => {
    const scope = resolveAccountScope({ accountKey }, useWalletStore.getState().wallets)
    if (!scope || !isAccountScopeForNetwork(scope, DEFAULT_NETWORK)) return
    zcashTxMonitor.observeReceives(scope, current)
    const before = new Map(previous.map(transaction => [transaction.id, transaction]))
    for (const transaction of current) {
      const binding = transaction.quoteBinding
      const hash = transaction.destinationTxHash
      if (
        transaction.network !== DEFAULT_NETWORK ||
        transaction.type !== 'swap' ||
        transaction.status === 'failed' ||
        !hash ||
        binding?.provider !== 'rhea-cross-chain-dex' ||
        !binding.router ||
        !isRheaIntentsRoute(binding.router)
      ) {
        continue
      }
      const prior = before.get(transaction.id)
      if (prior?.destinationTxHash === hash && prior.status !== 'failed') continue
      void refreshLegacySwapReceipt(scope, binding, hash).catch(console.error)
    }
    void Promise.resolve()
      .then(() =>
        activityNotifications.observeZcash(
          {
            network: DEFAULT_NETWORK,
            keyDomainId: parseKeyDomainId(scope.walletId),
            accountId: parseAccountId(scope.accountId)
          },
          previous,
          current
        )
      )
      .catch(() => {})
  })
}

export function registerAccountContextInvalidators(): void {
  accountContextTransition.registerInvalidator({
    invalidate: request => invalidateVotingDrafts(request).catch(() => {})
  })
  accountContextTransition.registerInvalidator({
    invalidate: async request => {
      await backgroundState.swapActions?.invalidate(request)
    }
  })
  accountContextTransition.registerInvalidator({
    invalidate: async request => {
      const scope = {
        keyDomainId: parseKeyDomainId(request.scope.walletId),
        accountId: parseAccountId(request.scope.accountId)
      }
      const controller = backgroundState.evmTransferRouter
      if (!controller) return
      await (request.mode === 'scope'
        ? controller.cancelAwaitingApprovalsForScope(scope)
        : controller.cancelAwaitingApprovalsExceptScope(scope))
    }
  })
  accountContextTransition.registerInvalidator({
    invalidate: async request => {
      const scope = {
        keyDomainId: parseKeyDomainId(request.scope.walletId),
        accountId: parseAccountId(request.scope.accountId)
      }
      const controller = backgroundState.nearTransferController
      if (!controller) return
      await (request.mode === 'scope'
        ? controller.cancelAwaitingApprovalsForScope(scope)
        : controller.cancelAwaitingApprovalsExceptScope(scope))
    }
  })
  accountContextTransition.registerInvalidator({
    invalidate: async request => {
      const scope = {
        keyDomainId: parseKeyDomainId(request.scope.walletId),
        accountId: parseAccountId(request.scope.accountId)
      }
      const controller = backgroundState.solanaTransferController
      if (!controller) return
      await (request.mode === 'scope'
        ? controller.cancelAwaitingApprovalsForScope(scope)
        : controller.cancelAwaitingApprovalsExceptScope(scope))
    }
  })
  accountContextTransition.registerInvalidator({
    invalidate: async request => {
      const scope = {
        keyDomainId: parseKeyDomainId(request.scope.walletId),
        accountId: parseAccountId(request.scope.accountId)
      }
      const controller = backgroundState.bitcoinTransferController
      if (!controller) return
      await (request.mode === 'scope'
        ? controller.cancelAwaitingApprovalsForScope(scope)
        : controller.cancelAwaitingApprovalsExceptScope(scope))
    }
  })
}

export function mountWalletCleanupCoordinator(): void {
  backgroundServices.walletCleanupCoordinator = createWalletCleanupCoordinator()
}

export function mountTransportRoutingSettings(): void {
  backgroundServices.transportRoutingSettings = createBackgroundTransportRoutingSettings()
}
