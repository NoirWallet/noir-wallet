import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { isZecToken } from '@/core/chains/swap-token-catalog'
import { findCatalogPrice } from '@/services/tokens/catalog-price-identity'
import { isZcashPaymentAddress } from '@/core/zcash/address'
import { isCrossChainSendRecipientValid } from '@/services/send/cross-chain-send-assets'
import { getZcashFundingReceivers } from '@/services/send/zcash-send-validation'
import { quotedDebitRaw } from '@/services/send/fee-coverage'
import type { PrivateQuotePurpose, RheaSwapToken } from '@/services/swap/rhea'
import {
  isRheaSwapQuoteFresh,
  getRheaSwapQuoteDeadline
} from '@/core/transactions/rhea-swap-quote-validity'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import {
  usePortfolioSnapshot,
  useZcashBalance,
  useZcashFundingOptions
} from '@/popup/hooks/usePortfolioSnapshot'
import {
  getIncognito,
  getNetworkExecutionCapabilities
} from '@/services/account/account-networks-client'
import { useSwapSession, useSwapState } from '@/popup/hooks/useSwapState'
import { isSameSwapTokenRouteIdentity } from '@/services/swap/swap-catalog-loading'
import { useRheaSwapQuote } from '@/popup/hooks/useRheaSwapQuote'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { useSwapDepositFee } from '@/popup/hooks/useFeeEstimate'
import { ZcashFeeQuoteExpiredError } from '@/core/zcash/transfer-result'
import { useQuoteReview, useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'
import { quoteAcceptanceLabelFor } from '@/popup/components/swap/swap-copy'
import { lockedQuoteTerms } from '@/services/swap/quote-review'
import { prepareQuoteReview } from '@/services/swap/prepare-quote-review'
import {
  canConfirmLockedQuoteReview,
  lockedQuoteAmountInsufficient,
  lockedQuoteReviewId
} from '@/popup/pages/transactions/locked-page/quote-confirm'
import {
  receiveTargetsClient,
  type AdditionalReceiveTargetsView
} from '@/services/account/receive-targets-client'
import {
  getQuoteDepositCapabilities,
  listWalletSwapSourceTokens,
  quoteDepositTransferClient,
  resolvePrivateQuoteAddress,
  resolveWalletOwnedQuoteAsset,
  resolveWalletQuoteReceiveTarget,
  selectWalletOwnedQuoteAssetExecution,
  submitZcashQuoteDeposit
} from '@/services/swap/quote-deposit-transfer-client'
import { resolveSwapResultReturnPaths } from '@/services/workflows/shield-swap'
import {
  buildLiveSwapQuoteRequest,
  filterConfidentialFundingSourceTokens,
  isPreparedSwapFeeUnaffordable,
  isPreparedSwapPrincipalUnaffordable,
  nearSwapWalletFeeRaw,
  preparedSwapNativePrincipalRaw,
  resolveLockedWalletSwapSourceToken,
  swapTokenBalanceKey,
  resolveSwapPrivateNetworks,
  type SwapSession
} from '@/services/swap/swap-page-model'
import { reviewFeeControls, swapFeeControls } from '@/services/swap/swap-fee-workflow'
import { rheaEvmPreparedMaximumFeeWei } from '@/services/swap/swap-network-fee'
import { confirmWalletReview, getRheaLedgerDrawerSteps } from '@/services/swap/rhea/rhea-review'
import {
  rheaSwapClient,
  getSwapSubmissionErrorMessage,
  getRheaSwapQuoteFailure
} from '@/services/swap/rhea/rhea-swap-client'
import { runWalletConfirm, usesWalletSigning } from '@/services/hardware/wallet-signing'
import { handoffWalletConfirm, interactWithZcashQuoteSigner } from '@/popup/lib/wallet-signing'
import { recoverFundedQuoteApproval } from '@/services/swap/quote-approval'
import {
  buildSwapStationPayment,
  isReviewedZcashFeeCurrent,
  resolveZcashDepositOutcome,
  reviewedZcashDepositAmount,
  reviewZcashDepositFee,
  rheaZcashDeposit
} from '@/services/swap/quote-payment'
import {
  approvalPending,
  combinedApprovalPending,
  finishZcashQuoteDeposit,
  presentSubmittedQuote,
  recoverZcashSyncRequired,
  type SubmittedQuote,
  submitPreparedQuote
} from '@/popup/hooks/quote-submission'
import {
  useGasStationCatalog,
  useGasStationPayment,
  type NetworkFeeHandle,
  type NetworkFeeState
} from '@/popup/pages/gas-station/gas-panel'
import { useNetworkFeePayerReset } from '@/popup/pages/gas-station/gas-panel'
import { useNavigate } from '@/popup/provider/Router'
import { useTransaction } from '@/popup/hooks/useTransaction'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { getChainFromAssetId } from '@/lib/format'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain/network-fee-tier'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { ZEC_DECIMALS } from '@/config/wallet'
import { useSwapQuoteState } from '@/popup/hooks/useSwapQuoteState'
import {
  resolveLockedDestinationToken,
  type LockedDestinationMatch
} from '@/popup/pages/transactions/locked-page/destination'
import type { FundingSource } from '@/types'

const EMPTY_SESSION: SwapSession = {
  domain: null,
  selection: null,
  pair: null,
  amount: '',
  revision: 0
}

export interface LockedQuoteFlowConfig {
  readonly purpose: Exclude<PrivateQuotePurpose, 'private-dapp-transfer'>
  readonly sourceMode: 'main' | 'private'
  readonly destinationMode: 'main' | 'private'
  readonly sourceAssetId: string | null
  readonly destinationAssetId: string | null
  readonly destinationChain: string | null
  readonly destinationMatch: LockedDestinationMatch
  readonly recipient: string
  readonly amount: string
  readonly autoReview: boolean
  readonly maximum: boolean
  readonly customRecipient: boolean
  readonly allowRecipientEdit?: boolean
  readonly fundingSource?: FundingSource
  readonly sourceAddress?: string
  readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  readonly confidentiality?: 'basic'
  readonly publicPrivacySend?: boolean
  readonly privateTransfer?: boolean
  readonly privateBalanceTransfer?: boolean
  readonly activityDomain?: 'public' | 'private'
  readonly privateFundingRequestId?: string | null
  readonly minimumOutputRaw?: string | null
  readonly filterConfidentialFunding?: boolean
  readonly crossChainSend?: boolean
  readonly originPath?: string | null
  readonly resultActionName?: string
  readonly allowCombinedApproval?: boolean
  readonly resumeApproval?: boolean
  readonly allowGasStation?: boolean
  readonly initialGasPayer?: 'token' | 'station' | null
  readonly initialFeeSelection?: EvmFeeSelection | null
  readonly quoteBlocked?: boolean
}

function signingDeadline(state: ReturnType<typeof useSwapQuoteState>['state']): number | null {
  return (
    state.signingReview?.review.expiresAt ??
    (state.preparedTransfer?.family === 'evm'
      ? state.preparedTransfer.review.review.expiresAt
      : null)
  )
}

export function useLockedQuoteFlow(config: LockedQuoteFlowConfig, active = true) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const quoteReview = useQuoteReview()
  const { sendTransaction } = useTransaction()
  const setResult = useTransactionResultStore(state => state.setResult)
  const { state, readState, patch, reset } = useSwapQuoteState()
  const {
    viewStep,
    recoveringApproval,
    quote,
    quoteKey,
    review: reviewedQuote,
    preparing,
    sending,
    pendingApproval,
    signingReview,
    preparedTransfer
  } = state
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const feeTier = useSettingsStore(state => state.feeTier) ?? DEFAULT_NETWORK_FEE_TIER
  const setFeeTier = useSettingsStore(state => state.setFeeTier)
  const { activeAccount, error: accountError } = useActiveAccountNetworks({ retryOnError: true })
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const walletId = effective?.walletId ?? null
  const accountId = effective?.accountId ?? null
  const walletSourcesScope =
    walletId && accountId
      ? `${currentNetwork}:${walletId}:${accountId}:${chainEndpointRuntimeKey}`
      : null
  const portfolio = usePortfolioSnapshot(walletId, accountId).model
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
  const session = useSwapSession(EMPTY_SESSION, null, false)
  const swap = useSwapState(
    null,
    {
      catalogScope: walletSourcesScope,
      enabledChains,
      enabledChainsError: accountError,
      sourceAssetId: config.sourceAssetId,
      destinationAssetId: config.destinationAssetId,
      destinationApiChainId: config.destinationChain,
      exactOutput: config.swapType === 'EXACT_OUTPUT',
      allowSameZecAssetPair: true
    },
    currentNetwork,
    active,
    session
  )
  const [receiveTargets, setReceiveTargets] = useState<AdditionalReceiveTargetsView | null>(null)
  const sequence = useRef(0)
  const lastRequestedKey = useRef<string | null>(null)
  const reviewRefreshTarget = useRef(null)
  const autoReviewStartedScope = useRef<string | null>(null)
  const initialized = useRef<string | null>(null)
  const [editedRecipientScope, setEditedRecipientScope] = useState<string | null>(null)
  const submitting = useRef(false)
  const reviewedFeeEdit = useRef<
    Readonly<{ approval: boolean; selection: EvmFeeSelection }> | undefined
  >(undefined)
  const reviewedFeeTier = useRef<NetworkFeeTier | undefined>(undefined)
  const [reviewedFeeSelection, setReviewedFeeSelection] = useState<EvmFeeSelection | undefined>()
  const [activeReviewFeeTier, setActiveReviewFeeTier] = useState<NetworkFeeTier | undefined>()
  const [quoteRetryable, setQuoteRetryableState] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  const feeRef = useRef<NetworkFeeHandle>(null)
  const [feeState, setFeeState] = useState<NetworkFeeState | null>(null)
  useNetworkFeePayerReset(setFeeState, viewStep !== 'input')

  useEffect(() => {
    reset()
    initialized.current = null
    setEditedRecipientScope(null)
    quoteReview.reset()
    reviewedFeeEdit.current = undefined
    reviewedFeeTier.current = undefined
    setReviewedFeeSelection(undefined)
    setActiveReviewFeeTier(undefined)
    setQuoteRetryableState(false)
  }, [
    config.sourceAssetId,
    config.destinationAssetId,
    config.destinationChain,
    config.purpose,
    quoteReview.reset,
    reset
  ])

  useEffect(() => {
    if (!active || !walletId || !accountId) {
      setReceiveTargets(null)
      return
    }
    let cancelled = false
    void receiveTargetsClient
      .getAdditionalTargets({ keyDomainId: walletId, accountId })
      .then(targets => {
        if (!cancelled) setReceiveTargets(targets)
      })
      .catch(() => {
        if (!cancelled) setReceiveTargets(null)
      })
    return () => {
      cancelled = true
    }
  }, [accountId, active, walletId])

  const walletSourceTokens = useMemo(() => {
    if (!config.filterConfidentialFunding) return swap.sourceTokens
    const tokens = listWalletSwapSourceTokens(swap.sourceTokens, portfolio, receiveTargets, {
      includeZcash: Boolean(currentAccount?.addresses)
    })
    return filterConfidentialFundingSourceTokens(
      tokens,
      portfolio,
      receiveTargets,
      config.destinationChain,
      config.sourceAssetId
    )
  }, [
    config.destinationChain,
    config.sourceAssetId,
    config.filterConfidentialFunding,
    currentAccount,
    portfolio,
    receiveTargets,
    swap.sourceTokens
  ])
  const sourceToken = resolveLockedWalletSwapSourceToken({
    requestedAssetId: config.sourceAssetId,
    sourceTokens: swap.sourceTokens,
    walletSourceTokens
  })
  const destinationToken = resolveLockedDestinationToken({
    match: config.destinationMatch,
    sourceToken,
    destinationTokens: swap.destinationTokens,
    destinationAssetId: config.destinationAssetId,
    destinationChain: config.destinationChain,
    portfolio,
    receiveTargets
  })

  useEffect(() => {
    if (!active || !sourceToken || config.resumeApproval) return
    const scope = [
      walletSourcesScope,
      swapTokenBalanceKey(sourceToken),
      destinationToken && swapTokenBalanceKey(destinationToken)
    ].join(':')
    if (initialized.current === scope) return
    if (!isSameSwapTokenRouteIdentity(swap.tokenIn, sourceToken)) {
      swap.selectTokenIn(sourceToken, false)
    }
    if (destinationToken && !isSameSwapTokenRouteIdentity(swap.tokenOut, destinationToken)) {
      swap.selectTokenOutForFlow(destinationToken)
    }
    if (config.amount && !swap.amountDraft) swap.updateAmountIn(config.amount)
    if (config.recipient && config.allowRecipientEdit && !swap.recipientAddress) {
      swap.setRecipientAddress(config.recipient)
    }
    initialized.current = scope
  }, [
    active,
    config.amount,
    config.allowRecipientEdit,
    config.recipient,
    config.resumeApproval,
    destinationToken,
    sourceToken,
    swap,
    walletSourcesScope
  ])

  const depositCapabilities = getQuoteDepositCapabilities(activeAccount, currentNetwork)
  const zcashOptions = useZcashFundingOptions(
    zcashBalance,
    currentAccount?.addresses,
    depositCapabilities.zcash.keySource,
    currentNetwork,
    depositCapabilities.zcash.bonsai
  )
  const fundingSource = config.fundingSource ?? 'shielded'
  const zcashSource = useMemo(() => {
    const option = zcashOptions.find(item => item.type === fundingSource)
    if (!option || (fundingSource === 'bonsai' && !config.sourceAddress)) return undefined
    return getZcashFundingReceivers(option, zcashBalance).find(
      receiver => config.sourceAddress === undefined || receiver.address === config.sourceAddress
    )
  }, [config.sourceAddress, fundingSource, zcashBalance, zcashOptions])
  const walletOwnedBase = useMemo(
    () =>
      !swap.isZecSource && swap.tokenIn && portfolio
        ? resolveWalletOwnedQuoteAsset(swap.tokenIn, portfolio, receiveTargets)
        : null,
    [portfolio, receiveTargets, swap.isZecSource, swap.tokenIn]
  )
  const walletOwnedSource = useMemo(() => {
    if (!walletOwnedBase) return null
    return selectWalletOwnedQuoteAssetExecution(
      walletOwnedBase,
      config.sourceMode,
      config.sourceMode === 'private' ? privateExecutionAddresses : undefined
    )
  }, [config.sourceMode, privateExecutionAddresses, walletOwnedBase])
  const destinationTarget = useMemo(
    () =>
      swap.tokenOut && portfolio
        ? resolveWalletQuoteReceiveTarget(swap.tokenOut, portfolio, receiveTargets)
        : null,
    [portfolio, receiveTargets, swap.tokenOut]
  )
  const managedRecipient = isZecToken(swap.tokenOut)
    ? (zcashOptions.find(option => option.type === 'transparent')?.address ?? '')
    : config.destinationMode === 'private'
      ? (resolvePrivateQuoteAddress(destinationTarget, privateExecutionAddresses) ?? '')
      : (destinationTarget?.address ?? '')
  const recipientScope = JSON.stringify([
    walletSourcesScope,
    config.purpose,
    swap.tokenIn?.assetId,
    swap.tokenOut?.assetId
  ])
  const recipientEditable = Boolean(config.allowRecipientEdit && walletSourcesScope)
  const customRecipient =
    config.customRecipient || (recipientEditable && editedRecipientScope === recipientScope)
  const recipientAddress = !customRecipient
    ? managedRecipient
    : config.allowRecipientEdit
      ? swap.recipientAddress
      : config.recipient
  const recipientError =
    config.allowRecipientEdit &&
    swap.tokenOut &&
    recipientAddress &&
    !(isZecToken(swap.tokenOut)
      ? isZcashPaymentAddress(recipientAddress, currentNetwork)
      : isCrossChainSendRecipientValid(swap.tokenOut, recipientAddress))
      ? t('swap.invalidAddress')
      : null
  const onRecipientAddressChange = (value: string) => {
    const address = value.trim()
    const current = readState()
    if (
      !recipientEditable ||
      address === recipientAddress ||
      current.viewStep !== 'input' ||
      current.preparing
    ) {
      return
    }
    sequence.current += 1
    quoteReview.reset()
    patch({
      quote: null,
      quoteKey: null,
      review: null,
      amountOut: '',
      canGetQuote: false,
      preparationError: null
    })
    setEditedRecipientScope(recipientScope)
    swap.setRecipientAddress(address)
  }
  const refundAddress = swap.isZecSource
    ? (zcashSource?.address ?? '')
    : (walletOwnedSource?.refundAddress ?? '')

  const liveQuoteRequest = useMemo(() => {
    if (!active || currentNetwork !== 'mainnet') return null
    if (
      config.privateBalanceTransfer &&
      (!sourceToken ||
        !destinationToken ||
        !isSameSwapTokenRouteIdentity(swap.tokenIn, sourceToken) ||
        !isSameSwapTokenRouteIdentity(swap.tokenOut, destinationToken))
    ) {
      return null
    }
    return buildLiveSwapQuoteRequest({
      tokenIn: swap.tokenIn,
      tokenOut: swap.tokenOut,
      amountIn: swap.amountIn,
      slippage: swap.slippage,
      refundAddress,
      recipientAddress,
      zcashFundingSource: swap.isZecSource ? fundingSource : undefined,
      confidentiality: config.confidentiality,
      ...(config.swapType ? { swapType: config.swapType } : {}),
      blocked:
        !swap.selectionReady ||
        (config.filterConfidentialFunding && !sourceToken) ||
        swap.tokenIn?.isDisplaySeed === true ||
        swap.tokenOut?.isDisplaySeed === true ||
        !recipientAddress ||
        Boolean(recipientError) ||
        !refundAddress ||
        (config.swapType === 'EXACT_OUTPUT' &&
          Boolean(swap.amountIn) &&
          swap.tokenOut != null &&
          (() => {
            try {
              return BigInt(parseDisplayUnitAmount(swap.amountIn, swap.tokenOut.decimals)) <= 0n
            } catch {
              return true
            }
          })())
    })
  }, [
    active,
    config.confidentiality,
    config.filterConfidentialFunding,
    config.privateBalanceTransfer,
    config.swapType,
    currentNetwork,
    destinationToken,
    fundingSource,
    recipientAddress,
    recipientError,
    refundAddress,
    sourceToken,
    swap.amountIn,
    swap.isZecSource,
    swap.selectionReady,
    swap.slippage,
    swap.tokenIn,
    swap.tokenOut
  ])
  const retryQuote = useCallback(() => {
    setRefreshTick(current => current + 1)
  }, [])

  const { routesOpen, setRoutesOpen } = useRheaSwapQuote({
    viewStep: viewStep,
    autoRefresh: false,
    paused: swap.isQuoting || preparing || sending,
    recoveringApproval,
    scopeKey: walletSourcesScope ?? '',
    request: liveQuoteRequest,
    purpose: config.purpose,
    fundingSource: swap.isZecSource ? fundingSource : undefined,
    refreshTick,
    currentQuote: quote,
    currentKey: quoteKey,
    outputDecimals: swap.tokenOut?.decimals,
    immediate: config.maximum || config.autoReview,
    sequence,
    lastRequestedKey,
    reviewRefreshTarget,
    autoReviewStartedScope,
    swap,
    patch,
    setQuoteRetryable: setQuoteRetryableState
  })

  const depositAmount = reviewedZcashDepositAmount(quote, reviewedQuote, state.depositAddress)
  const { estimateDeposit, feeEstimate } = useSwapDepositFee(
    active && swap.isZecSource && (viewStep === 'review' || Boolean(config.crossChainSend)),
    zcashSource,
    fundingSource,
    feeTier,
    depositAmount ? { amountIn: depositAmount, depositAddress: state.depositAddress } : swap,
    { scopeKey: JSON.stringify([quote?.quoteHandle, state.depositAddress, depositAmount]) }
  )
  const latestDeposit = useRef({ active, walletSourcesScope, feeTier, feeEstimate })
  latestDeposit.current = { active, walletSourcesScope, feeTier, feeEstimate }

  const spendable = swap.isZecSource
    ? (zcashSource?.available ?? '0')
    : walletOwnedSource
      ? formatBaseUnitDecimalAmount(
          walletOwnedSource.asset.balance.availableRaw,
          walletOwnedSource.asset.metadata.decimals
        )
      : '0'
  const availableRaw = swap.isZecSource
    ? (() => {
        try {
          return parseDisplayUnitAmount(spendable || '0', ZEC_DECIMALS)
        } catch {
          return null
        }
      })()
    : (walletOwnedSource?.asset.balance.availableRaw ?? null)
  const maximum = useMaximumSelection({
    scope: walletSourcesScope ?? currentNetwork,
    priceUsd: swap.tokenIn
      ? findCatalogPrice(swap.prices, swap.tokenIn, currentNetwork)?.priceUsd
      : undefined,
    initialSelected: config.maximum,
    reserve: swap.isZecSource
      ? { family: 'zcash', availableRaw, decimals: ZEC_DECIMALS }
      : walletOwnedSource
        ? {
            family: walletOwnedSource.family,
            availableRaw,
            decimals: walletOwnedSource.asset.metadata.decimals,
            payFeeFromAsset: walletOwnedSource.asset.asset.kind === 'native'
          }
        : undefined,
    amount: swap.amountIn,
    onAmountChange: amount => swap.updateAmountIn(amount)
  })

  const gasStationChainId =
    config.allowGasStation &&
    walletOwnedSource &&
    swapFeeControls(walletOwnedSource.family).gasStation
      ? walletOwnedSource.chain.chain.id
      : ''
  const gasStationCatalog = useGasStationCatalog({
    chainId: gasStationChainId,
    family: walletOwnedSource?.family
  })
  const gas = useGasStationPayment({
    active:
      Boolean(config.allowGasStation) &&
      gasStationCatalog.supported &&
      (viewStep === 'input' || viewStep === 'review'),
    intentKey: quote?.quoteHandle ?? quoteKey ?? '',
    chainId: gasStationChainId,
    initialPayer: config.initialGasPayer ?? null
  })
  const stationPaysGas =
    Boolean(config.allowGasStation) && gasStationCatalog.supported && gas.payer === 'station'
  const stationUnavailable = Boolean(
    config.allowGasStation && gas.payer === 'station' && !stationPaysGas
  )
  useEffect(() => {
    if (!active) return
    const quoteReady = Boolean(
      liveQuoteRequest &&
      quote &&
      quoteKey === liveQuoteRequest.key &&
      isRheaSwapQuoteFresh(quote) &&
      !swap.isQuoting
    )
    const insufficient = lockedQuoteAmountInsufficient({
      swapType: config.swapType,
      amountIn: swap.amountIn,
      spendable,
      quoteReady,
      quoteAmountInRaw: quote?.amountIn,
      availableRaw
    })
    patch({
      tokenIn: swap.tokenIn,
      tokenOut: swap.tokenOut,
      amountIn: swap.amountIn,
      amountOut: swap.amountOut,
      recipientAddress,
      refundAddress,
      quoting: swap.isQuoting,
      quoteError: swap.quoteError,
      insufficient,
      spendableBalance: spendable,
      canGetQuote: quoteReady && !insufficient
    })
  }, [
    active,
    availableRaw,
    config.swapType,
    liveQuoteRequest,
    patch,
    quote,
    quoteKey,
    recipientAddress,
    refundAddress,
    spendable,
    swap.amountIn,
    swap.amountOut,
    swap.isQuoting,
    swap.quoteError,
    swap.tokenIn,
    swap.tokenOut
  ])

  const sourceCapabilities = getNetworkExecutionCapabilities(
    activeAccount,
    walletOwnedSource?.chain.chain.id,
    config.sourceMode,
    currentNetwork
  )

  const assertMinimumOutput = useCallback(
    (minAmountOut: string, tokenOut: RheaSwapToken | null) => {
      if (
        !config.minimumOutputRaw ||
        !/^\d+$/.test(config.minimumOutputRaw) ||
        BigInt(minAmountOut) >= BigInt(config.minimumOutputRaw)
      ) {
        return true
      }
      const message = `Increase the amount to receive enough ${formatSwapReceiveSymbol(tokenOut)}`
      patch({ quoteError: message, preparationError: message, viewStep: 'input' })
      return false
    },
    [config.minimumOutputRaw, patch]
  )

  const review = useCallback(
    async (options?: {
      readonly feeTier?: NetworkFeeTier
      readonly feeEdit?: Readonly<{ approval: boolean; selection: EvmFeeSelection }>
    }) => {
      const state = readState()
      if (state.preparing || state.sending) return
      if (!liveQuoteRequest || !swap.tokenIn || !swap.tokenOut) {
        if (state.viewStep === 'review' || state.recoveringApproval) {
          patch({ preparationError: t('swap.inputsChanged') })
        }
        return
      }
      if (config.quoteBlocked && state.viewStep === 'input') return
      if (stationUnavailable) {
        if (!gasStationCatalog.loading)
          patch({ preparationError: t('gasStation.unavailableOnChain') })
        return
      }
      if (options?.feeTier && !options.feeEdit) {
        reviewedFeeEdit.current = undefined
        reviewedFeeTier.current = options.feeTier
        setActiveReviewFeeTier(options.feeTier)
        setReviewedFeeSelection(undefined)
        if (options.feeTier !== 'low') setFeeTier(options.feeTier)
      } else if (options?.feeEdit) {
        if (options.feeEdit.selection.kind === 'tier') {
          reviewedFeeEdit.current = undefined
          reviewedFeeTier.current = options.feeEdit.selection.tier
          setActiveReviewFeeTier(options.feeEdit.selection.tier)
          setReviewedFeeSelection(undefined)
          if (options.feeEdit.selection.tier !== 'low') setFeeTier(options.feeEdit.selection.tier)
        } else {
          if (options.feeTier) {
            reviewedFeeTier.current = options.feeTier
            setActiveReviewFeeTier(options.feeTier)
          }
          reviewedFeeEdit.current = options.feeEdit
          setReviewedFeeSelection(options.feeEdit.selection)
        }
      }
      const carriedFeeEdit =
        !options?.feeEdit &&
        !reviewedFeeTier.current &&
        !reviewedFeeEdit.current &&
        config.initialFeeSelection
          ? { approval: false, selection: config.initialFeeSelection }
          : undefined
      if (carriedFeeEdit) {
        reviewedFeeEdit.current = carriedFeeEdit
        setReviewedFeeSelection(carriedFeeEdit.selection)
      }
      const nextFeeEdit = options?.feeEdit ?? reviewedFeeEdit.current
      const nextFeeTier =
        options?.feeTier ??
        reviewedFeeTier.current ??
        (nextFeeEdit?.selection.kind === 'tier' ? nextFeeEdit.selection.tier : feeTier)
      patch({ preparing: true, preparationError: null })
      const requestSequence = ++sequence.current
      try {
        await prepareQuoteReview({
          previous: state,
          live: liveQuoteRequest,
          policy: {
            kind: 'locked',
            checkMinimum: minimum => assertMinimumOutput(minimum, swap.tokenOut),
            begin: indicative =>
              quoteReview.begin(
                liveQuoteRequest.key,
                lockedQuoteTerms(
                  indicative,
                  quotedDebitRaw(
                    liveQuoteRequest.request.swapType,
                    liveQuoteRequest.amount,
                    indicative.amountIn
                  )
                ),
                indicative.quoteHandle
              )
          },
          portfolio,
          purpose: config.purpose,
          tokenIn: swap.tokenIn,
          tokenOut: swap.tokenOut,
          source: walletOwnedSource,
          isZecSource: swap.isZecSource,
          fundingSource,
          executionMode: config.sourceMode,
          capabilities: sourceCapabilities,
          allowCombinedApproval: config.allowCombinedApproval === true,
          feeTier: nextFeeTier,
          feeEdit: nextFeeEdit,
          gas: () => ({ stationPaysGas, customFee: nextFeeEdit ?? null }),
          debugRequestId: `locked-prepare-${requestSequence}`,
          isCurrent: () => requestSequence === sequence.current,
          onReleased: patch,
          onReady: (prepared, expiresAt) => {
            const { review, quoteKey } = prepared
            setActiveReviewFeeTier(nextFeeTier)
            setReviewedFeeSelection(
              nextFeeEdit?.approval === Boolean(prepared.pendingApproval)
                ? nextFeeEdit.selection
                : undefined
            )
            quoteReview.stage(quoteKey, {
              id: lockedQuoteReviewId(review)!,
              quoteHandle: review.quoteHandle,
              terms: lockedQuoteTerms(review, review.amountIn),
              expiresAt
            })
            patch({ ...prepared, viewStep: 'review' })
          }
        })
      } catch (error) {
        if (requestSequence !== sequence.current) return
        const failure = getRheaSwapQuoteFailure(error)
        patch({
          quoteError: failure.message,
          preparationError: failure.message,
          viewStep: state.viewStep === 'review' ? 'review' : 'input'
        })
      } finally {
        if (requestSequence === sequence.current) patch({ preparing: false })
      }
    },
    [
      assertMinimumOutput,
      config.allowCombinedApproval,
      config.initialFeeSelection,
      config.purpose,
      config.quoteBlocked,
      config.sourceMode,
      feeTier,
      stationPaysGas,
      fundingSource,
      liveQuoteRequest,
      patch,
      portfolio,
      quoteReview.begin,
      quoteReview.stage,
      gasStationCatalog.loading,
      stationUnavailable,
      readState,
      setFeeTier,
      sourceCapabilities,
      swap,
      t,
      walletOwnedSource
    ]
  )

  const nearReview =
    state.signingReview?.kind === 'batch' || state.signingReview?.kind === 'exchange'
      ? state.signingReview.review
      : null
  const selectedTier = activeReviewFeeTier ?? feeTier
  const feeSelection = reviewedFeeSelection ?? { kind: 'tier' as const, tier: selectedTier }
  const feeControls = reviewFeeControls(preparedTransfer, selectedTier)
  const feeRaw = nearReview
    ? nearSwapWalletFeeRaw(nearReview)
    : feeControls.amountRaw
      ? rheaEvmPreparedMaximumFeeWei(feeControls.amountRaw, state.pendingApproval)
      : null
  const nativePrincipalRaw = preparedSwapNativePrincipalRaw(preparedTransfer)
  const managedFee = Boolean(
    !config.crossChainSend && !config.publicPrivacySend && feeRaw && walletOwnedSource
  )
  const combinedFeeUnaffordable = Boolean(
    state.pendingApproval?.combined &&
    preparedTransfer &&
    feeRaw &&
    BigInt(feeRaw) > BigInt(preparedTransfer.source.networkFeeAsset.balance.availableRaw)
  )
  const preparedFeeUnaffordable =
    isPreparedSwapPrincipalUnaffordable(preparedTransfer) ||
    (!managedFee &&
      !stationPaysGas &&
      (combinedFeeUnaffordable || isPreparedSwapFeeUnaffordable(preparedTransfer)))
  const reviewBalanceSymbol =
    preparedFeeUnaffordable && preparedTransfer?.family === 'evm'
      ? preparedTransfer.source.networkFeeAsset.metadata.symbol
      : (swap.tokenIn?.symbol ?? '')

  const reviewedPayer = useRef(gas.payer)
  useEffect(() => {
    if (viewStep !== 'review' || !config.allowGasStation) {
      reviewedPayer.current = gas.payer
      return
    }
    if (reviewedPayer.current === gas.payer) return
    reviewedPayer.current = gas.payer
    void review()
  }, [config.allowGasStation, gas.payer, review, viewStep])

  const reviewId = lockedQuoteReviewId(reviewedQuote)
  const reviewScope = quoteKey
  const reviewStatus = quoteReview.describe(reviewScope, reviewId)
  const quoteAcceptanceLabel = quoteAcceptanceLabelFor(t, reviewStatus)
  const quoteAccepted = quoteReview.isAccepted(reviewScope, reviewId)
  const signingExpiresAt = signingDeadline(state)
  const quoteDeadline = quote && isRheaSwapQuoteFresh(quote) ? getRheaSwapQuoteDeadline(quote) : 0
  const quoteExpired = useQuoteReviewTimer({
    expiresAt: quote ? Math.min(quoteDeadline, signingExpiresAt ?? Infinity) : null,
    active: viewStep === 'review' && !preparing && !sending,
    refresh:
      quoteAccepted && !config.publicPrivacySend
        ? () => {
            void review()
          }
        : undefined,
    autoRefreshMs: 60_000
  })

  const acceptQuote = useCallback(() => {
    const state = readState()
    if (state.preparing || state.sending || state.viewStep !== 'review') return
    if (
      !reviewedQuote ||
      state.review !== reviewedQuote ||
      state.quoteKey !== liveQuoteRequest?.key
    ) {
      return
    }
    if (!quoteReview.accept(state.quoteKey, reviewId)) {
      void review()
    }
  }, [liveQuoteRequest?.key, quoteReview.accept, readState, review, reviewId, reviewedQuote])

  const returnToInput = useCallback(() => {
    const state = readState()
    if (state.sending) return
    sequence.current += 1
    quoteReview.reset()
    reviewedFeeEdit.current = undefined
    reviewedFeeTier.current = undefined
    setActiveReviewFeeTier(undefined)
    setReviewedFeeSelection(undefined)
    if (state.preparedTransfer) {
      void quoteDepositTransferClient.reject(state.preparedTransfer).catch(() => {})
    }
    if (state.signingReview) {
      void rheaSwapClient.cancelExecution(state.signingReview.review.quoteHandle).catch(() => {})
    }
    if (state.quote) void rheaSwapClient.discard(state.quote.quoteHandle).catch(() => {})
    patch({
      viewStep: 'input',
      review: null,
      quote: null,
      quoteKey: null,
      preparedTransfer: null,
      pendingApproval: null,
      signingReview: null,
      preparationError: null,
      preparing: false
    })
  }, [patch, quoteReview.reset, readState])

  useEffect(() => {
    if (!config.autoReview || config.quoteBlocked || config.resumeApproval || viewStep !== 'input')
      return
    if (stationUnavailable && gasStationCatalog.loading) return
    const state = readState()
    if (!state.canGetQuote || state.quoting || state.preparing) return
    const scope = [
      walletSourcesScope,
      swap.tokenIn?.assetId,
      swap.tokenOut?.assetId,
      swap.amountIn
    ].join(':')
    if (autoReviewStartedScope.current === scope) return
    autoReviewStartedScope.current = scope
    void review()
  }, [
    config.autoReview,
    config.quoteBlocked,
    config.resumeApproval,
    gasStationCatalog.loading,
    stationUnavailable,
    readState,
    review,
    swap.amountIn,
    swap.tokenIn?.assetId,
    swap.tokenOut?.assetId,
    viewStep,
    walletSourcesScope
  ])

  const navigateToResult = useCallback(
    (result: SubmittedQuote) => {
      const state = readState()
      const { resultReturnPath } = resolveSwapResultReturnPaths({
        sourceAssetId: config.sourceAssetId ?? state.tokenIn?.assetId,
        originPath: config.originPath ?? null,
        crossChainScopeMatches: Boolean(config.crossChainSend),
        crossChainSend: Boolean(config.crossChainSend),
        publicPrivacySend: Boolean(config.publicPrivacySend),
        privateBalanceTransfer: Boolean(config.privateBalanceTransfer),
        privateTransfer: Boolean(config.privateTransfer),
        privateFundingRequestId: config.privateFundingRequestId ?? null,
        walletId,
        accountId,
        sourceMode: config.sourceMode,
        shieldSelected: false,
        shieldSource: null
      })
      setResult(
        result.zcashResult ?? {
          type: 'swap',
          activityDomain:
            config.activityDomain ?? (config.sourceMode === 'private' ? 'private' : 'public'),
          depositAddress: state.depositAddress,
          status: null,
          tokenInSymbol: state.tokenIn?.symbol || '',
          tokenOutSymbol: formatSwapReceiveSymbol(state.tokenOut),
          amountIn: state.amountIn,
          amountOut: state.amountOut,
          destinationAsset: state.tokenOut?.assetId,
          destinationChain: state.tokenOut?.blockchain,
          originChain:
            result.originChain ||
            state.tokenIn?.blockchain ||
            getChainFromAssetId(state.tokenIn?.assetId || ''),
          ...presentSubmittedQuote(result, currentNetwork),
          sourceExecutionMode: config.sourceMode,
          rheaQuoteHandle: state.review?.quoteHandle,
          router: state.review?.router,
          ...(config.resultActionName ? { actionName: config.resultActionName } : {}),
          ...(config.privateFundingRequestId
            ? { approvalRequestIdAfterFunding: config.privateFundingRequestId }
            : {})
        },
        resultReturnPath
      )
      navigate('/transaction-result', { replace: true })
    },
    [accountId, config, currentNetwork, navigate, readState, setResult, walletId]
  )

  const reviewMatchesRequest = Boolean(
    liveQuoteRequest &&
    quoteKey === liveQuoteRequest.key &&
    quote &&
    quote.quoteHandle === reviewedQuote?.quoteHandle
  )
  const confirm = useCallback(async () => {
    if (readState().viewStep !== 'review' || !reviewedQuote) return
    if (await handoffWalletConfirm(hostedSigning)) return
    if (submitting.current) return
    const state = readState()
    if (
      state.review !== reviewedQuote ||
      state.preparedTransfer !== preparedTransfer ||
      state.signingReview !== signingReview ||
      state.pendingApproval !== pendingApproval
    )
      return
    const requestKey = liveQuoteRequest?.key ?? null
    const reviewId = lockedQuoteReviewId(state.review)
    const deadline = signingDeadline(state)
    const quoteFresh = Boolean(
      state.quote &&
      isRheaSwapQuoteFresh(state.quote) &&
      (deadline === null || deadline > Date.now())
    )
    if (
      !canConfirmLockedQuoteReview({
        viewStep: state.viewStep,
        preparing: state.preparing,
        sending: state.sending,
        quoteHandle: state.quote?.quoteHandle ?? null,
        reviewQuoteHandle: state.review?.quoteHandle ?? null,
        quoteKey: state.quoteKey,
        requestKey,
        quoteFresh,
        quoteAccepted: quoteReview.isAccepted(state.quoteKey, reviewId)
      })
    ) {
      if (
        state.viewStep === 'review' &&
        state.quote &&
        requestKey &&
        state.quoteKey === requestKey &&
        !quoteFresh
      ) {
        void review()
      }
      return
    }
    if (
      state.insufficient ||
      stationUnavailable ||
      preparedFeeUnaffordable ||
      state.preparationError
    )
      return
    const feeHandle = managedFee ? feeRef.current : null
    if (managedFee && (!feeHandle || !feeState || feeState.blocked)) return
    submitting.current = true
    patch({ sending: true, preparationError: null })
    try {
      const scope = { network: currentNetwork, walletId, accountId, hostedSigning }
      const route = {
        kind: 'transfer' as const,
        sourceMode: config.sourceMode,
        destinationMode: config.destinationMode,
        customRecipient,
        amountIn: state.amountIn,
        recipientAddress: state.recipientAddress,
        quoteRequestKey: liveQuoteRequest?.key,
        purpose: config.publicPrivacySend ? ('public-private-send' as const) : undefined
      }
      if (feeHandle || (stationPaysGas && (state.preparedTransfer || nearReview))) {
        if (
          !walletOwnedSource ||
          !state.quote ||
          !state.review ||
          !state.tokenIn ||
          !state.tokenOut ||
          !feeRaw
        ) {
          throw new Error(t('swap.unavailableReview'))
        }
        const source = walletOwnedSource
        const payment = buildSwapStationPayment(
          route,
          {
            source,
            portfolio,
            purpose: config.purpose,
            tokenIn: state.tokenIn,
            tokenOut: state.tokenOut,
            quote: state.quote,
            review: state.review,
            confidentiality: liveQuoteRequest?.request.confidentiality
          },
          {
            nearReview,
            feeRaw,
            feeSelection,
            nativePrincipalRaw,
            allowCombinedApproval: config.allowCombinedApproval === true,
            approvalMode: !sourceCapabilities.approval
              ? 'unavailable'
              : config.allowCombinedApproval && sourceCapabilities.combinedApproval
                ? 'combined'
                : hostedSigning
                  ? 'hosted'
                  : 'separate'
          }
        )
        const beforeFund = async () => {
          const latest = readState()
          if (
            latest.review !== state.review ||
            latest.preparedTransfer !== state.preparedTransfer ||
            latest.signingReview !== state.signingReview ||
            !latest.quote ||
            !isRheaSwapQuoteFresh(latest.quote)
          ) {
            throw new Error(t('swap.inputsChanged'))
          }
          if (state.preparedTransfer)
            await quoteDepositTransferClient.reject(state.preparedTransfer)
          if (readState().review !== state.review) throw new Error(t('swap.inputsChanged'))
          patch({ preparedTransfer: null, signingReview: null })
        }
        const onComplete: Parameters<typeof gas.confirm>[0]['continue'] = async task => {
          if (task?.result?.kind === 'awaiting-signature') {
            window.close()
            return
          }
          if (task?.result?.kind !== 'swap') return
          if (task.result.combined || task.result.approvalPending) {
            const recovered = await recoverFundedQuoteApproval(
              task.result,
              scope,
              source.refundAddress,
              route.sourceMode,
              state.pendingApproval
            )
            patch({ approvalError: null })
            patch(
              recovered.progress
                ? combinedApprovalPending(recovered.progress)
                : approvalPending(recovered.approval)
            )
            return
          }
          navigateToResult({
            txHash: task.result.transactionHash,
            transactionId: task.result.transactionId
          })
        }
        let walletPayment = false
        const funded = feeHandle
          ? await feeHandle.confirm({
              payWithWallet: async () => {
                walletPayment = true
              },
              station: { ...payment, beforeFund, onComplete }
            })
          : await gas.confirm({ ...payment, beforeFund, continue: onComplete })
        if (funded.error) patch({ preparationError: funded.error })
        if (!walletPayment || funded.error) return
      }
      if (state.signingReview) {
        const signing = state.signingReview
        const result = await runWalletConfirm(
          hostedSigning,
          () => confirmWalletReview(signing),
          hostedSigning
            ? (getRheaLedgerDrawerSteps(signing, {
                networkMode: currentNetwork,
                chainEndpointSettings: useSettingsStore.getState().chainEndpointSettings
              }) ?? undefined)
            : undefined
        )
        patch({ signingReview: null })
        navigateToResult({ ...result, txHash: result.sourceHash })
        return
      }
      if (swap.isZecSource) {
        if (!zcashSource || !state.quote || !state.review || !walletId || !accountId) return
        const deposit = rheaZcashDeposit(state, state.quote, state.review, config.purpose)
        const currentReview = () => {
          const current = readState()
          return (
            latestDeposit.current.active &&
            latestDeposit.current.walletSourcesScope === walletSourcesScope &&
            current.viewStep === 'review' &&
            current.review === state.review &&
            current.quoteKey === requestKey
          )
        }
        const payment = await reviewZcashDepositFee(feeTier, feeEstimate, () =>
          estimateDeposit(feeTier)
        )
        if (
          !payment ||
          !currentReview() ||
          !isReviewedZcashFeeCurrent({ feeTier, feeEstimate }, latestDeposit.current) ||
          !isRheaSwapQuoteFresh(state.quote)
        )
          return
        const result = await submitZcashQuoteDeposit(
          {
            network: currentNetwork,
            walletId,
            accountId,
            account: activeAccount
          },
          {
            ...deposit,
            from: zcashSource.address,
            fromType: fundingSource,
            ...payment
          },
          sendTransaction,
          interactWithZcashQuoteSigner
        )
        if (!currentReview()) return
        return finishZcashQuoteDeposit(
          resolveZcashDepositOutcome(result, deposit.amount, deposit.quoteBinding.provider),
          payment.fee,
          {
            navigate: navigateToResult,
            retryFee: feeEstimate.retry,
            refresh: feeEstimate.retry,
            showError: preparationError => patch({ preparationError }),
            timeoutMessage: t('send.hardwareTimeout')
          }
        )
      }
      const preparedTransfer = state.preparedTransfer
      if (!preparedTransfer) {
        await review()
        return
      }
      const result = await submitPreparedQuote(scope, route, preparedTransfer, state, patch)
      if (result) navigateToResult(result)
    } catch (error) {
      if (swap.isZecSource) {
        if (
          readState().review !== state.review ||
          latestDeposit.current.walletSourcesScope !== walletSourcesScope
        )
          return
        if (error instanceof ZcashFeeQuoteExpiredError) return feeEstimate.retry()
        if (recoverZcashSyncRequired(error, feeEstimate.retry)) return
      }
      patch({ preparationError: getSwapSubmissionErrorMessage(error) })
    } finally {
      submitting.current = false
      patch({ sending: false })
    }
  }, [
    accountId,
    activeAccount,
    config,
    currentNetwork,
    customRecipient,
    estimateDeposit,
    feeEstimate,
    feeRaw,
    feeSelection,
    feeState,
    managedFee,
    nativePrincipalRaw,
    nearReview,
    signingReview,
    pendingApproval,
    preparedFeeUnaffordable,
    t,
    feeTier,
    fundingSource,
    gas,
    hostedSigning,
    liveQuoteRequest,
    navigateToResult,
    patch,
    portfolio,
    preparedTransfer,
    quoteReview.isAccepted,
    readState,
    review,
    reviewedQuote,
    sendTransaction,
    sourceCapabilities,
    stationPaysGas,
    stationUnavailable,
    swap.isZecSource,
    walletId,
    walletOwnedSource,
    walletSourcesScope,
    zcashSource
  ])

  return {
    state,
    readState,
    patch,
    walletId,
    accountId,
    currentNetwork,
    walletSourcesScope,
    sourceCapabilities,
    portfolio,
    swap,
    review,
    confirm,
    acceptQuote,
    returnToInput,
    maximum,
    navigateToResult,
    walletOwnedSource,
    destinationTarget,
    stationUnavailable,
    managedFee,
    feeState,
    feeRef,
    setFeeState,
    feeRaw,
    feeSelection,
    feeControls,
    nativePrincipalRaw,
    sourceMode: config.sourceMode,
    privateBalanceTransfer: config.privateBalanceTransfer,
    requiresRecipientAddress: recipientEditable && customRecipient,
    recipientEditable,
    onRecipientAddressChange,
    recipientError,
    destinationMode: config.destinationMode,
    liveQuoteRequest,
    reviewMatchesRequest,
    feeEstimate,
    quoteExpired,
    quoteAccepted,
    quoteAcceptanceLabel,
    quoteChanges: reviewStatus.changes,
    reviewedFeeSelection,
    reviewedFeeTier: activeReviewFeeTier,
    quoteRetryable,
    retryQuote,
    routesOpen,
    setRoutesOpen,
    preparedFeeUnaffordable,
    reviewBalanceSymbol,
    gasStationSupported: Boolean(config.allowGasStation) && gasStationCatalog.supported,
    gasStationCatalogLoading: gasStationCatalog.loading,
    gas,
    stationPaysGas,
    sequence
  }
}
