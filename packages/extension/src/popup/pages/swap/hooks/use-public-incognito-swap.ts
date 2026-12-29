import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { isZecToken } from '@/core/chains/swap-token-catalog'

import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import { requiresOmniAccount } from '@/services/clients/crosschain-dex/protocol'
import { findAssetPrice } from '@/core/prices'
import { findCatalogPrice } from '@/services/tokens/catalog-price-identity'
import { getZcashChainId } from '@/core/chains/registry'
import { isBundledWalletAsset } from '@/core/prices/bundled-market-assets'
import { safeBig } from '@/lib/big'
import { useSwapPreferences } from '@/store/swap-store'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import {
  getDefaultSwapSourceAssetId,
  isSameSavedSwapHolding,
  matchesSavedSwapHolding,
  presentSharedSwapPair,
  resolveSharedSwapPair,
  resolveSwapTokenSelection,
  shouldWaitForSwapDestination
} from '@/services/swap/swap-token-selection'
import {
  canReverseSwapPair,
  getSwapCatalogChainForAsset,
  isSameSwapTokenRouteIdentity,
  isSwapAssetOnEnabledChain
} from '@/services/swap/swap-catalog-loading'
import {
  getIncognito,
  getNetworkExecutionCapabilities
} from '@/services/account/account-networks-client'
import { useSwapState } from '@/popup/hooks/useSwapState'
import { useManagedTokenCatalog } from '@/popup/hooks/useManagedTokenCatalog'
import { resolveSavedWalletSwapToken } from '@/services/swap/swap-token-selector-catalog'
import { useSwapPageSession } from '@/popup/pages/swap/hooks/use-swap-page-session'
import { useRheaSwapQuote } from '@/popup/hooks/useRheaSwapQuote'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { useSwapFormNetworkFee } from '@/popup/hooks/useSwapFormNetworkFee'
import { useSwapDepositFee } from '@/popup/hooks/useFeeEstimate'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { useOmniTrade, type FinalizedOmniTrade } from '@/popup/hooks/useOmniTrade'
import {
  receiveTargetsClient,
  type AdditionalReceiveTargetsView
} from '@/services/account/receive-targets-client'
import {
  listWalletSwapSourceTokens,
  resolvePrivateQuoteAddress,
  resolveSelectedWalletOwnedQuoteAsset,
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
  isIncognitoSwapSourceSupported,
  isOrdinarySwapSourceCatalogToken,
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
import { buildZcashSwapRows, selectZcashSwapSource } from '@/services/shield/swap-zec-sources'
import { nearGasStationPreviewFundingAmount } from '@/services/gas-station/requirement'
import {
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
import { estimateNearNativeSwapMaximum } from '@/services/swap/rhea/route-maximum'
import {
  presentNearBalanceShortage,
  NO_SWAP_ROUTE_NOTICE,
  SWAP_PROVIDER_UNAVAILABLE
} from '@/services/swap/swap-quote-error-message'
import type { SwapQuoteRefreshTarget } from '@/services/swap/swap-page-model'
import type { SwapApprovalContinuation } from '@/core/swap/swap-approval-types'
import { compareSwapRoutes } from '@/services/swap/quote-routing'
import { useSwapAccount, useSwapWorkflowState, useSwapStore } from '@/popup/pages/swap/swap-state'

export function usePublicIncognitoSwap(
  entry: SwapSession | null,
  active: boolean,
  approval: SwapApprovalContinuation | undefined,
  onOmniFinalized: (trade: FinalizedOmniTrade) => void
) {
  const domain = useSwapWorkflowState(state => state.domain)
  const { t } = useTranslation()
  const { getState } = useSwapStore()
  const patch = useSwapWorkflowState(state => state.patch)
  const viewStep = useSwapWorkflowState(state => state.viewStep)
  const recoveringApproval = useSwapWorkflowState(state => state.recoveringApproval)
  const preparing = useSwapWorkflowState(state => state.preparing)
  const sending = useSwapWorkflowState(state => state.sending)
  const quote = useSwapWorkflowState(state => state.quote)
  const quoteKey = useSwapWorkflowState(state => state.quoteKey)
  const review = useSwapWorkflowState(state => state.review)
  const depositAddress = useSwapWorkflowState(state => state.depositAddress)
  const quoteMode = useSwapPreferences(state => state.quoteMode)
  const feeTier = useSettingsStore(state => state.feeTier)
  const networkFeeTier = useSwapWorkflowState(state => state.networkFeeTier)
  const activeEvmChainId = useSettingsStore(state => state.chainEndpointSettings.activeEvmChainId)
  const {
    currentNetwork,
    currentWalletId,
    currentAccountId,
    currentAccount,
    activeAccount,
    accountError,
    walletId,
    accountId,
    preferenceScope,
    walletSourcesScope,
    portfolioSnapshot,
    portfolio,
    zcashBalance,
    enabledChains,
    depositCapabilities,
    zcashOptions
  } = useSwapAccount()
  const gasCustomFee = useSwapWorkflowState(state => state.gasCustomFee)
  const incognito = getIncognito(activeAccount, currentNetwork)
  const privateExecutionAddresses = useMemo(
    () =>
      resolveSwapPrivateNetworks(incognito.transactionNetworks, __ENABLED_CHAIN_FEATURE_FLAGS__),
    [incognito.transactionNetworks]
  )
  const [params] = useSearchParams()
  const resumeApprovalId = params.get('resumeApproval')
  const session = useSwapPageSession(active ? preferenceScope : null)
  const scopeKey = useSwapWorkflowState(state => state.scopeKey)
  // Domain sync increments revision without creating a pair, so treat a missing pair as no draft.
  const useEntryPair = !session.state.pair || Boolean(resumeApprovalId)
  const requestedSourceAssetId =
    approval?.sourceAssetId ??
    (useEntryPair ? (params.get('assetId') ?? params.get('source')) : null)
  const requestedDestinationAssetId =
    approval?.destinationAssetId ?? (useEntryPair ? params.get('destination') : null)
  const restoreSavedSwapPair =
    !requestedSourceAssetId && !requestedDestinationAssetId && !params.has('assetId')
  const displayPair = useMemo(() => {
    if (!restoreSavedSwapPair || !session.hydrated || !preferenceScope) return undefined
    return presentSharedSwapPair(resolveSharedSwapPair(session.saved, enabledChains), false)
  }, [restoreSavedSwapPair, session.hydrated, preferenceScope, session.saved, enabledChains])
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
      savedSourceAssetId: displayPair?.tokenInId,
      savedDestinationAssetId: displayPair?.tokenOutId,
      defaultSourceChainId:
        domain === 'private' && !session.saved ? privateSwapChainId : defaultSwapChainId
    },
    currentNetwork,
    active,
    session
  )

  const sourceMatches = matchesSavedSwapHolding(
    swap.tokenIn,
    displayPair?.tokenInId,
    displayPair?.tokenInNative
  )
  const destinationMatches = matchesSavedSwapHolding(
    swap.tokenOut,
    displayPair?.tokenOutId,
    displayPair?.tokenOutNative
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
  const walletSelection =
    session.state.selection?.kind === 'wallet' ? session.state.selection : null
  const fundingSource =
    domain === 'private' ? 'shielded' : (walletSelection?.fundingSource ?? 'shielded')
  const selectedZecSource = selectZcashSwapSource(
    zecSourceRows,
    fundingSource,
    walletSelection?.fundingSource === fundingSource ? walletSelection.address : undefined
  )
  const zcashSource = selectedZecSource?.option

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
        ? resolveSelectedWalletOwnedQuoteAsset(swap.tokenIn, portfolio, receiveTargets)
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
    ? (selectedZecSource?.refundAddress ?? '')
    : (walletOwnedSource?.refundAddress ?? '')
  const reverseSavedPair =
    domain === 'public' && displayPair && !resumeApprovalId ? displayPair : null
  const canReverseSavedPair = Boolean(
    reverseSavedPair?.tokenInId &&
    reverseSavedPair.tokenOutId &&
    !isSameSavedSwapHolding(reverseSavedPair)
  )
  const reverseUnavailableReason =
    reverseSavedPair || !swap.tokenIn || !swap.tokenOut
      ? null
      : domain === 'private' && !swap.isZecSource && !walletOwnedSource
        ? t('swap.noIncognitoSource')
        : domain === 'private' && !isZecToken(swap.tokenOut) && !destinationPrivateAddress
          ? t('swap.noIncognitoRecipient')
          : !refundAddress
            ? t('swap.walletSourceRequired')
            : !isZecToken(swap.tokenOut) && !destinationTarget
              ? t('swap.noReceiveAccount')
              : swap.isZecSource &&
                  !activeAccount?.networks.some(network => network.chain.family === 'zcash')
                ? t('swap.noZcashAccount')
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
        !sourceMatches ||
        !destinationMatches ||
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
    destinationMatches,
    sourceMatches,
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
  const setDepositAddress = useCallback(
    (address: string) => {
      swap.setDepositAddress(address)
      patch({ depositAddress: address })
    },
    [patch, swap.setDepositAddress]
  )

  const omniSelected = Boolean(
    active &&
    domain === 'public' &&
    quote &&
    liveQuoteRequest &&
    requiresOmniAccount(quote.router, liveQuoteRequest.request)
  )
  const omni = useOmniTrade(
    omniSelected && viewStep === 'input' && quoteKey === liveQuoteRequest?.key && !swap.isQuoting
      ? (quote?.quoteHandle ?? null)
      : null,
    liveQuoteRequest?.request,
    onOmniFinalized
  )
  const inputQuote = useRheaSwapQuote({
    viewStep: viewStep === 'progress' ? 'approval-pending' : viewStep,
    recoveringApproval,
    autoRefresh: active,
    paused: swap.isQuoting || preparing || sending || Boolean(omni.dialog),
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
    swap,
    patch,
    setQuoteRetryable: quoteRetryable => patch({ quoteRetryable })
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
    purpose:
      active &&
      viewStep === 'input' &&
      !recoveringApproval &&
      !preparing &&
      (!omniSelected || inputQuote.replacement)
        ? purpose
        : null,
    replacement: inputQuote.replacement,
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

  const zcashReview = [review, formFee.review].find(
    candidate => candidate?.quoteHandle === quote?.quoteHandle
  )
  const depositAmount = zcashReview
    ? formatBaseUnitDecimalAmount(zcashReview.amountIn, ZEC_DECIMALS)
    : swap.amountIn
  const { feeEstimate } = useSwapDepositFee(
    active && swap.isZecSource,
    zcashSource,
    fundingSource,
    feeTier,
    { amountIn: depositAmount, depositAddress },
    {
      refreshOnExpiry: false,
      scopeKey: JSON.stringify([quote?.quoteHandle, depositAddress, depositAmount])
    }
  )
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
  const gasPayer = useSwapWorkflowState(state => state.gasPayer)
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

  const hasShieldedSource =
    hasManagedZcashDestination && zcashOptions.some(option => option.type === 'shielded')
  const isSupportedSource = useCallback(
    (token: (typeof swap.sourceTokens)[number]) =>
      domain !== 'private' ||
      isIncognitoSwapSourceSupported(
        token,
        portfolio,
        receiveTargets,
        privateExecutionAddresses,
        hasShieldedSource
      ),
    [domain, portfolio, receiveTargets, privateExecutionAddresses, hasShieldedSource]
  )
  const sourceTokens = useMemo(() => {
    const listed = listWalletSwapSourceTokens(swap.sourceTokens, portfolio, receiveTargets, {
      includeZcash: Boolean(currentAccount?.addresses)
    })
    return domain === 'private' ? listed.filter(isSupportedSource) : listed
  }, [currentAccount, domain, isSupportedSource, portfolio, receiveTargets, swap.sourceTokens])

  const filterDestinations = useCallback(
    (catalog: typeof swap.destinationTokens) => {
      const tokens = catalog.filter(token =>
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
    },
    [
      currentAccount,
      currentNetwork,
      domain,
      enabledChains,
      portfolio,
      privateExecutionAddresses,
      receiveTargets,
      swap.tokenIn
    ]
  )
  const destinationTokens = useMemo(
    () => filterDestinations(swap.destinationTokens),
    [filterDestinations, swap.destinationTokens]
  )
  const filterCatalogTokens = (side: 'in' | 'out', tokens: typeof swap.sourceTokens) =>
    side === 'out'
      ? filterDestinations(tokens)
      : tokens.filter(
          token =>
            isOrdinarySwapSourceCatalogToken(token, {
              zecSourceRowCount: zecSourceRows.length,
              hasManagedZcashDestination
            }) && isSupportedSource(token)
        )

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
  const needsWalletCatalog =
    active &&
    (displayPair?.tokenInId?.startsWith('eip155:') ||
      displayPair?.tokenOutId?.startsWith('eip155:'))
  const {
    ready: catalogReady,
    rows,
    hiddenAssetIds
  } = useManagedTokenCatalog({
    network: currentNetwork,
    walletId: needsWalletCatalog ? walletId : null,
    accountId: needsWalletCatalog ? accountId : null
  })

  useEffect(() => {
    if (!active || !session.hydrated || !swap.selectionReady || resumeApprovalId) return
    const savedSelection = displayPair ?? session.saved
    const walletToken = (assetId?: string | null) =>
      catalogReady
        ? resolveSavedWalletSwapToken(assetId, portfolio, { rows, hiddenAssetIds })
        : null
    const savedSource = walletToken(savedSelection?.tokenInId) ?? swap.tokenIn
    const savedDestination = walletToken(savedSelection?.tokenOutId) ?? swap.tokenOut
    const resolved = resolveSwapTokenSelection({
      tokens: swap.sourceTokens,
      sourceTokens: swap.sourceTokens,
      sameChainDestinationTokens: destinationTokens,
      crossChainDestinationTokens: destinationTokens,
      walletSourceTokens: sourceTokens,
      savedSelection,
      preserveSavedSelection: restoreSavedSwapPair,
      savedWalletSource:
        savedSource &&
        isSwapAssetOnEnabledChain(savedSource.assetId, enabledChains) &&
        isSupportedSource(savedSource)
          ? savedSource
          : null,
      savedWalletDestination: savedDestination ? filterDestinations([savedDestination])[0] : null,
      requestedSourceAssetId: requestedSourceToken?.assetId ?? requestedSourceAssetId,
      requestedDestinationAssetId,
      selectedSourceAssetId: restoreSavedSwapPair ? null : swap.selectedSourceAssetId,
      preferredSourceAssetId: getDefaultSwapSourceAssetId(
        domain === 'private' ? sourceTokens : swap.sourceTokens
      ),
      allowUnownedDefaultSource: true,
      preferStableDestination: domain === 'private',
      enabledChains
    })
    if (!resolved?.tokenIn) {
      if (restoreSavedSwapPair && savedSelection?.tokenInId && (swap.tokenIn || swap.tokenOut)) {
        swap.clearTokenPairForFlow()
      }
      return
    }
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
    if (
      isSameSwapTokenRouteIdentity(swap.tokenIn, tokenIn) &&
      swap.tokenIn?.isDisplaySeed === tokenIn.isDisplaySeed &&
      swap.tokenOut?.isDisplaySeed === tokenOut?.isDisplaySeed &&
      isSameSwapTokenRouteIdentity(swap.tokenOut, tokenOut)
    ) {
      return
    }
    const sameSource = (swap.tokenIn?.assetId ?? savedSelection?.tokenInId) === tokenIn.assetId
    swap.setTokenPair(tokenIn, tokenOut, sameSource)
  }, [
    active,
    destinationTokens,
    displayPair,
    domain,
    enabledChains,
    filterDestinations,
    isSupportedSource,
    catalogReady,
    hiddenAssetIds,
    rows,
    portfolio,
    requestedDestinationAssetId,
    requestedSourceAssetId,
    requestedSourceToken,
    restoreSavedSwapPair,
    resumeApprovalId,
    session.hydrated,
    session.saved,
    sourceTokens,
    swap.clearTokenPairForFlow,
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
    const insufficient =
      sourceMatches &&
      (swap.isZecSource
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
          }))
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
      swap.isZecSource && Boolean(quote) && (!depositAddress || !selectedFee.ready)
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
    const storeState = getState()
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
    const displayedZecSource = sourceMatches
      ? swap.isZecSource
      : getSwapCatalogChainForAsset(displayPair?.tokenInId)?.blockchain === 'zec'
    const displayedZecDestination = destinationMatches
      ? isZecToken(swap.tokenOut)
      : getSwapCatalogChainForAsset(displayPair?.tokenOutId)?.blockchain === 'zec'
    patch({
      tokenIn: sourceMatches ? swap.tokenIn : null,
      tokenOut: destinationMatches ? swap.tokenOut : null,
      displayPair,
      sourceTokens,
      destinationTokens,
      amountIn: swap.amountIn,
      amountDraft: swap.amountDraft,
      amountDecimals: swap.tokenIn?.decimals,
      amountOut: nearDirectExchange ? swap.amountIn : swap.amountOut,
      fromFiat: sourceMatches ? swap.fromFiat : '',
      toFiat: sourceMatches && destinationMatches ? swap.toFiat : '',
      rate: nearDirectExchange ? '1' : swap.rate,
      slippage: swap.slippage,
      catalogError: Boolean(swap.catalogError && !swap.tokenIn),
      tokensLoading: swap.areTokensLoading && swap.sourceTokens.length === 0,
      destinationLoading: swap.destinationTokensLoading && swap.destinationTokens.length === 0,
      recipientAddress: destinationMatches ? recipientAddress : '',
      refundAddress: sourceMatches ? refundAddress : '',
      isZecSource: displayedZecSource,
      isZecDestination: displayedZecDestination,
      sourceBadge: displayedZecSource
        ? fundingSource
        : domain === 'private'
          ? 'Incognito'
          : 'Public',
      destinationBadge: displayedZecDestination
        ? zecDestinationType
        : domain === 'private'
          ? 'Incognito'
          : 'Public',
      destinationIsConfidential: false,
      spendableBalance: sourceMatches ? spendable : '0',
      availableBalance: !sourceMatches
        ? '0'
        : swap.isZecSource
          ? (zcashSource?.available ?? spendable)
          : spendable,
      pendingBalance: sourceMatches && swap.isZecSource ? (zcashSource?.pending ?? '0') : '0',
      fundingSource: displayedZecSource ? fundingSource : null,
      zecDestinationType,
      insufficient,
      insufficientMessage: zcashAmountErrorCopy ?? nearNativeSwapShortageNotice ?? null,
      canGetQuote: sourceMatches && destinationMatches && quoteReady && !insufficient,
      canSwitchTokens:
        !swap.isSwitchingTokens &&
        (reverseSavedPair
          ? canReverseSavedPair
          : Boolean(swap.tokenIn && swap.tokenOut && !reverseUnavailableReason)),
      reverseUnavailableReason,
      quoting: swap.isQuoting,
      quoteError,
      providerName: quote?.router,
      routerName: quote?.routerName,
      ...compareSwapRoutes(quote),
      maxDisabled: !sourceMatches || !destinationMatches || maximum.selectableAmount === null,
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
      selectedZecSource,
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
    displayPair,
    destinationMatches,
    sourceMatches,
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
    reverseSavedPair,
    canReverseSavedPair,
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
    selectedZecSource,
    t
  ])

  return {
    swap,
    filterCatalogTokens,
    liveQuoteRequest,
    walletOwnedSource,
    sourceMode,
    fundingSource,
    zcashSource,
    selectedZecSource,
    recipientAddress,
    refundAddress,
    switchTokens: async () => {
      const isCancelled = () =>
        getState().scopeKey !== walletSourcesScope || getState().domain !== domain
      if (isCancelled()) return
      if (!reverseSavedPair) {
        return swap.switchTokens({ isCancelled, onReversed: reverseZecSelection })
      }
      const { tokenInId, tokenOutId, tokenInSymbol, tokenOutSymbol } = reverseSavedPair
      if (!canReverseSavedPair || !tokenInId || !tokenOutId) return
      const from = sourceMatches ? swap.tokenIn : null
      const to = destinationMatches ? swap.tokenOut : null
      reviewRefreshTarget.current = null
      patch({
        quote: null,
        quoteKey: null,
        review: null,
        amountOut: '',
        depositAddress: '',
        quoteError: null
      })
      reverseZecSelection()
      if (from && to) swap.selectTokenPair(to, from)
      else swap.resetSwap()
      session.dispatch({
        type: 'pair',
        from: { assetId: tokenOutId, symbol: to?.symbol ?? tokenOutSymbol ?? '' },
        to: { assetId: tokenInId, symbol: from?.symbol ?? tokenInSymbol ?? '' }
      })
      if (
        getSwapCatalogChainForAsset(tokenInId)?.apiChainId !==
        getSwapCatalogChainForAsset(tokenOutId)?.apiChainId
      ) {
        swap.retryTokenCatalog()
      }
    },
    formFee,
    feeEstimate,
    maximum,
    sourceTokens,
    destinationTokens,
    receiveTargets,
    receiveTargetsReady,
    privateExecutionAddresses,
    destinationTarget,
    refreshQuote: () => {
      if (getState().quoteError === SWAP_PROVIDER_UNAVAILABLE) {
        inputQuote.selectedProvider.current = null
      }
      if (getState().viewStep === 'review') {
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
    routesOpen: inputQuote.routesOpen,
    setRoutesOpen: inputQuote.setRoutesOpen,
    selectedProvider: inputQuote.selectedProvider,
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
        inputQuote.selectedProvider.current = selected.router
        patch({ quote: selected })
        void rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
        swap.setAmountOut(formatBaseUnitDecimalAmount(selected.estimatedOut, tokenOut.decimals))
        patch({
          amountOut: formatBaseUnitDecimalAmount(selected.estimatedOut, tokenOut.decimals)
        })
      } catch (error) {
        if (requestSequence === sequence.current) {
          void rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
          patch({ quote: null, quoteKey: null, review: null, amountOut: '', depositAddress: '' })
          swap.setAmountOut('')
          swap.setDepositAddress('')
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
