import { COMBINED_EVM_SWAP_ALARM, CombinedEvmSwap } from '@/background/swap/combined-evm-swap'
import { backgroundZcashWalletRuntime } from '@/background/wallet/zcash-wallet-runtime'
import { DEFAULT_NETWORK, getNetworkConfig } from '@/lib/runtime-network'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { useWalletStore } from '@/store/wallet-store'
import { catchUpAfterOnChainTx, markWalletNeedsCatchUp } from '@/background/wallet/tx-sync'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { credentialSession } from '@/background/wallet/credentials/credential-session'
import { notifyBalanceChanged } from '@/store/balance/updates'
import {
  readBackgroundRheaSwapCatalog,
  getCachedBackgroundRheaSwapTokens,
  recoverRheaWithdrawActivity
} from '@/background/swap/rhea-swap'
import { createSwapHandlers } from '@/background/swap/messages'
import { createSwapQuoteVerifier } from '@/background/swap/quote-verification'
import { RHEA_SWAP_CHAIN_CATALOG } from '@/core/transactions/rhea-swap/rhea-swap-model'
import { parseTransactionId } from '@/core/transactions/domain'
import { RheaSwapTransactionMonitor } from '@/services/swap/providers/rhea/background/transaction-monitor'
import { prepareRheaSwapZcashDestinationCatchUp } from '@/services/swap/providers/rhea/background/zcash-sync'
import { createBackgroundRheaSwapEvmSignatureCoordinator } from '@/services/swap/providers/rhea/background/evm-signature'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import {
  resolveManagedIntentsAssets,
  createIntentsWalletAssetCatalog,
  resolveIntentsWalletAsset
} from '@/services/clients/near-intents/assets'
import { getBundledInitialProductAssetDefinitions } from '@/core/chains/registry'

interface Dependencies {
  readonly areNearOperationsEnabled: () => boolean
  readonly areSolanaOperationsEnabled: () => boolean
  readonly balanceStore: import('@/store/balance/background').BalanceStore
  readonly bitcoinFeatureRuntimePolicy: import('@/core/chains/feature-runtime-policy').BitcoinFeatureRuntimePolicy
  readonly evmFeatureRuntimePolicy: import('@/core/chains/feature-runtime-policy').EvmFeatureRuntimePolicy
  readonly getZcashAccountScopes: () => import('@/core/wallet/account-scope').AccountScope[]
  intentsFullCatalogTokens: readonly import('@/core/portfolio/swap-catalog-token').SwapCatalogToken[]
  intentsProtocolAssetIds: readonly string[]
  intentsProtocolAssets: readonly import('@/core/chains/registry/asset-registry').AssetDefinitionInput[]
  intentsProtocolCatalogKey: string
  intentsProtocolPriceMappings: readonly import('@/services/clients/near-intents/types/wallet-asset').IntentsProtocolAssetPriceMapping[]
  readonly multichainRuntime: import('@/background/network/multichain-runtime').BackgroundMultichainRuntime
  networkRestartRequired: boolean
  readonly readActiveWalletScope: () => Promise<{
    network: import('@/types/wallet').Network
    keyDomainId: import('@/core/keyring/domain/key-domain').KeyDomainId
    accountId: import('@/core/accounts/domain/account').AccountId
  } | null>
  readonly refreshAssetPrices: (
    assetId?: string
  ) => Promise<import('@/core/prices/asset-price').AssetPriceReadModel | null>
  readonly refreshDetectedEvmAssetsForActiveAccount: (
    scope: import('@/core/portfolio/portfolio-types').PortfolioScope,
    force?: boolean
  ) => Promise<void>
  readonly requireCurrentPrivateSwapQuote: (
    quoteHandle: string,
    executionMode?: 'main' | 'private',
    binding?: import('@/core/transactions/domain/protocol').RheaSwapTransactionBinding,
    executionAccount?: import('@/infrastructure/chains/evm/evm-transaction-builder').PeaEvmExecutionAccount
  ) => Promise<import('@/core/transactions/domain/protocol').RheaSwapTransactionBinding | undefined>
  readonly rheaSwapEvmSignatureCoordinator:
    | import('@/services/swap/providers/rhea/background/evm-signature').RheaSwapEvmSignatureCoordinator
    | null
  readonly rheaSwapService:
    | import('@/services/swap/providers/rhea/background/service').RheaSwapService
    | null
  readonly walletSessionLifecycle: import('@/background/wallet/session-lifecycle').WalletSessionLifecycle
}

export function createBackgroundSwapRuntime(deps: Dependencies) {
  let combinedSwapRepository: import('@/infrastructure/persistence/repositories/indexed-db-transaction-repository').IndexedDbTransactionRepository
  let intentsProtocolAssetRefresh: Promise<void> | null

  function initializeCombinedSwapRepository() {
    combinedSwapRepository = new IndexedDbTransactionRepository()
  }

  function createCombinedEvmSwap() {
    const combinedEvmSwap = new CombinedEvmSwap({
      router: () => deps.multichainRuntime.evmTransferRouter,
      quote: deps.rheaSwapService,
      readAccount: async () => {
        const active = await deps.readActiveWalletScope()
        return {
          network: DEFAULT_NETWORK,
          walletId: active?.keyDomainId ?? null,
          accountId: active?.accountId ?? null,
          unlockEpoch:
            !active ||
            deps.networkRestartRequired ||
            deps.walletSessionLifecycle.isLockCleanupPending
              ? null
              : await credentialSession.getUnlockEpoch()
        }
      },
      readGraph: (scope, id) => combinedSwapRepository.get(scope, parseTransactionId(id)),
      validateQuote: async (binding, executionMode) => {
        await deps.requireCurrentPrivateSwapQuote(binding.quoteHandle, executionMode, binding)
      },
      checkApproval: async (scope, chainId) => {
        await deps.multichainRuntime.evmTransactionMonitor?.pollApprovalScope(chainId, scope)
      },
      schedule: async () => {
        if (!(await chrome.alarms.get(COMBINED_EVM_SWAP_ALARM))) {
          await chrome.alarms.create(COMBINED_EVM_SWAP_ALARM, { delayInMinutes: 0.5 })
        }
      }
    })
    return combinedEvmSwap
  }

  function createRheaMonitor() {
    const rheaSwapTransactionMonitor = deps.rheaSwapService
      ? new RheaSwapTransactionMonitor(deps.rheaSwapService, {
          loadZcashAccountScopes: deps.getZcashAccountScopes,
          recoverWithdrawActivity: recoverRheaWithdrawActivity,
          getZcashDestinationRpcUrl: () => getNetworkConfig(DEFAULT_NETWORK).nodeRpcUrl,
          recheckEvmTransactions: async () => {
            await deps.multichainRuntime.evmTransactionMonitor?.init()
          },
          revealDestinationAsset: revealSettledSwapDestinationAsset,
          prepareZcashDestinationCatchUp: scope =>
            prepareRheaSwapZcashDestinationCatchUp(scope, {
              getNetwork: () => backgroundZcashWalletRuntime.getNetwork(),
              accountExists: (walletId, accountId) =>
                Boolean(useWalletStore.getState().getAccount(walletId, accountId)),
              getActiveScope: () => {
                const state = useWalletStore.getState()
                return {
                  network: state.currentNetwork,
                  walletId: state.currentWalletId,
                  accountId: state.currentAccountId
                }
              },
              markNeedsCatchUp: markWalletNeedsCatchUp,
              catchUp: catchUpAfterOnChainTx,
              onCatchUpError: error => {
                console.warn('[RHEA Swap Monitor] Zcash destination catch-up failed', {
                  errorName: error instanceof Error ? error.name : 'UnknownError'
                })
              }
            }),
          refreshPortfolio: async ({ scope, chainIds }) => {
            await deps.balanceStore.invalidate({ network: DEFAULT_NETWORK, ...scope }, chainIds)
          }
        })
      : null
    return rheaSwapTransactionMonitor
  }

  function createRheaEvmSignatureCoordinator() {
    const rheaSwapEvmSignatureCoordinator = deps.rheaSwapService
      ? createBackgroundRheaSwapEvmSignatureCoordinator(
          deps.rheaSwapService,
          new EvmMultichainSigningClient({ credentials: credentialSession })
        )
      : null
    return rheaSwapEvmSignatureCoordinator
  }

  async function readDirectoryNearPrivateExecutionAddress(
    keyDomainId: string,
    accountId: string,
    chainId: string
  ): Promise<string | null> {
    try {
      const catalog = await deps.multichainRuntime.accountNetworksCoordinator.readCatalog({
        deriveMissingAddresses: true
      })
      const address = catalog?.accounts
        .find(item => item.walletId === keyDomainId && item.accountId === accountId)
        ?.networks.find(network => network.chainId === chainId)?.privateExecutionAddress
      return typeof address === 'string' && /^[0-9a-f]{64}$/.test(address) ? address : null
    } catch {
      return null
    }
  }

  async function resolvePrivateWithdrawRefundAddress(scope: {
    readonly walletId: string
    readonly accountId: string
  }) {
    if (!deps.multichainRuntime.confidentialFundingCoordinator)
      throw new Error('Shield refund account is unavailable')
    return deps.multichainRuntime.confidentialFundingCoordinator.resolveShieldAccountAddress({
      keyDomainId: scope.walletId,
      accountId: scope.accountId
    })
  }

  function createPrivateQuoteVerifier() {
    const requireCurrentPrivateSwapQuote = createSwapQuoteVerifier(
      deps.rheaSwapService,
      () => deps.multichainRuntime.accountNetworksCoordinator.readCatalog(),
      resolvePrivateWithdrawRefundAddress
    )
    return requireCurrentPrivateSwapQuote
  }

  function initializeIntentAssetRefresh() {
    intentsProtocolAssetRefresh = null
  }

  function createMessageHandlers() {
    return createSwapHandlers({
      service: deps.rheaSwapService,
      evm: deps.rheaSwapEvmSignatureCoordinator,
      get near() {
        return deps.multichainRuntime.rheaSwapNearCoordinator
      },
      get solana() {
        return deps.multichainRuntime.rheaSwapSolanaCoordinator
      },
      readCatalog: () => deps.multichainRuntime.accountNetworksCoordinator.readCatalog(),
      verifyQuote: deps.requireCurrentPrivateSwapQuote
    })
  }

  function getPortfolioSwapChainIds(): readonly number[] {
    const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
    return RHEA_SWAP_CHAIN_CATALOG.filter(
      chain =>
        (chain.walletFamily === 'evm' &&
          deps.evmFeatureRuntimePolicy.newOperationsEnabled &&
          networks.some(network => network.chainId === `eip155:${chain.apiChainId}`)) ||
        (chain.walletFamily === 'solana' && deps.areSolanaOperationsEnabled()) ||
        (chain.walletFamily === 'near' && deps.areNearOperationsEnabled())
    ).map(chain => chain.tokenListChainId)
  }

  function getStartupSwapChainIds(): readonly number[] {
    const enabled = new Set(getPortfolioSwapChainIds())
    for (const chain of RHEA_SWAP_CHAIN_CATALOG) {
      if (
        chain.walletFamily === 'zcash' ||
        (chain.walletFamily === 'bitcoin' && deps.bitcoinFeatureRuntimePolicy.newOperationsEnabled)
      ) {
        enabled.add(chain.tokenListChainId)
      }
    }
    return [...enabled]
  }

  function refreshIntentsProtocolAssets(force = false): Promise<void> {
    if (
      DEFAULT_NETWORK !== 'mainnet' ||
      (!deps.areSolanaOperationsEnabled() &&
        !deps.areNearOperationsEnabled() &&
        !deps.evmFeatureRuntimePolicy.newOperationsEnabled)
    ) {
      return Promise.resolve()
    }
    if (intentsProtocolAssetRefresh) return intentsProtocolAssetRefresh

    const applyCatalog = async (fullCatalog: readonly NearIntentsToken[]) => {
      if (fullCatalog.length === 0) throw new Error('Intents token catalog is unavailable')
      if (!force && fullCatalog === deps.intentsFullCatalogTokens && deps.intentsProtocolCatalogKey)
        return
      const key = JSON.stringify(
        fullCatalog.map(token => [
          token.assetId,
          token.symbol,
          token.blockchain,
          token.contractAddress,
          token.decimals,
          token.icon,
          token.coingeckoIcon,
          token.coingeckoId
        ])
      )
      deps.intentsFullCatalogTokens = fullCatalog
      if (key === deps.intentsProtocolCatalogKey && !force) return
      const walletTokens = fullCatalog.filter(token =>
        resolveIntentsWalletAsset(token, DEFAULT_NETWORK)
      )
      if (walletTokens.length > 0) {
        const catalog = createIntentsWalletAssetCatalog(walletTokens, DEFAULT_NETWORK)
        deps.intentsProtocolAssets = catalog.definitions
        deps.intentsProtocolAssetIds = Object.freeze(
          catalog.preferences.map(preference => preference.assetId)
        )
        deps.intentsProtocolPriceMappings = catalog.priceMappings
        await deps.multichainRuntime.tokenVisibility?.synchronizeProtocolDefaults(
          catalog.preferences
        )
      } else {
        deps.intentsProtocolAssets = Object.freeze([])
        deps.intentsProtocolAssetIds = Object.freeze([])
        deps.intentsProtocolPriceMappings = Object.freeze([])
      }
      await refreshMultichainRuntimeForUserAssets(false)
      void deps.refreshAssetPrices().catch(error => {
        console.warn(
          '[Intents assets] Market data refresh after catalog change failed:',
          error instanceof Error ? error.message : 'Unknown error'
        )
      })
      deps.intentsProtocolCatalogKey = key
      const model = await deps.balanceStore.readCachedActive()
      if (model) {
        void deps.refreshDetectedEvmAssetsForActiveAccount(model.scope).catch(() => {})
        void notifyBalanceChanged(model.scope)
      }
    }
    const operation = (async () => {
      const input = { direction: 'from' as const, tokenListChainIds: getPortfolioSwapChainIds() }
      if (input.tokenListChainIds.length === 0) return
      const cached = getCachedBackgroundRheaSwapTokens()
      if (cached.length > 0) await applyCatalog(cached)
      await readBackgroundRheaSwapCatalog(input)
      const refreshed = getCachedBackgroundRheaSwapTokens()
      if (refreshed.length > 0 && refreshed !== cached) await applyCatalog(refreshed)
    })()
    intentsProtocolAssetRefresh = operation
    void operation.then(
      () => {
        if (intentsProtocolAssetRefresh === operation) intentsProtocolAssetRefresh = null
      },
      () => {
        if (intentsProtocolAssetRefresh === operation) intentsProtocolAssetRefresh = null
      }
    )
    return operation
  }

  async function revealSettledSwapDestinationAsset(assetId: string): Promise<void> {
    await refreshIntentsProtocolAssets()
    const networks = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
    const asset = resolveManagedIntentsAssets(
      deps.intentsFullCatalogTokens,
      DEFAULT_NETWORK,
      networks
    ).find(candidate => candidate.assetId === assetId)
    if (!asset) return
    const bundledEvmAsset =
      asset.management === 'evm' &&
      getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK).some(
        candidate =>
          candidate.chainId === asset.chainId &&
          candidate.namespace === 'erc20' &&
          candidate.reference.toLowerCase() === asset.reference.toLowerCase()
      )
    if (
      asset.management === 'evm' &&
      !bundledEvmAsset &&
      !deps.multichainRuntime.userEvmAssetRecords.some(record => record.assetId === assetId)
    ) {
      const coordinator = deps.multichainRuntime.userEvmAssetCoordinator
      if (!coordinator) return
      await coordinator.ensure({
        chainId: asset.chainId,
        contractAddress: asset.reference,
        expectedDecimals: asset.decimals,
        ...(asset.iconUrl ? { iconUrl: asset.iconUrl } : {})
      })
      await refreshMultichainRuntimeForUserAssets(false, [asset.chainId])
    }
    await deps.multichainRuntime.tokenVisibility?.revealUserSelectedAsset(asset.assetId)
  }

  async function refreshMultichainRuntimeForUserAssets(
    cancelAwaitingApprovals = true,
    chainIds?: readonly string[]
  ): Promise<void> {
    await deps.multichainRuntime.scheduleReload(undefined, true, cancelAwaitingApprovals)
    await deps.balanceStore.refreshActive(chainIds).catch(error => {
      console.warn('[User EVM Assets] Portfolio refresh after catalog change failed', error)
    })
  }

  return {
    resolvePrivateWithdrawRefundAddress,
    readDirectoryNearPrivateExecutionAddress,
    refreshMultichainRuntimeForUserAssets,
    getStartupSwapChainIds,
    refreshIntentsProtocolAssets,
    initializeCombinedSwapRepository,
    createCombinedEvmSwap,
    createRheaMonitor,
    createRheaEvmSignatureCoordinator,
    createPrivateQuoteVerifier,
    initializeIntentAssetRefresh,
    createMessageHandlers
  }
}
