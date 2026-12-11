import type { SwapSessionBindings } from '../types'
import { publishSwapPageFields, readSwapPageState } from '../swap-page-store'
import { useCallback, useEffect, useMemo } from 'react'
import { useNavigate } from '../../../provider/Router'
import { useWalletActionExecutionMode } from '../../../hooks/useWalletActionExecutionMode'
import { useSwapPreferences } from '@/store/swap-store'
import { swapApprovalContinuationClient } from '@/popup/pages/swap/client/approval-continuation-client'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { parseTransactionId } from '@/core/transactions/domain'
import { buildPublicPrivateEvmSendPath } from '@/popup/services/evm-send-validation'
import { traceDebugStage, logDebugTiming } from '@/lib/logger'
import { receiveTargetsClient } from '@/popup/services/receive-targets-client'
import {
  resolveWalletQuoteReceiveTarget,
  resolveWalletOwnedQuoteAsset,
  selectWalletOwnedQuoteAssetExecution,
  listWalletSwapSourceTokens,
  type QuoteDepositExecutionMode
} from '@/popup/pages/swap/model/quote-deposit-transfer-client'
import {
  resolveSwapExecutionSourceMode,
  resolveShieldDomainZecFundingSource,
  filterConfidentialFundingSourceTokens,
  buildWalletSwapSourceBalances,
  isPrivateSwapDestinationSupported,
  isConfidentialSwapDestinationSupported,
  isSelectableNearIncognitoSource,
  resolveSwapRefreshChainId
} from '@/popup/pages/swap/model/page-model'
import { resolvePrivateSwapRequested, resolveSwapQuotePurpose } from '../utils/swap-page-intent'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { NEAR_INCOGNITO_UNFUNDED_ERROR } from '@/services/swap/providers/rhea/near-private-route'
import { isZecToken } from '../utils/helper'
import { NEAR_MAINNET_CHAIN_ID } from '@/core/chains/near/near-portfolio-assets'
import {
  resolveManagedNearIntentsCatalogAsset,
  intentsAssetManagerClient
} from '@/services/clients/near-intents/asset-manager-client'
import { getDefaultSwapSourceAssetId } from '@/popup/pages/swap/model/token-selection'
import { isBundledWalletAsset } from '@/core/prices/bundled-market-assets'
import { useWalletStore } from '@/store/wallet-store'
import type { RheaSwapToken } from '@/services/swap/providers/rhea'

export function useSwapSourceSelection(__input: SwapSessionBindings) {
  const { navigate } = useNavigate()
  const {
    storageV2Account,
    portfolioSnapshot,
    privateExecutionSupported,
    walletActionMode,
    setSourceModeSelection,
    setSwapPreferencesHydrated,
    resumeApprovalId,
    restoredApprovalId,
    setApprovalToRestore,
    setReceiveTargetsSnapshot,
    setReceiveTargetsLoading,
    walletSourcesTraceId,
    setManualPortfolioRefreshScope,
    receiveTargets,
    sourceMode,
    shieldSwapSelected,
    shieldZecSource,
    selectedFundingSource,
    currentWallet,
    storeBalance,
    setDestinationModeSelection,
    crossChainWithdrawRequested,
    walletSourcesLoading,
    hasManagedZcashDestination,
    privateFundingDestinationChain,
    currentAccount,
    managedAssetsByChainAndProtocolId,
    selectedAssetRegistrationKey,
    selectedAssetRegistrationAttempts,
    selectedAssetRegistrationTimer,
    activeScopeRef,
    setAssetRegistrationRetry,
    assetRegistrationRetry
  } = __input
  const page = readSwapPageState()
  // Published earlier in this render. The snapshot itself stays untyped.
  const swap = page.swap as SwapSessionBindings['swap']
  const portfolio = page.portfolio as SwapSessionBindings['portfolio']
  const {
    crossChainSendRequested,
    currentNetwork,
    effectiveAccountId,
    effectiveWalletId,
    isPrivateFunding,
    ordinarySwapRequested,
    privateFundingRequestId,
    privateTransferRequested,
    publicPrivacySendRequested,
    walletSourcesScope
  } = page
  const setSourceMode = useCallback(
    (mode: QuoteDepositExecutionMode) => {
      if (mode === 'private' && !privateExecutionSupported) return
      walletActionMode.setMode(mode)
      if (walletSourcesScope) setSourceModeSelection({ scope: walletSourcesScope, mode })
    },
    [privateExecutionSupported, walletActionMode.setMode, walletSourcesScope]
  )
  const destinationWalletActionMode = useWalletActionExecutionMode(
    privateExecutionSupported,
    effectiveWalletId,
    effectiveAccountId
  )

  useEffect(() => {
    if (useSwapPreferences.persist.hasHydrated()) {
      setSwapPreferencesHydrated(true)
      return
    }
    return useSwapPreferences.persist.onFinishHydration(() => {
      setSwapPreferencesHydrated(true)
    })
  }, [])

  useEffect(() => {
    if (!resumeApprovalId || !effectiveWalletId || !effectiveAccountId || crossChainSendRequested)
      return
    let cancelled = false
    restoredApprovalId.current = null
    setApprovalToRestore(null)
    void swapApprovalContinuationClient
      .get(resumeApprovalId)
      .then(async record => {
        if (
          !record ||
          record.network !== currentNetwork ||
          record.walletId !== effectiveWalletId ||
          record.accountId !== effectiveAccountId
        )
          throw new Error('Swap continuation is unavailable. Start a new Swap.')
        const graph = await new IndexedDbTransactionRepository().get(
          {
            keyDomainId: parseKeyDomainId(record.walletId),
            accountId: parseAccountId(record.accountId)
          },
          parseTransactionId(record.transactionId)
        )
        if (!graph) throw new Error('Approval transaction is unavailable')
        if (!cancelled) {
          if (record.purpose === 'public-private-send' && !publicPrivacySendRequested) {
            const route = new URL(
              buildPublicPrivateEvmSendPath({
                assetId: record.sourceAssetId,
                recipient: record.recipientAddress,
                amount: record.amountIn,
                walletId: record.walletId,
                accountId: record.accountId,
                network: record.network
              }),
              'https://wallet.invalid'
            )
            route.searchParams.delete('review')
            route.searchParams.set('resumeApproval', record.transactionId)
            navigate(`${route.pathname}${route.search}`, { replace: true })
          }
          setApprovalToRestore({ record, graph })
        }
      })
      .catch(error => {
        if (!cancelled)
          swap.setQuoteError(
            error instanceof Error ? error.message : 'Swap continuation is unavailable'
          )
      })
    return () => {
      cancelled = true
    }
  }, [
    resumeApprovalId,
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    crossChainSendRequested,
    publicPrivacySendRequested,
    navigate
  ])

  useEffect(() => {
    let cancelled = false
    setReceiveTargetsSnapshot({ scope: walletSourcesScope, value: null })
    if (!effectiveWalletId || !effectiveAccountId) {
      setReceiveTargetsLoading(false)
      return () => {
        cancelled = true
      }
    }
    setReceiveTargetsLoading(true)
    void traceDebugStage(walletSourcesTraceId, 'load-receive-targets', () =>
      receiveTargetsClient.getAdditionalTargets({
        keyDomainId: effectiveWalletId,
        accountId: effectiveAccountId
      })
    )
      .then(targets => {
        if (!cancelled) setReceiveTargetsSnapshot({ scope: walletSourcesScope, value: targets })
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReceiveTargetsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [effectiveWalletId, effectiveAccountId, walletSourcesScope, walletSourcesTraceId])

  const refreshShieldPortfolio = useCallback(async () => {
    if (!walletSourcesScope) return
    setManualPortfolioRefreshScope(walletSourcesScope)
    try {
      await portfolioSnapshot.refresh(true, { forceDiscovery: true })
    } catch {
      // The portfolio keeps its cached balances and exposes failures to the active form.
    } finally {
      setManualPortfolioRefreshScope(current => (current === walletSourcesScope ? null : current))
    }
  }, [walletSourcesScope, portfolioSnapshot.refresh])

  const walletSourceQuoteTarget = useMemo(
    () =>
      !swap.isZecSource && swap.tokenIn && portfolio
        ? resolveWalletQuoteReceiveTarget(swap.tokenIn, portfolio, receiveTargets)
        : null,
    [swap.isZecSource, swap.tokenIn, portfolio, receiveTargets]
  )
  const walletOwnedSourceBase = useMemo(
    () =>
      !swap.isZecSource && swap.tokenIn && portfolio
        ? resolveWalletOwnedQuoteAsset(swap.tokenIn, portfolio, receiveTargets)
        : null,
    [swap.isZecSource, swap.tokenIn, portfolio, receiveTargets]
  )
  const sourcePrivateExecutionAddress = useMemo(
    () =>
      privateExecutionSupported &&
      (walletSourceQuoteTarget?.kind === 'evm' || walletSourceQuoteTarget?.kind === 'near')
        ? storageV2Account?.networks.find(
            network => network.chain.id === walletSourceQuoteTarget.chain.id
          )?.privateExecutionAddress
        : undefined,
    [privateExecutionSupported, storageV2Account, walletSourceQuoteTarget]
  )
  const mainWalletOwnedSource = useMemo(
    () =>
      walletOwnedSourceBase
        ? selectWalletOwnedQuoteAssetExecution(
            walletOwnedSourceBase,
            'main',
            undefined,
            storageV2Account?.walletSource.kind === 'private-key' ||
              storageV2Account?.walletSource.kind === 'hardware'
          )
        : null,
    [storageV2Account?.walletSource.kind, walletOwnedSourceBase]
  )
  const privateWalletOwnedSource = useMemo(
    () =>
      walletOwnedSourceBase
        ? selectWalletOwnedQuoteAssetExecution(
            walletOwnedSourceBase,
            'private',
            sourcePrivateExecutionAddress
          )
        : null,
    [sourcePrivateExecutionAddress, walletOwnedSourceBase]
  )
  const executionSourceMode: QuoteDepositExecutionMode = publicPrivacySendRequested
    ? 'main'
    : privateTransferRequested && privateExecutionSupported
      ? 'private'
      : !isPrivateFunding &&
          sourceMode === 'private' &&
          (walletOwnedSourceBase?.family === 'evm' ||
            walletOwnedSourceBase?.family === 'near' ||
            swap.isZecSource)
        ? 'private'
        : resolveSwapExecutionSourceMode({
            requestedMode: sourceMode,
            isPrivateFunding,
            sourceFamily: walletOwnedSourceBase?.family ?? null,
            privateSourceAvailable: Boolean(privateWalletOwnedSource)
          })
  const privateSwapRequested = resolvePrivateSwapRequested(
    {
      crossChainSendRequested,
      privateTransferRequested,
      isPrivateFunding,
      publicPrivacySendRequested
    },
    { shieldSwapSelected, sourceMode }
  )
  const requestedFundingSource =
    privateSwapRequested && swap.isZecSource
      ? 'shielded'
      : resolveShieldDomainZecFundingSource({
          ordinarySwapRequested,
          shieldZecSource: shieldSwapSelected ? shieldZecSource : null,
          isZecSource: swap.isZecSource,
          selectedFundingSource,
          publicPrivacySendRequested
        })
  const fundingSource = getFundingSourceUnavailableReason(
    currentWallet?.keySource,
    requestedFundingSource
  )
    ? 'shielded'
    : requestedFundingSource
  const zcashFundingBalance = getFundingBalance(storeBalance, fundingSource)
  const zcashAvailableBalance = zcashFundingBalance.available
  const setDestinationMode = useCallback(
    (mode: QuoteDepositExecutionMode) => {
      if (privateSwapRequested) {
        if (walletSourcesScope) setDestinationModeSelection({ scope: walletSourcesScope, mode })
      } else {
        destinationWalletActionMode.setMode(mode)
      }
    },
    [privateSwapRequested, walletSourcesScope, destinationWalletActionMode.setMode]
  )
  const quotePurpose = resolveSwapQuotePurpose(
    {
      crossChainWithdrawRequested,
      publicPrivacySendRequested,
      privateTransferRequested,
      crossChainSendRequested,
      isPrivateFunding,
      privateFundingRequestId,
      ordinarySwapRequested
    },
    executionSourceMode,
    { shieldSwapSelected, sourceMode }
  )
  const crossChainPrivateSourceUnavailable =
    crossChainSendRequested &&
    sourceMode === 'private' &&
    walletOwnedSourceBase?.family === 'evm' &&
    !privateWalletOwnedSource &&
    !walletSourcesLoading
  const nearIncognitoFundingError =
    (privateSwapRequested || (crossChainSendRequested && sourceMode === 'private')) &&
    walletOwnedSourceBase?.family === 'near' &&
    !privateWalletOwnedSource &&
    !walletSourcesLoading
      ? NEAR_INCOGNITO_UNFUNDED_ERROR
      : null
  const walletOwnedSource =
    crossChainSendRequested &&
    sourceMode === 'private' &&
    (walletOwnedSourceBase?.family === 'evm' || walletOwnedSourceBase?.family === 'near') &&
    !privateWalletOwnedSource
      ? null
      : executionSourceMode === 'private'
        ? privateWalletOwnedSource
        : mainWalletOwnedSource
  const walletSwapSourceTokens = useMemo(() => {
    const startedAt = performance.now()
    const tokens = listWalletSwapSourceTokens(swap.sourceTokens, portfolio, receiveTargets, {
      includeZcash: hasManagedZcashDestination
    })
    const available = isPrivateFunding
      ? filterConfidentialFundingSourceTokens(
          tokens,
          portfolio,
          receiveTargets,
          privateFundingDestinationChain
        )
      : tokens
    logDebugTiming(
      walletSourcesTraceId,
      `source-map catalog=${swap.sourceTokens.length} mapped=${available.length}`,
      startedAt
    )
    return available
  }, [
    isPrivateFunding,
    privateFundingDestinationChain,
    swap.sourceTokens,
    portfolio,
    receiveTargets,
    hasManagedZcashDestination,
    walletSourcesTraceId
  ])
  const walletSwapSourceBalances = useMemo<ReadonlyMap<string, string>>(() => {
    const startedAt = performance.now()
    const balances = buildWalletSwapSourceBalances({
      tokens: walletSwapSourceTokens,
      portfolio,
      receiveTargets,
      zcashAvailable: zcashAvailableBalance,
      evmExecutionMode: isPrivateFunding ? 'main' : executionSourceMode
    })
    logDebugTiming(walletSourcesTraceId, `source-balances mapped=${balances.size}`, startedAt)
    return balances
  }, [
    executionSourceMode,
    isPrivateFunding,
    portfolio,
    receiveTargets,
    zcashAvailableBalance,
    walletSwapSourceTokens,
    walletSourcesTraceId
  ])
  const isZecDestination = isZecToken(swap.tokenOut)
  const zecDestinationType =
    ordinarySwapRequested && isZecDestination
      ? privateSwapRequested
        ? 'shielded'
        : swap.addressType
      : swap.addressType
  const privateExecutionAddresses = useMemo(
    () =>
      new Map(
        privateExecutionSupported
          ? (storageV2Account?.networks.flatMap(network =>
              network.privateExecutionAddress
                ? [[network.chain.id, network.privateExecutionAddress] as const]
                : []
            ) ?? [])
          : []
      ),
    [privateExecutionSupported, storageV2Account?.networks]
  )
  const supportsPrivateDestination = useCallback(
    (token: RheaSwapToken, mode: QuoteDepositExecutionMode = 'private') =>
      isPrivateSwapDestinationSupported(
        token,
        portfolio,
        receiveTargets,
        privateExecutionAddresses,
        mode,
        hasManagedZcashDestination ? currentAccount?.addresses : undefined
      ),
    [
      portfolio,
      receiveTargets,
      privateExecutionAddresses,
      hasManagedZcashDestination,
      currentAccount?.addresses
    ]
  )
  const privateSwapDestinationCatalogs = useMemo(() => {
    if (!privateSwapRequested) return { sameChain: [], crossChain: [] }
    const eligible = (tokens: readonly RheaSwapToken[]) =>
      tokens.filter(
        token =>
          (token.rheaChainId === 'near' ||
            ((isZecToken(token) || /^[1-9]\d*$/.test(token.rheaChainId)) &&
              isConfidentialSwapDestinationSupported(token))) &&
          (supportsPrivateDestination(token, 'main') ||
            supportsPrivateDestination(token, 'private'))
      )
    return {
      sameChain: eligible(swap.sourceTokens),
      crossChain: [
        ...eligible(swap.crossChainDestinationTokens),
        ...(swap.tokenOut ? eligible([swap.tokenOut]) : [])
      ]
    }
  }, [
    privateSwapRequested,
    swap.sourceTokens,
    swap.crossChainDestinationTokens,
    swap.tokenOut,
    supportsPrivateDestination
  ])
  const isSelectablePrivateSource = useCallback(
    (token: RheaSwapToken) => {
      if (isZecToken(token))
        return Boolean(
          hasManagedZcashDestination &&
          currentAccount?.addresses.shielded &&
          !getFundingSourceUnavailableReason(currentWallet?.keySource, 'shielded')
        )
      if (!portfolio) return false
      const source = resolveWalletOwnedQuoteAsset(token, portfolio, receiveTargets)
      const target = resolveWalletQuoteReceiveTarget(token, portfolio, receiveTargets)
      if (token.blockchain === 'near') {
        const nearTarget =
          target?.kind === 'near'
            ? target
            : receiveTargets?.targets.find(
                item => item.kind === 'near' && item.chain.id === NEAR_MAINNET_CHAIN_ID
              )
        const privateExecutionAddress = nearTarget
          ? privateExecutionAddresses.get(nearTarget.chain.id)
          : [...privateExecutionAddresses].find(
              ([chainId]) => chainId === NEAR_MAINNET_CHAIN_ID
            )?.[1]
        return isSelectableNearIncognitoSource({
          blockchain: token.blockchain,
          privateExecutionAddress,
          mainAddress: nearTarget?.address
        })
      }
      const privateAddress =
        target?.kind === 'evm' ? privateExecutionAddresses.get(target.chain.id) : undefined
      if (
        target?.kind !== 'evm' ||
        !privateAddress ||
        !/^0x[0-9a-fA-F]{40}$/.test(privateAddress) ||
        privateAddress.toLowerCase() === target.address.toLowerCase()
      )
        return false
      if (source)
        return Boolean(selectWalletOwnedQuoteAssetExecution(source, 'private', privateAddress))
      // Selection may register this token; execution still requires its refreshed private balance.
      const managed =
        managedAssetsByChainAndProtocolId.get(`${target.chain.id}:${token.assetId}`) ??
        resolveManagedNearIntentsCatalogAsset([token], token.assetId)
      return managed?.management === 'evm' && managed.chainId === target.chain.id
    },
    [
      portfolio,
      receiveTargets,
      privateExecutionAddresses,
      managedAssetsByChainAndProtocolId,
      hasManagedZcashDestination,
      currentAccount?.addresses.shielded,
      currentWallet?.keySource
    ]
  )
  const privateSwapSourceTokens = useMemo(
    () => (privateSwapRequested ? swap.sourceTokens.filter(isSelectablePrivateSource) : []),
    [privateSwapRequested, swap.sourceTokens, isSelectablePrivateSource]
  )
  const privateWalletSwapSourceTokens = useMemo(
    () => (privateSwapRequested ? walletSwapSourceTokens.filter(isSelectablePrivateSource) : []),
    [privateSwapRequested, walletSwapSourceTokens, isSelectablePrivateSource]
  )
  const preferredSwapSourceAssetId = useMemo(
    () =>
      getDefaultSwapSourceAssetId(
        privateSwapRequested ? privateSwapSourceTokens : swap.sourceTokens
      ),
    [privateSwapRequested, privateSwapSourceTokens, swap.sourceTokens]
  )
  const selectedEvmAsset = useMemo(
    () =>
      swap.tokenIn
        ? resolveManagedNearIntentsCatalogAsset([swap.tokenIn], swap.tokenIn.assetId)
        : null,
    [swap.tokenIn]
  )
  useEffect(() => {
    if (
      !selectedEvmAsset ||
      selectedEvmAsset.management !== 'evm' ||
      !portfolio ||
      portfolio.assets.some(asset => asset.asset.id === selectedEvmAsset.assetId) ||
      !effectiveWalletId ||
      !effectiveAccountId ||
      !walletSourcesScope
    ) {
      selectedAssetRegistrationKey.current = null
      selectedAssetRegistrationAttempts.current = null
      if (selectedAssetRegistrationTimer.current !== null) {
        window.clearTimeout(selectedAssetRegistrationTimer.current)
        selectedAssetRegistrationTimer.current = null
      }
      return
    }
    const registrationKey = `${walletSourcesScope}:${selectedEvmAsset.assetId}`
    if (selectedAssetRegistrationAttempts.current?.key !== registrationKey) {
      if (selectedAssetRegistrationTimer.current !== null) {
        window.clearTimeout(selectedAssetRegistrationTimer.current)
        selectedAssetRegistrationTimer.current = null
      }
      selectedAssetRegistrationAttempts.current = { key: registrationKey, count: 0 }
    }
    if (selectedAssetRegistrationKey.current === registrationKey) return
    selectedAssetRegistrationKey.current = registrationKey
    selectedAssetRegistrationAttempts.current.count += 1
    const bundledAsset = isBundledWalletAsset(selectedEvmAsset.assetId)
    void (
      bundledAsset
        ? Promise.resolve()
        : intentsAssetManagerClient.ensureSelectedEvmAsset(selectedEvmAsset)
    )
      .then(async () => {
        if (
          selectedAssetRegistrationKey.current !== registrationKey ||
          activeScopeRef.current !== walletSourcesScope ||
          useWalletStore.getState().currentNetwork !== currentNetwork
        )
          return null
        await portfolioSnapshot.refresh(true, { chainIds: [selectedEvmAsset.chainId] })
        return portfolioSnapshot.readLatest()
      })
      .then(refreshed => {
        if (bundledAsset) return
        if (
          selectedAssetRegistrationKey.current !== registrationKey ||
          activeScopeRef.current !== walletSourcesScope ||
          useWalletStore.getState().currentNetwork !== currentNetwork
        )
          return
        if (!refreshed?.assets.some(asset => asset.asset.id === selectedEvmAsset.assetId)) {
          throw new Error('Selected token balance is temporarily unavailable')
        }
      })
      .catch(() => {
        if (
          selectedAssetRegistrationKey.current !== registrationKey ||
          activeScopeRef.current !== walletSourcesScope ||
          useWalletStore.getState().currentNetwork !== currentNetwork
        )
          return
        const attempts = selectedAssetRegistrationAttempts.current
        if (attempts?.key !== registrationKey || attempts.count >= 3) return
        selectedAssetRegistrationTimer.current = window.setTimeout(() => {
          selectedAssetRegistrationTimer.current = null
          if (
            selectedAssetRegistrationKey.current !== registrationKey ||
            activeScopeRef.current !== walletSourcesScope ||
            useWalletStore.getState().currentNetwork !== currentNetwork
          )
            return
          selectedAssetRegistrationKey.current = null
          setAssetRegistrationRetry(value => value + 1)
        }, attempts.count * 1500)
      })
  }, [
    selectedEvmAsset,
    portfolio,
    effectiveWalletId,
    effectiveAccountId,
    walletSourcesScope,
    currentNetwork,
    portfolioSnapshot.refresh,
    portfolioSnapshot.readLatest,
    assetRegistrationRetry
  ])
  const swapRefreshChainId = resolveSwapRefreshChainId(swap.tokenIn, receiveTargets)
  useEffect(() => {
    if (!swapRefreshChainId || !walletSourcesScope) return
    void portfolioSnapshot.refresh(false, {
      chainIds: [swapRefreshChainId],
      additionalChainIds: [swapRefreshChainId]
    })
  }, [swapRefreshChainId, walletSourcesScope, portfolioSnapshot.refresh])

  publishSwapPageFields({ executionSourceMode, fundingSource, mainWalletOwnedSource }, [
    'executionSourceMode',
    'fundingSource',
    'mainWalletOwnedSource'
  ])

  return {
    setSourceMode,
    destinationWalletActionMode,
    refreshShieldPortfolio,
    walletSourceQuoteTarget,
    walletOwnedSourceBase,
    sourcePrivateExecutionAddress,
    privateWalletOwnedSource,
    privateSwapRequested,
    zcashFundingBalance,
    zcashAvailableBalance,
    setDestinationMode,
    quotePurpose,
    crossChainPrivateSourceUnavailable,
    nearIncognitoFundingError,
    walletOwnedSource,
    walletSwapSourceTokens,
    walletSwapSourceBalances,
    isZecDestination,
    zecDestinationType,
    privateExecutionAddresses,
    supportsPrivateDestination,
    privateSwapDestinationCatalogs,
    isSelectablePrivateSource,
    privateSwapSourceTokens,
    privateWalletSwapSourceTokens,
    preferredSwapSourceAssetId
  }
}
