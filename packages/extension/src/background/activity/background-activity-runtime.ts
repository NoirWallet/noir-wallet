import { publishRuntimeHandlers } from '@/background/runtime/all-routes'
import { isAccountChainEnabled } from '@/core/wallet/account-network-selection'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { transactionMonitor } from '@/background/swap/transaction-monitor'
import { syncJobStore } from '@/lib/sync-job-store'
import { observeLegacyTransactionCommits } from '@/lib/indexed-db'
import { isExternalActivityReceipt } from '@/core/activity/activity-notification'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { observeTransactionGraphCommits } from '@/infrastructure/persistence/repositories/indexed-db-transaction-repository'
import { ActivityNotifications } from '@/background/activity/activity-notifications'
import { useWalletStore, rehydrateWalletStore } from '@/store/wallet-store'
import type { QuoteBinding } from '@/types'
import {
  isAccountScopeForNetwork,
  resolveAccountScope,
  type AccountScope
} from '@/core/wallet/account-scope'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { credentialSession } from '@/background/wallet/session/credential-session'
import { createActivityMessageHandlers } from '@/background/activity/messages'
import { ACTIVITY_RECEIPTS_ALARM } from '@/background/activity/activity-notifications'
import { getZcashAccountScopes } from '@/background/network/zcash/zcash-account-scopes'
import type { BackgroundMessageGroups } from '@/background/message-dispatch'
import type { BackgroundRuntimeDependencies } from '@/background/background-context'
import { resolveRheaSwapCanonicalAssetId } from '@/services/clients/near-intents/assets/protocol-identity'
import { isRheaIntentsRoute, type TransactionGraph } from '@/core/transactions/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import {
  createBuildFeatureGatedChainRegistry,
  createInitialProductChainRegistry,
  getZcashChainId,
  parseAssetId
} from '@/core/chains/registry'

export function createBackgroundActivityRuntime(deps: BackgroundRuntimeDependencies) {
  const { context, peers } = deps
  let activityNotifications!: ActivityNotifications
  function createNotifications() {
    activityNotifications = new ActivityNotifications({
      activeScope: peers().wallet.readActiveWalletScope,
      hasUnlockSession: () =>
        context.walletSessionLifecycle.isLockCleanupPending
          ? Promise.resolve(false)
          : credentialSession.hasUnlockSession(),
      assetMetadata: assetId =>
        context.multichainRuntime.userEvmAssetRecords.find(asset => asset.assetId === assetId)
          ?.metadata ??
        context.multichainRuntime.detectedEvmAssetRecords.find(asset => asset.assetId === assetId)
          ?.metadata,
      readActivity: async (refresh, scope) => {
        if (!refresh)
          return context.multichainRuntime.activityCoordinator.readActive({
            accountMode: 'all',
            includeSupplemental: false
          })
        await rehydrateWalletStore()
        const { network, keyDomainId, accountId } = scope
        const account = useWalletStore.getState().getAccount(keyDomainId, accountId)
        const snapshot = await readActiveStorageV2Snapshot(peers().wallet.storageRepository)
        const storedChains = (snapshot?.chainAccounts ?? [])
          .filter(
            chain => chain.scope.keyDomainId === keyDomainId && chain.scope.accountId === accountId
          )
          .map(chain => chain.scope.chainId)
        const customEvm = resolveEvmNetworkCatalog(
          network,
          getActiveChainEndpointSettings()
        ).filter(chain => chain.source === 'custom')
        const chainIds = createBuildFeatureGatedChainRegistry(
          createInitialProductChainRegistry(network, customEvm)
        )
          .list()
          .filter(chain => {
            if (account && !isAccountChainEnabled(account, network, chain.family, chain.id))
              return false
            return (
              storedChains.includes(chain.id) ||
              (chain.family === 'evm' && storedChains.some(id => id.startsWith('eip155:'))) ||
              (chain.family === 'zcash' && Boolean(account))
            )
          })
          .map(chain => chain.id)
        const zcashChainId = getZcashChainId(network)
        if (account && chainIds.some(chainId => chainId === zcashChainId)) {
          const syncJob = await syncJobStore.get(keyDomainId, network).catch(() => null)
          if (syncJob?.status === 'completed') {
            activityNotifications.historyRead(scope, zcashChainId, 'shield')
          }
        }
        const activity = await context.multichainRuntime.activityCoordinator.readActive({
          accountMode: 'all',
          chainIds
        })
        if (!activity) return null
        const enabled = new Set(chainIds)
        return {
          ...activity,
          items: activity.items.filter(
            item =>
              !isExternalActivityReceipt(item) ||
              item.segments.some(
                segment => segment.target.kind === 'onchain' && enabled.has(segment.target.chainId)
              )
          )
        }
      }
    })
    return activityNotifications
  }

  async function refreshLegacySwapReceipt(
    scope: AccountScope,
    binding: QuoteBinding,
    hash: string
  ): Promise<void> {
    if (
      context.restart.isRequired() ||
      !isAccountScopeForNetwork(scope, DEFAULT_NETWORK) ||
      !binding.recipient ||
      binding.recipientType === 'CONFIDENTIAL_INTENTS'
    ) {
      return
    }
    let chainId = binding.destinationChain?.includes(':') ? binding.destinationChain : undefined
    if (!chainId && binding.destinationAsset) {
      const assetId = resolveRheaSwapCanonicalAssetId(binding.destinationAsset, DEFAULT_NETWORK)
      if (assetId) chainId = parseAssetId(assetId).chainId
    }
    if (!chainId) return
    await context.multichainRuntime.activityCoordinator?.refreshSwapReceipt(
      { keyDomainId: parseKeyDomainId(scope.walletId), accountId: parseAccountId(scope.accountId) },
      chainId,
      binding.recipient,
      hash
    )
  }

  function readSwapDestinationReceipt(graph: TransactionGraph) {
    const binding = graph.root.intent?.protocol
    if (
      graph.root.kind !== 'swap' ||
      graph.root.status === 'failed' ||
      !binding ||
      (binding.provider === 'rhea-cross-chain-dex' && !isRheaIntentsRoute(binding.router))
    ) {
      return null
    }
    const { chainId, recipient } = binding.destination
    const destination = graph.segments.find(
      segment =>
        segment.role === 'destination' &&
        segment.target.kind === 'onchain' &&
        segment.target.chainId === chainId &&
        segment.status !== 'failed'
    )
    const hash = destination?.evidence?.transactionHash
    if (!hash) return null
    return { chainId, recipient, hash }
  }

  function configureSwapReceiptRefresh() {
    transactionMonitor.setSwapReceiptRefresher(refreshLegacySwapReceipt)
  }

  function observeTransactionGraphs() {
    observeTransactionGraphCommits((network, graph, previous) => {
      void activityNotifications.observeGraph(network, graph, previous).catch(() => {})
      if (context.restart.isRequired() || network !== DEFAULT_NETWORK) return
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
      void context.multichainRuntime.activityCoordinator
        ?.refreshSwapReceipt(graph.root.scope, receipt.chainId, receipt.recipient, receipt.hash)
        .catch(() => {})
    })
  }

  function observeLegacyTransactions() {
    observeLegacyTransactionCommits((accountKey, previous, current) => {
      const scope = resolveAccountScope({ accountKey }, useWalletStore.getState().wallets)
      if (!scope || !isAccountScopeForNetwork(scope, DEFAULT_NETWORK)) return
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
        void refreshLegacySwapReceipt(scope, binding, hash).catch(() => {})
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

  function createMessageHandlers(): BackgroundMessageGroups {
    return {
      parsed: [
        publishRuntimeHandlers(
          createActivityMessageHandlers({
            getCoordinator: () => context.multichainRuntime.activityCoordinator,
            readPrices: peers().portfolio.readAssetPrices,
            readPortfolio: () => context.balanceStore.readCachedActive(),
            chainEndpointSettingsCoordinator: peers().network.chainEndpointSettingsCoordinator,
            crossChainMonitors: peers().swap.crossChainMonitors,
            getZcashAccountScopes: getZcashAccountScopes,
            multichainRuntime: context.multichainRuntime,
            multichainStartupReady: context.multichainStartupReady,
            getNetworkRestartRequired: () => context.restart.isRequired(),
            walletSessionLifecycle: context.walletSessionLifecycle
          })
        )
      ],
      handlerValidated: []
    }
  }

  function initialize() {
    createNotifications()
    configureSwapReceiptRefresh()
    observeTransactionGraphs()
    observeLegacyTransactions()
    void context.multichainStartupReady
      .then(() => activityNotifications.initialize())
      .catch(() => {})
  }

  function handleAlarm(name: string): boolean {
    if (name !== ACTIVITY_RECEIPTS_ALARM) return false
    void context.multichainStartupReady
      .then(() => activityNotifications.refreshReceipts())
      .catch(error => {
        console.warn(
          '[Activity] Receipt check failed:',
          error instanceof Error ? error.name : 'UnknownError'
        )
      })
    return true
  }

  return {
    get notifications() {
      return activityNotifications
    },
    initialize,
    handleAlarm,
    createMessageHandlers
  }
}
