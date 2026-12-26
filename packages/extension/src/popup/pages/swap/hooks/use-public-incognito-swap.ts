import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { isZecToken } from '@/services/swap/intents/intents-api'
import type { RheaSwapQuoteView, RheaSwapReviewView } from '@/services/swap/rhea'
import { isRheaSwapQuoteFresh } from '@/services/swap/rhea/rhea-swap-quote-validity'
import { requiresOmniAccount } from '@/services/swap/rhea/rhea-swap-protocol'
import { findAssetPrice } from '@/core/prices'
import { findCatalogPrice } from '@/core/prices/catalog-price-identity'
import { getZcashChainId } from '@/core/chains/registry'
import { isBundledWalletAsset } from '@/core/prices/bundled-market-assets'
import { safeBig } from '@/lib/big'
import { useSwapPreferences } from '@/store/swap-store'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import {
  usePortfolioSnapshot,
  useZcashBalance,
  useZcashFundingOptions
} from '@/popup/hooks/usePortfolioSnapshot'
import {
  createSwapTokenPreferenceScope,
  getDefaultSwapSourceAssetId,
  resolveSwapTokenSelection,
  shouldWaitForSwapDestination
} from '@/services/swap/swap-token-selection'
import {
  canReverseSwapPair,
  isSameSwapTokenRouteIdentity,
  isSwapAssetOnEnabledChain
} from '@/services/swap/swap-catalog-loading'
import {
  getIncognito,
  getNetworkExecutionCapabilities
} from '@/services/account/account-networks-client'
import { useSwapState } from '@/popup/hooks/useSwapState'
import { useSwapPageSession } from '@/popup/pages/swap/hooks/use-swap-page-session'
import { useRheaSwapQuote } from '@/popup/hooks/useRheaSwapQuote'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { useSwapFormNetworkFee } from '@/popup/hooks/useSwapFormNetworkFee'
import { useFeeEstimate } from '@/popup/hooks/useFeeEstimate'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { useOmniTrade, type FinalizedOmniTrade } from '@/popup/hooks/useOmniTrade'
import {
  receiveTargetsClient,
  type AdditionalReceiveTargetsView
} from '@/services/account/receive-targets-client'
import {
  getQuoteDepositCapabilities,
  listWalletSwapSourceTokens,
  resolvePrivateQuoteAddress,
  resolveWalletOwnedQuoteAsset,
  resolveWalletQuoteReceiveTarget,
  resolveWalletSwapSourceToken,
  selectWalletOwnedQuoteAssetExecution
} from '@/services/swap/quote-deposit-transfer-client'
import {
  buildLiveSwapQuoteRequest,
  canEnableOrdinarySwapReceiveNetwork,
  createSwapQuoteRefreshTarget,
  isIncognitoSwapDestinationChain,
  isIncognitoSwapDestinationToken,
  isOrdinarySwapDestinationEnabled,
  isOrdinaryZcashSwapAmountInsufficient,
  isPrivateSwapDestinationSupported,
  isSelectableNearIncognitoSource,
  isSwapSourceAmountInsufficient,
  nearNativeSwapShortageMessage,
  nearNativeSwapSpendableRaw,
  resolveDisplayedNearSwapSettlement,
  resolveOrdinarySwapRecipientNotice,
  resolveSwapPrivateNetworks,
  shouldBuildOrdinaryLiveSwapQuote,
  type SwapSession
} from '@/services/swap/swap-page-model'
import {
  intentsAssetManagerClient,
  resolveManagedIntentsCatalogAsset
} from '@/services/tokens/intents-asset-manager-client'
import { buildZcashSwapRows } from '@/services/confidential/shield-swap-zec-sources'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import {
  nearGasStationPreviewFundingAmount,
  resolveGasPayerBalanceNotice,
  useGasStationCatalog,
  useGasStationFormFeeBalance
} from '@/popup/pages/gas-station/gas-panel'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import { formatSymbol } from '@/lib/format'
import { ZEC_DECIMALS } from '@/config/wallet'
import { getRheaSwapQuoteFailure, rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'
import { previewFeeZats, selectDepositFee } from '@/core/zcash/fee-policy'
import { resolveZcashTransferAvailability } from '@/services/send/transfer-availability'
import { getFundingAmountError } from '@/core/wallet/funding-balance'
import { getFundingAmountErrorCopy } from '@/services/send/zcash-send-validation'
import { estimateNearNativeSwapMaximum } from '@/services/send/transfer-maximum'
import {
  presentNearBalanceShortage,
  NO_SWAP_ROUTE_NOTICE
} from '@/services/swap/swap-quote-error-message'
import type { SwapQuoteRefreshTarget } from '@/services/swap/swap-page-model'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'

export function usePublicIncognitoSwap(
  entry: SwapSession | null,
  active: boolean,
  onOmniFinalized: (trade: FinalizedOmniTrade) => void
) {
  const domain = useSwapPageStore(state => state.domain)
  const { t } = useTranslation()
  const patch = useSwapPageStore(state => state.patch)
  const viewStep = useSwapPageStore(state => state.viewStep)
  const recoveringApproval = useSwapPageStore(state => state.recoveringApproval)
  const quote = useSwapPageStore(state => state.quote)
  const quoteKey = useSwapPageStore(state => state.quoteKey)
  const quoteMode = useSwapPreferences(state => state.quoteMode)
  const feeTier = useSettingsStore(state => state.feeTier)
  const networkFeeTier = useSwapPageStore(state => state.networkFeeTier)
  const activeEvmChainId = useSettingsStore(state => state.chainEndpointSettings.activeEvmChainId)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const { activeAccount, error: accountError } = useActiveAccountNetworks({
    retryOnError: true
  })
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const walletId = effective?.walletId ?? null
  const accountId = effective?.accountId ?? null
  const preferenceScope = createSwapTokenPreferenceScope(walletId, accountId, currentNetwork)
  const walletSourcesScope =
    walletId && accountId
      ? `${currentNetwork}:${walletId}:${accountId}:${chainEndpointRuntimeKey}`
      : null
  const portfolioSnapshot = usePortfolioSnapshot(walletId, accountId)
  const portfolio = portfolioSnapshot.model
  const gasCustomFee = useSwapPageStore(state => state.gasCustomFee)
  const zcashBalance = useZcashBalance(currentNetwork, walletId, accountId)
  const enabledChains = useMemo(
    () => activeAccount?.networks.map(network => network.chain),
    [activeAccount]
  )
  const incognito = getIncognito(activeAccount, currentNetwork)
  const privateExecutionAddresses = useMemo(
    () =>
      resolveSwapPrivateNetworks(incognito.transactionNetworks, __ENABLED_CHAIN_FEATURE_FLAGS__),
    [incognito.transactionNetworks]
  )
  const [params] = useSearchParams()
  const resumeApprovalId = params.get('resumeApproval')
  const session = useSwapPageSession(active ? preferenceScope : null)
  const scopeKey = useSwapPageStore(state => state.scopeKey)
  // Domain sync increments revision without creating a pair, so treat a missing pair as no draft.
  const useEntryPair = !session.state.pair || Boolean(resumeApprovalId)
  const requestedSourceAssetId = useEntryPair
    ? (params.get('assetId') ?? params.get('source'))
    : null
  const requestedDestinationAssetId = useEntryPair ? params.get('destination') : null
  const restoreSavedSwapPair =
    !requestedSourceAssetId && !requestedDestinationAssetId && !params.has('assetId')
  useEffect(() => {
    if (!active || (domain !== 'public' && domain !== 'private')) return
    if (session.state.domain !== domain) session.dispatch({ type: 'domain', domain })
    if (entry?.selection && !session.state.selection) {
      session.dispatch({ type: 'funding', selection: entry.selection })
    }
  }, [
    active,
    domain,
    entry?.selection,
    scopeKey,
    session.dispatch,
    session.state.domain,
    session.state.selection
  ])
  const [receiveTargets, setReceiveTargets] = useState<AdditionalReceiveTargetsView | null>(null)
  const [receiveTargetsReady, setReceiveTargetsReady] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const [nearWrapSpendableRaw, setNearWrapSpendableRaw] = useState<string | null>(null)
  const [nearNativeSwapHold, setNearNativeSwapHold] = useState<{
    readonly key: string
    readonly holdRaw: string
  } | null>(null)
  const sequence = useRef(0)
  const lastRequestedKey = useRef<string | null>(null)
  const reviewRefreshTarget = useRef<SwapQuoteRefreshTarget | null>(null)
  const autoReviewStartedScope = useRef<string | null>(null)
  const sourceMode: 'private' | 'main' = domain === 'private' ? 'private' : 'main'
  const purpose: 'private-swap' | 'wallet-swap' =
    domain === 'private' ? 'private-swap' : 'wallet-swap'

  useEffect(() => {
    if (!active || !walletId || !accountId) {
      setReceiveTargets(null)
      setReceiveTargetsReady(false)
      return
    }
    let cancelled = false
    setReceiveTargetsReady(false)
    void receiveTargetsClient
      .getAdditionalTargets({ keyDomainId: walletId, accountId: accountId })
      .then(targets => {
        if (!cancelled) {
          setReceiveTargets(targets)
          setReceiveTargetsReady(true)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReceiveTargets(null)
          setReceiveTargetsReady(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [active, accountId, walletId, walletSourcesScope])

  const defaultSwapChainId =
    activeAccount?.walletSource.kind === 'private-key'
      ? (activeAccount.networks.find(network => network.chain.id === activeEvmChainId)?.chain.id ??
        activeAccount.networks[0]?.chain.id)
      : undefined
  const privateSwapChainId =
    defaultSwapChainId && privateExecutionAddresses.has(defaultSwapChainId)
      ? defaultSwapChainId
      : privateExecutionAddresses.keys().next().value
  const swap = useSwapState(
    active && session.hydrated ? preferenceScope : null,
    {
      catalogScope: walletSourcesScope,
      enabledChains: enabledChains,
      enabledChainsError: accountError,
      sourceAssetId: requestedSourceAssetId,
      destinationAssetId: requestedDestinationAssetId,
      savedSourceAssetId: session.saved?.tokenInId,
      savedDestinationAssetId: session.saved?.tokenOutId,
      defaultSourceChainId:
        domain === 'private' && !session.saved ? privateSwapChainId : defaultSwapChainId
    },
    currentNetwork,
    active,
    session
  )

  const depositCapabilities = getQuoteDepositCapabilities(activeAccount, currentNetwork)
  const zcashOptions = useZcashFundingOptions(
    zcashBalance,
    currentAccount?.addresses,
    depositCapabilities.zcash.keySource,
    currentNetwork,
    depositCapabilities.zcash.bonsai
  )
  const prices = useAssetPrices(currentNetwork, active)
  const walletZecPrice = findAssetPrice(
    prices,
    `${getZcashChainId(currentNetwork)}/slip44:133`
  )?.priceUsd
  const { sources: zecSourceRows, destinations: zecDestinationRows } = useMemo(
    () => buildZcashSwapRows(zcashOptions, zcashBalance, currentNetwork, walletZecPrice),
    [currentNetwork, walletZecPrice, zcashBalance, zcashOptions]
  )
  const hasManagedZcashDestination = Boolean(
    currentAccount?.addresses.shielded &&
    currentAccount.addresses.transparent &&
    currentWalletId === activeAccount?.walletId &&
    currentAccountId === activeAccount.accountId &&
    activeAccount.networks.some(network => network.chain.family === 'zcash')
  )
  const fundingSource =
    domain === 'private'
      ? 'shielded'
      : session.state.selection?.kind === 'wallet'
        ? session.state.selection.fundingSource
        : 'shielded'
  const selectedZecSource = zecSourceRows.find(row => row.zcashFundingSource === fundingSource)
  const zcashSource =
    selectedZecSource?.option ?? zcashOptions.find(option => option.type === fundingSource)

  const selectedEvmAsset = useMemo(
    () =>
      swap.tokenIn ? resolveManagedIntentsCatalogAsset([swap.tokenIn], swap.tokenIn.assetId) : null,
    [swap.tokenIn]
  )
  const selectedAssetRegistrationKey = useRef<string | null>(null)
  const selectedAssetRegistrationAttempts = useRef<{ key: string; count: number } | null>(null)
  const selectedAssetRegistrationTimer = useRef<number | null>(null)
  const [assetRegistrationRetry, setAssetRegistrationRetry] = useState(0)
  useEffect(() => {
    if (
      !active ||
      !selectedEvmAsset ||
      selectedEvmAsset.management !== 'evm' ||
      !portfolio ||
      portfolio.assets.some(asset => asset.asset.id === selectedEvmAsset.assetId) ||
      !walletId ||
      !accountId ||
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
          useWalletStore.getState().currentNetwork !== currentNetwork
        )
          return
        const attempts = selectedAssetRegistrationAttempts.current
        if (attempts?.key !== registrationKey || attempts.count >= 3) return
        selectedAssetRegistrationTimer.current = window.setTimeout(() => {
          selectedAssetRegistrationTimer.current = null
          if (
            selectedAssetRegistrationKey.current !== registrationKey ||
            useWalletStore.getState().currentNetwork !== currentNetwork
          )
            return
          selectedAssetRegistrationKey.current = null
          setAssetRegistrationRetry(value => value + 1)
        }, attempts.count * 1500)
      })
    return () => {
      if (selectedAssetRegistrationTimer.current !== null) {
        window.clearTimeout(selectedAssetRegistrationTimer.current)
        selectedAssetRegistrationTimer.current = null
      }
    }
  }, [
    accountId,
    active,
    assetRegistrationRetry,
    currentNetwork,
    portfolio,
    portfolioSnapshot.readLatest,
    portfolioSnapshot.refresh,
    selectedEvmAsset,
    walletId,
    walletSourcesScope
  ])

  const walletOwnedBase = useMemo(
    () =>
      !swap.isZecSource && swap.tokenIn && portfolio
        ? resolveWalletOwnedQuoteAsset(swap.tokenIn, portfolio, receiveTargets)
        : null,
    [receiveTargets, portfolio, swap.isZecSource, swap.tokenIn]
  )
  const walletOwnedSource = useMemo(() => {
    if (!walletOwnedBase) return null
    if (sourceMode === 'private') {
      return selectWalletOwnedQuoteAssetExecution(
        walletOwnedBase,
        'private',
        privateExecutionAddresses
      )
    }
    return selectWalletOwnedQuoteAssetExecution(walletOwnedBase, 'main')
  }, [privateExecutionAddresses, sourceMode, walletOwnedBase])

  const destinationTarget = useMemo(
    () =>
      swap.tokenOut && portfolio
        ? resolveWalletQuoteReceiveTarget(swap.tokenOut, portfolio, receiveTargets)
        : null,
    [receiveTargets, portfolio, swap.tokenOut]
  )
  const destinationPrivateAddress = resolvePrivateQuoteAddress(
    destinationTarget,
    privateExecutionAddresses
  )
  const zecDestinationType = domain === 'private' ? 'shielded' : swap.addressType
  const reverseZecSelection = useCallback(() => {
    // switchTokens invokes this before the pair updates, so these sides are still pre-reverse.
    if (isZecToken(swap.tokenOut)) {
      session.dispatch({
        type: 'funding',
        selection: { kind: 'wallet', fundingSource: zecDestinationType }
      })
    }
    if (swap.isZecSource && domain === 'public') swap.setAddressType(fundingSource)
  }, [
    domain,
    fundingSource,
    session,
    swap.isZecSource,
    swap.setAddressType,
    swap.tokenOut,
    zecDestinationType
  ])
  const recipientAddress = isZecToken(swap.tokenOut)
    ? (zcashOptions.find(option => option.type === zecDestinationType)?.address ?? '')
    : domain === 'private'
      ? (destinationPrivateAddress ?? '')
      : (destinationTarget?.address ?? '')
  const refundAddress = swap.isZecSource
    ? (selectedZecSource?.refundAddress ?? zcashSource?.address ?? '')
    : (walletOwnedSource?.refundAddress ?? '')
  const reverseUnavailableReason =
    !swap.tokenIn || !swap.tokenOut
      ? null
      : !refundAddress
        ? t('swap.walletSourceRequired')
        : !isZecToken(swap.tokenOut) && !destinationTarget
          ? t('swap.noReceiveAccount')
          : swap.isZecSource &&
              !activeAccount?.networks.some(network => network.chain.family === 'zcash')
            ? t('swap.noZcashAccount')
            : domain === 'private' && !swap.isZecSource && !walletOwnedSource
              ? t('swap.noIncognitoSource')
              : domain === 'private' && !isZecToken(swap.tokenOut) && !destinationPrivateAddress
                ? t('swap.noIncognitoRecipient')
                : isZecToken(swap.tokenOut) &&
                    (getFundingSourceUnavailableReason(
                      depositCapabilities.zcash.keySource,
                      zecDestinationType
                    ) ||
                      !zcashOptions.some(
                        option => option.type === zecDestinationType && option.address
                      ))
                  ? t('swap.noZcashSource')
                  : domain === 'private' &&
                      (!isIncognitoSwapDestinationChain(swap.tokenOut, swap.tokenIn) ||
                        !isIncognitoSwapDestinationToken(swap.tokenOut))
                    ? t('swap.destinationUnsupported')
                    : !canReverseSwapPair(swap.tokenIn, swap.tokenOut, enabledChains)
                      ? t('swap.reverseSourceUnavailable')
                      : null

  const nearSettlement = resolveDisplayedNearSwapSettlement(swap.tokenIn, swap.tokenOut)
  const nearDirectExchange =
    nearSettlement?.kind === 'direct-wrap' || nearSettlement?.kind === 'direct-unwrap'

  const liveQuoteRequest = useMemo(() => {
    if (
      !active ||
      currentNetwork !== 'mainnet' ||
      !shouldBuildOrdinaryLiveSwapQuote(nearSettlement)
    )
      return null
    return buildLiveSwapQuoteRequest({
      tokenIn: swap.tokenIn,
      tokenOut: swap.tokenOut,
      amountIn: swap.amountIn,
      slippage: swap.slippage,
      quoteMode,
      refundAddress,
      recipientAddress,
      zcashFundingSource: swap.isZecSource ? fundingSource : undefined,
      ...(domain === 'private' && !isZecToken(swap.tokenOut)
        ? { privateRecipientAddress: destinationPrivateAddress ?? '' }
        : {}),
      blocked:
        !swap.selectionReady ||
        swap.tokenIn?.isDisplaySeed === true ||
        swap.tokenOut?.isDisplaySeed === true ||
        !recipientAddress ||
        !refundAddress ||
        (domain === 'private' &&
          Boolean(
            swap.tokenOut &&
            (!isIncognitoSwapDestinationChain(swap.tokenOut, swap.tokenIn) ||
              !isIncognitoSwapDestinationToken(swap.tokenOut))
          ))
    })
  }, [
    active,
    destinationPrivateAddress,
    domain,
    fundingSource,
    nearDirectExchange,
    nearSettlement,
    quoteMode,
    recipientAddress,
    refundAddress,
    currentNetwork,
    swap.amountIn,
    swap.isZecSource,
    swap.selectionReady,
    swap.slippage,
    swap.tokenIn,
    swap.tokenOut
  ])

  const setQuote = useCallback(
    (value: RheaSwapQuoteView | null) => patch({ quote: value }),
    [patch]
  )
  const setReview = useCallback(
    (value: RheaSwapReviewView | null) => patch({ review: value }),
    [patch]
  )
  const setQuoteKey = useCallback((key: string | null) => patch({ quoteKey: key }), [patch])
  const setAmountOut = useCallback(
    (amount: string) => {
      swap.setAmountOut(amount)
      patch({ amountOut: amount })
    },
    [patch, swap.setAmountOut]
  )
  const setDepositAddress = useCallback(
    (address: string) => {
      swap.setDepositAddress(address)
      patch({ depositAddress: address })
    },
    [patch, swap.setDepositAddress]
  )
  const setQuoteError = useCallback(
    (message: string | null) => {
      swap.setQuoteError(message)
      patch({ quoteError: message })
    },
    [patch, swap.setQuoteError]
  )
  const setQuoteRetryable = useCallback(
    (retryable: boolean) => patch({ quoteRetryable: retryable }),
    [patch]
  )
  const setIsQuoting = useCallback(
    (quoting: boolean) => {
      swap.setIsQuoting(quoting)
      patch({ quoting })
    },
    [patch, swap.setIsQuoting]
  )
  const setTransferPreparationError = useCallback(
    (message: string | null) => patch({ preparationError: message }),
    [patch]
  )

  useRheaSwapQuote({
    viewStep:
      viewStep === 'progress'
        ? 'input'
        : viewStep === 'approval-pending'
          ? 'approval-pending'
          : viewStep,
    recoveringApproval,
    scopeKey: walletSourcesScope ?? '',
    request: liveQuoteRequest,
    purpose,
    fundingSource: swap.isZecSource ? fundingSource : undefined,
    refreshTick,
    currentQuote: quote,
    currentKey: quoteKey,
    outputDecimals: swap.tokenOut?.decimals,
    immediate: false,
    sequence,
    lastRequestedKey,
    reviewRefreshTarget,
    autoReviewStartedScope,
    setQuote,
    setReview,
    setQuoteKey,
    setAmountOut,
    setDepositAddress,
    setQuoteError,
    setQuoteRetryable,
    setIsQuoting,
    setTransferPreparationError
  })

  useEffect(() => {
    if (!active || !nearDirectExchange) return
    swap.setAmountOut(swap.amountIn)
    patch({ amountOut: swap.amountIn, rate: '1', quoting: false, quoteError: null })
  }, [active, nearDirectExchange, patch, swap.amountIn, swap.setAmountOut])

  const nearWrapSender =
    walletOwnedSource?.family === 'near' ? walletOwnedSource.refundAddress : null
  useEffect(() => {
    if (nearSettlement?.kind !== 'direct-wrap' || !nearWrapSender) {
      setNearWrapSpendableRaw(null)
      return
    }
    let cancelled = false
    void rheaSwapClient
      .readNearWrapExchangeSpendable(nearWrapSender, 'direct-wrap')
      .then(raw => {
        if (!cancelled) setNearWrapSpendableRaw(raw)
      })
      .catch(() => {
        if (!cancelled) setNearWrapSpendableRaw(null)
      })
    return () => {
      cancelled = true
    }
  }, [nearSettlement?.kind, nearWrapSender])

  const nearNativeSwapHoldEligible =
    active &&
    !nearDirectExchange &&
    walletOwnedSource?.family === 'near' &&
    swap.tokenIn?.isNative === true &&
    walletOwnedSource.asset.asset.kind === 'native'
  const nearNativeSwapAvailableRaw =
    nearNativeSwapHoldEligible && walletOwnedSource
      ? walletOwnedSource.asset.balance.availableRaw
      : null
  const nearNativeSwapHoldKey =
    nearNativeSwapHoldEligible &&
    swap.tokenIn &&
    swap.tokenOut &&
    refundAddress &&
    recipientAddress &&
    nearNativeSwapAvailableRaw
      ? JSON.stringify([
          swap.tokenIn.assetId,
          swap.tokenIn.isNative,
          swap.tokenOut.assetId,
          swap.tokenOut.isNative,
          refundAddress,
          recipientAddress,
          nearNativeSwapAvailableRaw,
          purpose,
          sourceMode
        ])
      : null
  useEffect(() => {
    if (!nearNativeSwapHoldKey || !swap.tokenIn || !swap.tokenOut || !nearNativeSwapAvailableRaw) {
      setNearNativeSwapHold(null)
      return
    }
    let cancelled = false
    setNearNativeSwapHold(null)
    void estimateNearNativeSwapMaximum({
      availableRaw: nearNativeSwapAvailableRaw,
      tokenIn: swap.tokenIn,
      tokenOut: swap.tokenOut,
      sender: refundAddress,
      recipient: recipientAddress,
      purpose,
      executionMode: sourceMode,
      confidential: domain === 'private' || sourceMode === 'private',
      slippageBps: Math.round(swap.slippage * 100),
      quoteMode
    })
      .then(result => {
        if (!cancelled)
          setNearNativeSwapHold({ key: nearNativeSwapHoldKey, holdRaw: result.holdRaw })
      })
      .catch(() => {
        if (!cancelled) setNearNativeSwapHold(null)
      })
    return () => {
      cancelled = true
    }
  }, [
    domain,
    nearNativeSwapAvailableRaw,
    nearNativeSwapHoldKey,
    purpose,
    quoteMode,
    recipientAddress,
    refundAddress,
    sourceMode,
    swap.slippage,
    swap.tokenIn,
    swap.tokenOut
  ])
  const nearNativeSwapHoldRaw =
    nearNativeSwapHoldKey && nearNativeSwapHold?.key === nearNativeSwapHoldKey
      ? nearNativeSwapHold.holdRaw
      : null
  const nearNativeSwapSpendable =
    nearNativeSwapAvailableRaw !== null
      ? nearNativeSwapSpendableRaw(nearNativeSwapAvailableRaw, nearNativeSwapHoldRaw)
      : null
  const walletAmountRaw = useMemo(() => {
    if (!walletOwnedSource || !swap.amountIn) return null
    try {
      return parseDisplayUnitAmount(swap.amountIn, walletOwnedSource.asset.metadata.decimals)
    } catch {
      return null
    }
  }, [swap.amountIn, walletOwnedSource])

  const sourceCapabilities = getNetworkExecutionCapabilities(
    activeAccount,
    walletOwnedSource?.chain.chain.id,
    sourceMode,
    currentNetwork
  )
  const gasStationChainId =
    walletOwnedSource?.family === 'evm' || walletOwnedSource?.family === 'near'
      ? walletOwnedSource.chain.chain.id
      : ''
  const gasStationCatalog = useGasStationCatalog({
    chainId: gasStationChainId,
    family: walletOwnedSource?.family
  })
  const formFee = useSwapFormNetworkFee({
    purpose: active ? purpose : null,
    quote,
    quoteKey,
    liveQuoteKey: liveQuoteRequest?.key ?? null,
    swapType: liveQuoteRequest?.request.swapType ?? 'EXACT_INPUT',
    requestedAmount: liveQuoteRequest?.amount,
    tokenIn: swap.tokenIn,
    tokenOut: swap.tokenOut,
    portfolio: portfolio,
    walletOwnedSource,
    isZecSource: swap.isZecSource,
    executionMode: sourceMode,
    feeTier: networkFeeTier,
    customFee: gasCustomFee,
    stationPaysGas: gasStationCatalog.supported,
    gasStationCatalogLoading: gasStationCatalog.loading,
    capabilities: sourceCapabilities,
    setDepositAddress
  })

  const estimateDeposit = useCallback(
    (
      tier: NonNullable<typeof feeTier>,
      to = swap.depositAddress,
      _debug?: string,
      amount = swap.amountIn
    ) => {
      if (!zcashSource) throw new Error('Select a Zcash funding source.')
      return zcashWalletRuntimeClient.estimateDeposit({
        sourceAddress: zcashSource.address,
        fundingSource,
        amount,
        to,
        feeTier: tier
      })
    },
    [fundingSource, swap.amountIn, swap.depositAddress, zcashSource]
  )
  const feeEstimate = useFeeEstimate({
    type: 'send',
    to: swap.depositAddress,
    amount: swap.amountIn,
    fundingSource,
    feeTier,
    enabled: active && swap.isZecSource && Boolean(zcashSource?.address && swap.depositAddress),
    estimate: estimateDeposit
  })
  const standardFeeZats = previewFeeZats('standard', feeEstimate.feeByTier.standard)
  const selectedFeeZats = previewFeeZats(feeTier, feeEstimate.feeByTier[feeTier])
  const zcashAvailability = resolveZcashTransferAvailability({
    availableBalance: swap.isZecSource ? (zcashSource?.available ?? '0') : '0',
    feeAlreadyReservedZats: 0,
    selectedFeeZats,
    standardFeeZats
  })
  const spendable = swap.isZecSource
    ? zcashAvailability.amount
    : walletOwnedSource
      ? formatBaseUnitDecimalAmount(
          nearSettlement?.kind === 'direct-wrap' && nearWrapSpendableRaw
            ? nearWrapSpendableRaw
            : (nearNativeSwapSpendable ?? walletOwnedSource.asset.balance.availableRaw),
          walletOwnedSource.asset.metadata.decimals
        )
      : '0'
  const maximum = useMaximumSelection({
    scope: walletSourcesScope ?? currentNetwork,
    priceUsd: swap.tokenIn
      ? findCatalogPrice(swap.prices, swap.tokenIn, currentNetwork)?.priceUsd
      : undefined,
    reserve: swap.isZecSource
      ? {
          family: 'zcash',
          availableRaw:
            zcashBalance && zcashSource?.address
              ? parseDisplayUnitAmount(zcashAvailability.amount, ZEC_DECIMALS)
              : null,
          decimals: ZEC_DECIMALS
        }
      : walletOwnedSource
        ? {
            family: walletOwnedSource.family,
            availableRaw:
              nearSettlement?.kind === 'direct-wrap'
                ? nearWrapSpendableRaw
                : nearNativeSwapHoldEligible
                  ? nearNativeSwapSpendable
                  : walletOwnedSource.asset.balance.availableRaw,
            decimals: walletOwnedSource.asset.metadata.decimals,
            payFeeFromAsset:
              nearDirectExchange || nearNativeSwapHoldEligible
                ? false
                : walletOwnedSource.asset.asset.kind === 'native'
          }
        : undefined,
    amount: swap.amountIn,
    onAmountChange: amount => swap.updateAmountIn(amount)
  })
  const gasPayer = useSwapPageStore(state => state.gasPayer)
  const previewFormNearFundingAmount =
    formFee.near && walletOwnedSource?.family === 'near'
      ? nearGasStationPreviewFundingAmount({
          nativeBalance: walletOwnedSource.networkFeeAsset.balance.availableRaw,
          nativePrincipal:
            walletOwnedSource.asset.asset.kind === 'native' ? (walletAmountRaw ?? '0') : '0',
          maximumNetworkFee: formFee.near.maximumNetworkFee,
          storageReserve: formFee.near.storageReserve,
          attachedDeposits: formFee.near.attachedDeposits
        })
      : null
  const swapStationFeeAmountRaw =
    walletOwnedSource?.family === 'near'
      ? (previewFormNearFundingAmount ?? formFee.near?.amountRaw ?? null)
      : (formFee.evm?.amountRaw ?? null)
  const swapStationFee = useGasStationFormFeeBalance({
    enabled: active && gasStationCatalog.supported && Boolean(swapStationFeeAmountRaw),
    walletId,
    networkMode: currentNetwork,
    chainId: gasStationChainId,
    feeAmountRaw: swapStationFeeAmountRaw,
    feeLoading: formFee.loading,
    nativeDecimals: walletOwnedSource?.networkFeeAsset.metadata.decimals,
    l1FeeWei: formFee.evm?.feeEstimate.l1FeeWei,
    payer: gasPayer
  })
  const swapGasBalanceNotice =
    ((walletOwnedSource?.family === 'evm' && formFee.evm) ||
      (walletOwnedSource?.family === 'near' && formFee.near)) &&
    !formFee.loading &&
    formFee.review?.quoteHandle === quote?.quoteHandle
      ? resolveGasPayerBalanceNotice(
          {
            payer: gasStationCatalog.supported ? gasPayer : 'token',
            nativeSymbol: formatSymbol(walletOwnedSource.networkFeeAsset.metadata.symbol),
            nativeAvailableRaw: walletOwnedSource.networkFeeAsset.balance.availableRaw,
            feeRaw:
              walletOwnedSource.family === 'near'
                ? (previewFormNearFundingAmount ?? formFee.near!.amountRaw)
                : formFee.evm!.amountRaw,
            l1FeeWei: formFee.evm?.feeEstimate.l1FeeWei,
            stationAvailable: swapStationFee.available,
            stationFreezeUsd: swapStationFee.freezeUsd
          },
          t
        )
      : null

  const omniSelected = Boolean(
    active &&
    domain === 'public' &&
    quote &&
    liveQuoteRequest &&
    requiresOmniAccount(quote.router, liveQuoteRequest.request)
  )
  const omni = useOmniTrade(
    omniSelected && viewStep === 'input' ? (quote?.quoteHandle ?? null) : null,
    liveQuoteRequest?.request,
    onOmniFinalized
  )

  const sourceTokens = useMemo(() => {
    const listed = listWalletSwapSourceTokens(swap.sourceTokens, portfolio, receiveTargets, {
      includeZcash: Boolean(currentAccount?.addresses)
    })
    if (domain !== 'private') return listed
    return listed.filter(token => {
      if (isZecToken(token)) return Boolean(currentAccount?.addresses.shielded)
      if (!portfolio) return false
      const target = resolveWalletQuoteReceiveTarget(token, portfolio, receiveTargets)
      if (token.blockchain === 'near') {
        return isSelectableNearIncognitoSource({
          blockchain: token.blockchain,
          privateExecutionAddress: resolvePrivateQuoteAddress(target, privateExecutionAddresses),
          mainAddress: target?.address
        })
      }
      return Boolean(target && resolvePrivateQuoteAddress(target, privateExecutionAddresses))
    })
  }, [
    currentAccount,
    domain,
    portfolio,
    privateExecutionAddresses,
    receiveTargets,
    swap.sourceTokens
  ])

  const destinationTokens = useMemo(() => {
    const tokens = [...swap.destinationTokens].filter(token =>
      isOrdinarySwapDestinationEnabled(token, enabledChains, currentNetwork)
    )
    if (domain !== 'private') return tokens
    return tokens.filter(
      token =>
        isIncognitoSwapDestinationChain(token, swap.tokenIn) &&
        isIncognitoSwapDestinationToken(token) &&
        isPrivateSwapDestinationSupported(
          token,
          portfolio,
          receiveTargets,
          privateExecutionAddresses,
          'private',
          currentAccount?.addresses
        )
    )
  }, [
    currentAccount,
    currentNetwork,
    domain,
    enabledChains,
    portfolio,
    privateExecutionAddresses,
    receiveTargets,
    swap.destinationTokens,
    swap.tokenIn
  ])

  const requestedSourceToken = useMemo(() => {
    if (!requestedSourceAssetId) return null
    if (!isSwapAssetOnEnabledChain(requestedSourceAssetId, enabledChains)) return null
    const catalogToken = swap.sourceTokens.find(token => token.assetId === requestedSourceAssetId)
    if (catalogToken) return catalogToken
    return (
      resolveWalletSwapSourceToken(
        requestedSourceAssetId,
        swap.sourceTokens,
        portfolio,
        receiveTargets
      ) ?? null
    )
  }, [enabledChains, portfolio, receiveTargets, requestedSourceAssetId, swap.sourceTokens])
  const appliedPairKey = useRef<string | null>(null)

  useEffect(() => {
    if (!active || !session.hydrated || !swap.selectionReady || resumeApprovalId) return
    if (swap.catalogError && !requestedSourceToken && !session.saved) return
    const savedSelection = restoreSavedSwapPair ? session.saved : undefined
    const resolved = resolveSwapTokenSelection({
      tokens: swap.sourceTokens,
      sourceTokens: swap.sourceTokens,
      sameChainDestinationTokens: destinationTokens,
      crossChainDestinationTokens: destinationTokens,
      walletSourceTokens: sourceTokens,
      savedSelection,
      preserveSavedSelection: restoreSavedSwapPair,
      requestedSourceAssetId: requestedSourceToken?.assetId ?? requestedSourceAssetId,
      requestedDestinationAssetId,
      selectedSourceAssetId: restoreSavedSwapPair ? null : swap.selectedSourceAssetId,
      preferredSourceAssetId: getDefaultSwapSourceAssetId(
        domain === 'private' ? sourceTokens : swap.sourceTokens
      ),
      allowUnownedDefaultSource: !swap.catalogError,
      preferStableDestination: domain === 'private',
      enabledChains
    })
    if (!resolved?.tokenIn) return
    const { tokenIn, tokenOut } = resolved
    if (
      shouldWaitForSwapDestination({
        loading: swap.destinationTokensLoading,
        savedDestinationAssetId: requestedDestinationAssetId ?? savedSelection?.tokenOutId,
        resolvedDestinationAssetId: tokenOut?.assetId
      })
    ) {
      return
    }
    const key = `${tokenIn.assetId}:${tokenOut?.assetId ?? ''}:${swap.catalogError}`
    if (
      appliedPairKey.current === key &&
      isSameSwapTokenRouteIdentity(swap.tokenIn, tokenIn) &&
      isSameSwapTokenRouteIdentity(swap.tokenOut, tokenOut)
    ) {
      return
    }
    appliedPairKey.current = key
    swap.setTokenPair(tokenIn, tokenOut)
  }, [
    active,
    destinationTokens,
    domain,
    enabledChains,
    requestedDestinationAssetId,
    requestedSourceAssetId,
    requestedSourceToken,
    restoreSavedSwapPair,
    resumeApprovalId,
    session.hydrated,
    session.saved,
    sourceTokens,
    swap.catalogError,
    swap.destinationTokensLoading,
    swap.selectedSourceAssetId,
    swap.selectionReady,
    swap.setTokenPair,
    swap.sourceTokens,
    swap.tokenIn,
    swap.tokenOut
  ])

  useEffect(() => {
    if (!active) {
      patch({ tokensLoading: false, destinationLoading: false })
      return
    }
    const zcashAmountError = swap.isZecSource
      ? isOrdinaryZcashSwapAmountInsufficient({
          amount: swap.amountIn,
          available: zcashSource?.available ?? '0',
          pending: zcashSource?.pending ?? '0',
          spendable: zcashAvailability.amount
        })
      : false
    const insufficient = swap.isZecSource
      ? Boolean(swap.amountIn) && zcashAmountError
      : isSwapSourceAmountInsufficient({
          isZecSource: false,
          amount: swap.amountIn,
          amountRaw: walletAmountRaw,
          sourceAvailableRaw: walletOwnedSource?.asset.balance.availableRaw ?? null,
          ...(nearNativeSwapSpendable !== null
            ? { sourceSpendableRaw: nearNativeSwapSpendable }
            : nearSettlement?.kind === 'direct-wrap' && nearWrapSpendableRaw
              ? { sourceSpendableRaw: nearWrapSpendableRaw }
              : {}),
          sourceSelected: Boolean(swap.tokenIn),
          zcashAvailable: zcashAvailability.amount
        })
    const selectedFee = selectDepositFee(feeEstimate, feeTier)
    const ordinaryFormFeePending =
      !swap.isZecSource &&
      !nearDirectExchange &&
      Boolean(quote) &&
      (formFee.loading ||
        Boolean(formFee.error) ||
        (formFee.required && !formFee.ready) ||
        Boolean(swapGasBalanceNotice))
    const zecFeePending =
      swap.isZecSource && Boolean(quote) && (!swap.depositAddress || !selectedFee.ready)
    const quoteReady = nearDirectExchange
      ? Boolean(
          walletOwnedSource?.family === 'near' &&
          swap.tokenIn &&
          swap.tokenOut &&
          safeBig(swap.amountIn).gt(0) &&
          !insufficient &&
          !swap.isQuoting
        )
      : Boolean(
          (swap.isZecSource || walletOwnedSource) &&
          liveQuoteRequest &&
          quote &&
          quoteKey === liveQuoteRequest.key &&
          isRheaSwapQuoteFresh(quote) &&
          !swap.isQuoting &&
          !ordinaryFormFeePending &&
          !zecFeePending
        )
    const recipientNotice = resolveOrdinarySwapRecipientNotice({
      tokenOut: swap.tokenOut,
      recipientAddress,
      destinationLoading: swap.destinationTokensLoading,
      selectionReady: swap.selectionReady,
      network: currentNetwork,
      receiveTargetsReady
    })
    const quoteSelectionSettled =
      swap.selectionReady &&
      !swap.catalogError &&
      !swap.areTokensLoading &&
      !swap.destinationTokensLoading &&
      receiveTargetsReady
    const missingQuoteRoute =
      !nearDirectExchange &&
      nearSettlement?.kind !== 'unavailable' &&
      quoteSelectionSettled &&
      !insufficient &&
      safeBig(swap.amountIn).gt(0) &&
      Boolean(swap.tokenOut) &&
      !liveQuoteRequest
    const storeState = useSwapPageStore.getState()
    const currentSwapFeeError =
      storeState.swapFeeError &&
      quoteReady &&
      storeState.swapFeeError.quoteHandle === quote?.quoteHandle
        ? storeState.swapFeeError
        : null
    const canRetryWithLowFee = currentSwapFeeError !== null && networkFeeTier !== 'low'
    const nearNativeSwapShortageNotice =
      nearNativeSwapHoldEligible && nearNativeSwapAvailableRaw !== null
        ? presentNearBalanceShortage(
            nearNativeSwapShortageMessage({
              availableRaw: nearNativeSwapAvailableRaw,
              amountRaw: walletAmountRaw,
              holdRaw: nearNativeSwapHoldRaw
            }),
            t
          )
        : null
    const zcashAmountErrorCopy = swap.isZecSource
      ? getFundingAmountErrorCopy(
          getFundingAmountError(
            swap.amountIn,
            { available: zcashSource?.available ?? '0', pending: zcashSource?.pending ?? '0' },
            zcashAvailability.amount
          ),
          t
        )
      : undefined
    const quoteError = recipientNotice
      ? t(`swap.${recipientNotice}`)
      : missingQuoteRoute || nearSettlement?.kind === 'unavailable'
        ? NO_SWAP_ROUTE_NOTICE
        : (storeState.reverseError ??
          currentSwapFeeError?.message ??
          swapGasBalanceNotice ??
          formFee.error ??
          swap.quoteError)
    patch({
      tokenIn: swap.tokenIn,
      tokenOut: swap.tokenOut,
      sourceTokens,
      destinationTokens,
      amountIn: swap.amountIn,
      amountOut: nearDirectExchange ? swap.amountIn : swap.amountOut,
      fromFiat: swap.fromFiat,
      toFiat: swap.toFiat,
      rate: nearDirectExchange ? '1' : swap.rate,
      slippage: swap.slippage,
      catalogError: Boolean(swap.catalogError),
      tokensLoading: swap.areTokensLoading,
      destinationLoading: swap.destinationTokensLoading,
      recipientAddress,
      refundAddress,
      isZecSource: swap.isZecSource,
      isZecDestination: isZecToken(swap.tokenOut),
      sourceBadge: swap.isZecSource ? fundingSource : domain === 'private' ? 'Incognito' : 'Public',
      destinationBadge: isZecToken(swap.tokenOut)
        ? zecDestinationType
        : domain === 'private'
          ? 'Incognito'
          : 'Public',
      destinationIsConfidential: false,
      spendableBalance: spendable,
      availableBalance: swap.isZecSource ? (zcashSource?.available ?? spendable) : spendable,
      pendingBalance: swap.isZecSource ? (zcashSource?.pending ?? '0') : '0',
      fundingSource: swap.isZecSource ? fundingSource : null,
      zecDestinationType,
      insufficient,
      insufficientMessage: zcashAmountErrorCopy ?? nearNativeSwapShortageNotice ?? null,
      canGetQuote: quoteReady && !insufficient,
      canSwitchTokens: Boolean(
        swap.tokenIn && swap.tokenOut && !swap.isSwitchingTokens && !reverseUnavailableReason
      ),
      reverseUnavailableReason,
      quoting: swap.isQuoting,
      quoteError,
      providerName: quote?.router,
      routerName: quote?.routerName,
      providerAlternatives: quote?.alternatives ?? [],
      providerSelectedAmountRaw: quote?.estimatedOut,
      providerIsBestPrice: Boolean(
        quote &&
        isRheaSwapQuoteFresh(quote) &&
        (quote.alternatives ?? []).every(
          route => BigInt(quote.estimatedOut) >= BigInt(route.estimatedOut)
        )
      ),
      showProviderCard: true,
      maxDisabled: maximum.selectableAmount === null,
      maxDisabledReason:
        maximum.selectableAmount === null
          ? t('swap.noBalance')
          : !recipientAddress
            ? t('swap.receiveUnavailable')
            : null,
      appFee:
        quote?.appFeeBps && liveQuoteRequest && quoteKey === liveQuoteRequest.key
          ? { sourceAmountRaw: liveQuoteRequest.amount, bps: quote.appFeeBps }
          : null,
      feeIsApproximate:
        swap.isZecSource &&
        !feeEstimate.loading &&
        feeEstimate.feeByTier.standard === null &&
        feeEstimate.feeByTier.fast === null,
      retryQuoteLabel: canRetryWithLowFee && !storeState.reverseError ? t('swap.lowFee') : null,
      quoteRetryable: storeState.reverseError
        ? true
        : canRetryWithLowFee || storeState.quoteRetryable,
      pickerKind: 'catalog',
      zecSourceRows,
      zecDestinationRows: hasManagedZcashDestination ? zecDestinationRows : [],
      canEnableReceiveNetwork: canEnableOrdinarySwapReceiveNetwork({
        tokenOut: swap.tokenOut,
        enabledChains,
        bonsai: depositCapabilities.zcash.bonsai,
        walletId,
        accountId,
        network: currentNetwork
      }),
      connectRequired: false,
      omniDialog: omni.dialog,
      gasStationSupported: gasStationCatalog.supported,
      gasChainId: gasStationChainId,
      gasFamily:
        walletOwnedSource?.family === 'evm' || walletOwnedSource?.family === 'near'
          ? walletOwnedSource.family
          : null,
      gasFeeAmountRaw: formFee.evm?.amountRaw ?? formFee.near?.amountRaw ?? null,
      gasFeeLoading: formFee.loading,
      gasNativeDecimals: walletOwnedSource?.networkFeeAsset.metadata.decimals ?? 18,
      gasNativeSymbol: walletOwnedSource?.networkFeeAsset.metadata.symbol ?? '',
      gasFeeSelection: formFee.evm?.feeSelection ?? null
    })
  }, [
    accountId,
    active,
    currentNetwork,
    depositCapabilities.zcash.bonsai,
    destinationTokens,
    domain,
    enabledChains,
    fundingSource,
    hasManagedZcashDestination,
    liveQuoteRequest,
    maximum.selectableAmount,
    nearDirectExchange,
    nearNativeSwapAvailableRaw,
    nearNativeSwapHoldEligible,
    nearNativeSwapHoldRaw,
    nearNativeSwapSpendable,
    nearSettlement,
    nearWrapSpendableRaw,
    networkFeeTier,
    omni.dialog,
    patch,
    quote,
    quoteKey,
    receiveTargetsReady,
    recipientAddress,
    refundAddress,
    reverseUnavailableReason,
    sourceTokens,
    spendable,
    swap,
    swapGasBalanceNotice,
    walletAmountRaw,
    zcashAvailability.amount,
    zcashSource,
    zecDestinationType,
    feeEstimate,
    feeTier,
    formFee,
    gasStationCatalog.supported,
    gasStationChainId,
    walletId,
    walletOwnedSource,
    zecDestinationRows,
    zecSourceRows,
    t
  ])

  return {
    swap,
    liveQuoteRequest,
    walletOwnedSource,
    sourceMode,
    fundingSource,
    zcashSource,
    selectedZecSource,
    recipientAddress,
    refundAddress,
    reverseZecSelection,
    formFee,
    feeEstimate,
    estimateDeposit,
    maximum,
    sourceTokens,
    destinationTokens,
    receiveTargets,
    refreshQuote: () => {
      if (useSwapPageStore.getState().viewStep === 'review') {
        // The quote hook ignores review-step ticks unless this target is set.
        const target = createSwapQuoteRefreshTarget(liveQuoteRequest)
        if (!target) return
        reviewRefreshTarget.current = target
        patch({ preparationError: null })
      } else {
        reviewRefreshTarget.current = null
      }
      setRefreshTick(value => value + 1)
    },
    selectProviderRoute: async (routeIndex: number) => {
      if (
        !quote ||
        !swap.tokenOut ||
        !liveQuoteRequest ||
        quoteKey !== liveQuoteRequest.key ||
        !isRheaSwapQuoteFresh(quote)
      )
        return
      const tokenOut = swap.tokenOut
      const requestSequence = ++sequence.current
      swap.setIsQuoting(true)
      swap.setQuoteError(null)
      patch({ quoting: true, quoteError: null })
      try {
        const selected = await rheaSwapClient.selectRoute(quote.quoteHandle, routeIndex)
        if (requestSequence !== sequence.current) {
          void rheaSwapClient.discard(selected.quoteHandle).catch(() => {})
          return
        }
        patch({ quote: selected })
        swap.setAmountOut(formatBaseUnitDecimalAmount(selected.estimatedOut, tokenOut.decimals))
        patch({
          amountOut: formatBaseUnitDecimalAmount(selected.estimatedOut, tokenOut.decimals)
        })
      } catch (error) {
        if (requestSequence === sequence.current) {
          patch({ quote: null, quoteKey: null, amountOut: '' })
          swap.setAmountOut('')
          const quoteFailure = getRheaSwapQuoteFailure(error)
          patch({ quoteRetryable: quoteFailure.retryable, quoteError: quoteFailure.message })
          swap.setQuoteError(quoteFailure.message)
        }
      } finally {
        if (requestSequence === sequence.current) {
          swap.setIsQuoting(false)
          patch({ quoting: false })
        }
      }
    },
    omni,
    omniSelected,
    nearDirectExchange,
    sourceCapabilities,
    sequence,
    reviewRefreshTarget,
    purpose,
    session,
    customFee: gasCustomFee
  }
}
