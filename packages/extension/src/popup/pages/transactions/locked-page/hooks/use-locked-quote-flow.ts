import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { isZecToken } from '@/services/swap/intents/intents-api'
import type { PrivateQuotePurpose, RheaSwapReviewView, RheaSwapToken } from '@/services/swap/rhea'
import {
  isRheaSwapQuoteFresh,
  getRheaSwapQuoteDeadline
} from '@/services/swap/rhea/rhea-swap-quote-validity'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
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
  getIncognito,
  getNetworkExecutionCapabilities
} from '@/services/account/account-networks-client'
import { useSwapSession, useSwapState } from '@/popup/hooks/useSwapState'
import { useRheaSwapQuote } from '@/popup/hooks/useRheaSwapQuote'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { useFeeEstimate } from '@/popup/hooks/useFeeEstimate'
import { useQuoteReview, useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'
import { quoteAcceptanceLabelFor } from '@/popup/components/swap/swap-copy'
import { rheaQuoteTerms } from '@/services/swap/quote-review'
import {
  canConfirmLockedQuoteReview,
  lockedQuoteAmountInsufficient,
  lockedQuoteReviewId
} from '@/popup/pages/transactions/locked-page/quote-confirm'
import { isPreparedSwapFeeUnaffordable } from '@/services/swap/swap-page-model'
import {
  receiveTargetsClient,
  type AdditionalReceiveTargetsView
} from '@/services/account/receive-targets-client'
import {
  createRheaSwapBinding,
  getQuoteDepositCapabilities,
  listWalletSwapSourceTokens,
  quoteDepositTransferClient,
  resolvePrivateQuoteAddress,
  resolveRheaSwapDestinationIdentity,
  resolveWalletOwnedQuoteAsset,
  resolveWalletQuoteReceiveTarget,
  selectWalletOwnedQuoteAssetExecution,
  submitZcashQuoteDeposit
} from '@/services/swap/quote-deposit-transfer-client'
import {
  buildLiveSwapQuoteRequest,
  filterConfidentialFundingSourceTokens,
  resolveLockedWalletSwapSourceToken,
  resolveSwapPrivateNetworks,
  resolveSwapResultReturnPaths,
  type SwapSession
} from '@/services/swap/swap-page-model'
import { prepareWalletReview } from '@/services/swap/rhea/rhea-review'
import { confirmWalletReview } from '@/services/swap/rhea/rhea-review'
import {
  rheaSwapClient,
  getSwapSubmissionErrorMessage,
  getRheaSwapQuoteFailure
} from '@/services/swap/rhea/rhea-swap-client'
import { assertSwapReviewMatchesRequest } from '@/popup/lib/swap-form-network-fee'
import {
  runWalletConfirm,
  usesWalletSigning,
  handoffWalletConfirm
} from '@/services/hardware/wallet-signing'
import { swapApprovalContinuationClient } from '@/services/swap/swap-approval-continuation-client'
import { finishQuoteDepositSubmission } from '@/popup/pages/swap/utils/quote-deposit-hardware'
import {
  nearGasStationReviewDraft,
  useGasStationCatalog,
  useGasStationPayment
} from '@/popup/pages/gas-station/gas-panel'
import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseTransactionId } from '@/core/transactions/domain'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { useNavigate } from '@/popup/provider/Router'
import { useTransaction } from '@/popup/hooks/useTransaction'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { getChainFromAssetId } from '@/lib/format'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain/network-fee-tier'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import { previewFeeZats, resolveReviewedPayment, selectDepositFee } from '@/core/zcash/fee-policy'
import { ZEC_DECIMALS } from '@/config/wallet'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { useLockedQuoteStore } from '@/popup/pages/transactions/locked-page/store'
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
  readonly fundingSource?: FundingSource
  readonly sourceAddress?: string
  readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  readonly confidentiality?: 'basic'
  readonly publicPrivacySend?: boolean
  readonly privateTransfer?: boolean
  readonly privateBalanceTransfer?: boolean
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

export function useLockedQuoteFlow(config: LockedQuoteFlowConfig, active = true) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const quoteReview = useQuoteReview()
  const { sendTransaction } = useTransaction()
  const setResult = useTransactionResultStore(state => state.setResult)
  const patch = useLockedQuoteStore(state => state.patch)
  const viewStep = useLockedQuoteStore(state => state.viewStep)
  const recoveringApproval = useLockedQuoteStore(state => state.recoveringApproval)
  const quote = useLockedQuoteStore(state => state.quote)
  const quoteKey = useLockedQuoteStore(state => state.quoteKey)
  const reviewedQuote = useLockedQuoteStore(state => state.review)
  const preparing = useLockedQuoteStore(state => state.preparing)
  const sending = useLockedQuoteStore(state => state.sending)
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

  useEffect(() => {
    useLockedQuoteStore.getState().reset()
    initialized.current = null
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
    quoteReview.reset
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
    const tokens = listWalletSwapSourceTokens(swap.sourceTokens, portfolio, receiveTargets, {
      includeZcash: Boolean(currentAccount?.addresses)
    })
    return config.filterConfidentialFunding
      ? filterConfidentialFundingSourceTokens(
          tokens,
          portfolio,
          receiveTargets,
          config.destinationChain,
          config.sourceAssetId
        )
      : tokens
  }, [
    config.destinationChain,
    config.sourceAssetId,
    config.filterConfidentialFunding,
    currentAccount,
    portfolio,
    receiveTargets,
    swap.sourceTokens
  ])
  const requestedSourceToken =
    swap.sourceTokens.find(token => token.assetId === config.sourceAssetId) ??
    walletSourceTokens.find(token => token.assetId === config.sourceAssetId) ??
    null
  const sourceToken =
    resolveLockedWalletSwapSourceToken({
      requestedToken: requestedSourceToken,
      sourceTokens: swap.sourceTokens,
      walletSourceTokens
    }) ?? requestedSourceToken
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
    const scope = [walletSourcesScope, sourceToken.assetId, destinationToken?.assetId].join(':')
    if (initialized.current === scope) return
    if (swap.tokenIn?.assetId !== sourceToken.assetId) swap.selectTokenIn(sourceToken, false)
    if (destinationToken && swap.tokenOut?.assetId !== destinationToken.assetId) {
      swap.selectTokenOutForFlow(destinationToken)
    }
    if (config.amount && !swap.amountIn) swap.updateAmountIn(config.amount)
    if (config.recipient && !swap.recipientAddress) swap.setRecipientAddress(config.recipient)
    initialized.current = scope
  }, [
    active,
    config.amount,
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
  const zcashSource =
    zcashOptions.find(
      option =>
        option.type === fundingSource &&
        (!config.sourceAddress || option.address === config.sourceAddress)
    ) ?? zcashOptions.find(option => option.type === fundingSource)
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
  const recipientAddress = config.customRecipient
    ? swap.recipientAddress || config.recipient
    : managedRecipient
  const refundAddress = swap.isZecSource
    ? (zcashSource?.address ?? '')
    : (walletOwnedSource?.refundAddress ?? '')

  const liveQuoteRequest = useMemo(() => {
    if (!active || currentNetwork !== 'mainnet') return null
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
        swap.tokenIn?.isDisplaySeed === true ||
        swap.tokenOut?.isDisplaySeed === true ||
        !recipientAddress ||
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
    config.swapType,
    currentNetwork,
    fundingSource,
    recipientAddress,
    refundAddress,
    swap.amountIn,
    swap.isZecSource,
    swap.selectionReady,
    swap.slippage,
    swap.tokenIn,
    swap.tokenOut
  ])

  const setQuote = useCallback((value: typeof quote) => patch({ quote: value }), [patch])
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
  const setQuoteRetryable = useCallback((retryable: boolean) => {
    setQuoteRetryableState(retryable)
  }, [])
  const retryQuote = useCallback(() => {
    setRefreshTick(current => current + 1)
  }, [])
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
    viewStep: viewStep === 'approval-pending' ? 'approval-pending' : viewStep,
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

  const estimateDeposit = useCallback(
    (tier: NonNullable<typeof feeTier>, to = swap.depositAddress, amount = swap.amountIn) => {
      if (!zcashSource) throw new Error('Select a Zcash funding source.')
      return zcashWalletRuntimeClient.estimateDeposit({
        sourceAddress: zcashSource.address,
        fundingSource,
        amount,
        to,
        feeTier: tier
      })
    },
    [feeTier, fundingSource, swap.amountIn, swap.depositAddress, zcashSource]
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

  const spendable = swap.isZecSource
    ? (zcashSource?.available ?? '0')
    : walletOwnedSource
      ? formatBaseUnitDecimalAmount(
          walletOwnedSource.asset.balance.availableRaw,
          walletOwnedSource.asset.metadata.decimals
        )
      : '0'
  const maximum = useMaximumSelection({
    scope: walletSourcesScope ?? currentNetwork,
    initialSelected: config.maximum,
    reserve: swap.isZecSource
      ? { family: 'zcash', availableRaw: null, decimals: 8 }
      : walletOwnedSource
        ? {
            family: walletOwnedSource.family,
            availableRaw: walletOwnedSource.asset.balance.availableRaw,
            decimals: walletOwnedSource.asset.metadata.decimals,
            payFeeFromAsset: walletOwnedSource.asset.asset.kind === 'native'
          }
        : undefined,
    amount: swap.amountIn,
    onAmountChange: amount => swap.updateAmountIn(amount)
  })

  const gasStationChainId =
    config.allowGasStation &&
    (walletOwnedSource?.family === 'evm' || walletOwnedSource?.family === 'near')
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
  const availableRaw = swap.isZecSource
    ? (() => {
        try {
          return parseDisplayUnitAmount(spendable || '0', ZEC_DECIMALS)
        } catch {
          return null
        }
      })()
    : (walletOwnedSource?.asset.balance.availableRaw ?? null)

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
      const state = useLockedQuoteStore.getState()
      if (config.quoteBlocked && state.viewStep === 'input') return
      if (!liveQuoteRequest || !swap.tokenIn || !swap.tokenOut || state.preparing) return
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
        !options?.feeEdit && !reviewedFeeEdit.current && config.initialFeeSelection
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
        if (state.preparedTransfer) {
          await quoteDepositTransferClient.reject(state.preparedTransfer).catch(() => {})
        }
        if (state.signingReview) {
          await rheaSwapClient
            .cancelExecution(state.signingReview.review.quoteHandle)
            .catch(() => {})
        }
        if (requestSequence !== sequence.current) return
        patch({ preparedTransfer: null, pendingApproval: null, signingReview: null })
        let resultToReview = state.quote
        if (!resultToReview || !isRheaSwapQuoteFresh(resultToReview)) {
          resultToReview = await rheaSwapClient.quote(
            liveQuoteRequest.request,
            config.purpose,
            swap.isZecSource ? fundingSource : undefined
          )
        }
        if (requestSequence !== sequence.current || !resultToReview) return
        if (!assertMinimumOutput(resultToReview.minAmountOut, swap.tokenOut)) return
        const preparedReview = await rheaSwapClient.prepare(resultToReview.quoteHandle)
        if (requestSequence !== sequence.current) return
        assertSwapReviewMatchesRequest(preparedReview, {
          quote: resultToReview,
          swapType: liveQuoteRequest.request.swapType ?? 'EXACT_INPUT',
          requestedAmount: liveQuoteRequest.amount
        })
        if (!assertMinimumOutput(preparedReview.minAmountOut, swap.tokenOut)) return
        if (!swap.isZecSource) {
          if (!walletOwnedSource) throw new Error('The selected source asset is unavailable')
          const binding = createRheaSwapBinding({
            source: walletOwnedSource,
            portfolio,
            purpose: config.purpose,
            tokenIn: swap.tokenIn,
            tokenOut: swap.tokenOut,
            quote: resultToReview,
            review: preparedReview,
            confidentiality: liveQuoteRequest.request.confidentiality
          })
          const action = await prepareWalletReview({
            source: walletOwnedSource,
            review: preparedReview,
            binding,
            executionMode: config.sourceMode,
            capabilities: sourceCapabilities,
            allowCombinedApproval: config.allowCombinedApproval === true,
            feeTier: nextFeeTier,
            feeEdit: nextFeeEdit,
            customFee: nextFeeEdit ?? null,
            stationPaysGas,
            debugRequestId: `locked-prepare-${requestSequence}`,
            isCurrent: () => requestSequence === sequence.current,
            measure: async (_stage, operation) => operation(),
            measureRead: async (_stage, operation) => operation()
          })
          if (requestSequence !== sequence.current) {
            if (action.kind === 'prepared') {
              void quoteDepositTransferClient.reject(action.transfer).catch(() => {})
            } else if (action.kind === 'signing') {
              void rheaSwapClient.cancelExecution(action.signing.review.quoteHandle).catch(() => {})
            }
            return
          }
          if (action.kind === 'cancelled') return
          if (action.kind === 'blocked') patch({ preparationError: action.notice })
          else if (action.kind === 'signing') patch({ signingReview: action.signing })
          else if (action.kind === 'prepared') {
            patch({ preparedTransfer: action.transfer, pendingApproval: action.afterApproval })
          }
        }
        const reviewTerms = {
          ...rheaQuoteTerms(preparedReview),
          sourceAmount: preparedReview.amountIn
        }
        quoteReview.begin(liveQuoteRequest.key, reviewTerms, resultToReview.quoteHandle)
        quoteReview.stage(liveQuoteRequest.key, {
          id: lockedQuoteReviewId(preparedReview)!,
          quoteHandle: preparedReview.quoteHandle,
          terms: reviewTerms,
          expiresAt: getRheaSwapQuoteDeadline(resultToReview)
        })
        patch({
          quote: resultToReview,
          quoteKey: liveQuoteRequest.key,
          review: preparedReview,
          amountOut: formatBaseUnitDecimalAmount(
            preparedReview.estimatedOut,
            swap.tokenOut.decimals
          ),
          depositAddress:
            preparedReview.execution.kind === 'zcash-transfer' ||
            preparedReview.execution.kind === 'bitcoin-transfer' ||
            preparedReview.execution.kind === 'evm-transaction'
              ? (preparedReview.execution.target ?? '')
              : '',
          viewStep: 'review'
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
      setFeeTier,
      sourceCapabilities,
      swap,
      walletOwnedSource
    ]
  )

  const preparedTransfer = useLockedQuoteStore(state => state.preparedTransfer)
  const preparedFeeUnaffordable = !stationPaysGas && isPreparedSwapFeeUnaffordable(preparedTransfer)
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
  const quoteExpired = useQuoteReviewTimer({
    expiresAt:
      quote && isRheaSwapQuoteFresh(quote) ? getRheaSwapQuoteDeadline(quote) : quote ? 0 : null,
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
    const state = useLockedQuoteStore.getState()
    if (state.preparing || state.sending) return
    if (!quoteReview.accept(state.quoteKey, lockedQuoteReviewId(state.review))) {
      void review()
    }
  }, [quoteReview.accept, review])

  const returnToInput = useCallback(() => {
    const state = useLockedQuoteStore.getState()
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
  }, [patch, quoteReview.reset])

  useEffect(() => {
    if (!config.autoReview || config.quoteBlocked || config.resumeApproval || viewStep !== 'input')
      return
    const state = useLockedQuoteStore.getState()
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
    review,
    swap.amountIn,
    swap.tokenIn?.assetId,
    swap.tokenOut?.assetId,
    viewStep,
    walletSourcesScope
  ])

  const navigateToResult = useCallback(
    (txHash?: string, activityTransactionId?: string) => {
      const state = useLockedQuoteStore.getState()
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
        {
          type: 'swap',
          activityDomain: config.sourceMode === 'private' ? 'private' : 'public',
          depositAddress: state.depositAddress,
          status: null,
          tokenInSymbol: state.tokenIn?.symbol || '',
          tokenOutSymbol: formatSwapReceiveSymbol(state.tokenOut),
          amountIn: state.amountIn,
          amountOut: state.amountOut,
          destinationAsset: state.tokenOut?.assetId,
          destinationChain: state.tokenOut?.blockchain,
          originChain:
            state.tokenIn?.blockchain || getChainFromAssetId(state.tokenIn?.assetId || ''),
          originTxHash: txHash,
          activityTransactionId,
          ...(config.resultActionName ? { actionName: config.resultActionName } : {}),
          ...(config.privateFundingRequestId
            ? { approvalRequestIdAfterFunding: config.privateFundingRequestId }
            : {})
        },
        resultReturnPath
      )
      navigate('/transaction-result', { replace: true })
    },
    [accountId, config, navigate, setResult, walletId]
  )

  const confirm = useCallback(async () => {
    if (await handoffWalletConfirm(hostedSigning)) return
    if (submitting.current) return
    const state = useLockedQuoteStore.getState()
    const requestKey = liveQuoteRequest?.key ?? null
    const reviewId = lockedQuoteReviewId(state.review)
    if (
      !canConfirmLockedQuoteReview({
        viewStep: state.viewStep,
        preparing: state.preparing,
        sending: state.sending,
        quoteHandle: state.quote?.quoteHandle ?? null,
        reviewQuoteHandle: state.review?.quoteHandle ?? null,
        quoteKey: state.quoteKey,
        requestKey,
        quoteFresh: Boolean(state.quote && isRheaSwapQuoteFresh(state.quote)),
        quoteAccepted: quoteReview.isAccepted(state.quoteKey, reviewId)
      })
    ) {
      if (
        state.viewStep === 'review' &&
        state.quote &&
        requestKey &&
        state.quoteKey === requestKey &&
        !isRheaSwapQuoteFresh(state.quote)
      ) {
        void review()
      }
      return
    }
    if (state.insufficient) return
    if (!stationPaysGas && isPreparedSwapFeeUnaffordable(state.preparedTransfer)) return
    submitting.current = true
    patch({ sending: true, preparationError: null })
    try {
      if (
        stationPaysGas &&
        walletOwnedSource &&
        state.quote &&
        state.review &&
        state.tokenIn &&
        state.tokenOut &&
        (state.signingReview || state.preparedTransfer)
      ) {
        const source = walletOwnedSource
        const nearReview = state.signingReview?.kind === 'batch' ? state.signingReview.review : null
        const evmFeeRaw =
          state.preparedTransfer?.family === 'evm' &&
          state.preparedTransfer.review.review.summary.schema === 'evm.transaction.v1'
            ? state.preparedTransfer.review.review.summary.fields.maximumFeeWei
            : null
        const feeRaw = nearReview?.networkFeeYocto ?? evmFeeRaw ?? '0'
        const feeKey = `${state.quote.quoteHandle}:${feeRaw}`
        const binding = createRheaSwapBinding({
          source,
          portfolio,
          purpose: config.purpose,
          tokenIn: state.tokenIn,
          tokenOut: state.tokenOut,
          quote: state.quote,
          review: state.review,
          confidentiality: liveQuoteRequest?.request.confidentiality
        })
        const funded = await gas.confirm({
          feeKey,
          draft: nearReview
            ? nearGasStationReviewDraft({
                intentKey: state.quote.quoteHandle,
                sourceAddress: source.refundAddress,
                nativeBalance: source.networkFeeAsset.balance.availableRaw,
                nativePrincipal: source.asset.asset.kind === 'native' ? state.review.amountIn : '0',
                maximumNetworkFee: nearReview.networkFeeYocto,
                storageReserve: nearReview.storageReserveYocto,
                attachedDeposits: nearReview.attachedDepositsYocto,
                scope: JSON.stringify([
                  currentNetwork,
                  walletId,
                  accountId,
                  source.chain.chain.id,
                  source.refundAddress
                ]),
                chainId: source.chain.chain.id,
                feeKey
              })
            : {
                intentKey: state.quote.quoteHandle,
                sourceAddress: source.refundAddress,
                nativeBalance: source.networkFeeAsset.balance.availableRaw,
                nativePrincipal: source.asset.asset.kind === 'native' ? state.review.amountIn : '0',
                maximumNetworkFee: feeRaw,
                scope: JSON.stringify([currentNetwork, walletId, accountId, source.chain.chain.id]),
                chainId: source.chain.chain.id,
                feeKey
              },
          describeError: cause => getSwapSubmissionErrorMessage(cause),
          expiresAt: getRheaSwapQuoteDeadline(state.quote),
          continuation: {
            kind: 'swap',
            quoteHandle: state.quote.quoteHandle,
            binding,
            executionMode: config.sourceMode,
            allowCombinedApproval: config.allowCombinedApproval === true,
            approvalMode: !sourceCapabilities.approval
              ? 'unavailable'
              : sourceCapabilities.combinedApproval
                ? 'combined'
                : hostedSigning
                  ? 'hosted'
                  : 'separate',
            sourceChainId: source.chain.chain.id,
            sourceAssetId: source.asset.asset.id,
            sourceAddress: source.refundAddress,
            sourceAssetKind: source.asset.asset.kind === 'native' ? 'native' : 'token',
            nativeBalanceRaw: source.networkFeeAsset.balance.availableRaw,
            amountIn: state.review.amountIn,
            destinationAssetId: binding.destination.assetId,
            recipientAddress: state.recipientAddress || state.quote.recipient,
            destinationMode: config.destinationMode,
            customRecipient: config.customRecipient,
            ...(liveQuoteRequest?.key ? { quoteRequestKey: liveQuoteRequest.key } : {}),
            ...(config.publicPrivacySend ? { purpose: 'public-private-send' as const } : {})
          },
          activity: {
            kind: 'swap',
            senderAddress: source.refundAddress,
            recipientAddress: state.recipientAddress || state.quote.recipient,
            recipientChainId: resolveRheaSwapDestinationIdentity(state.tokenOut, portfolio).chainId,
            assetId: source.asset.asset.id,
            amountRaw: state.review.amountIn,
            feeAssetId: source.networkFeeAsset.asset.id,
            feeLimitRaw: feeRaw
          },
          continue: async task => {
            if (task?.result?.kind === 'awaiting-signature') {
              window.close()
              return
            }
            if (task?.result?.kind !== 'swap') return
            if (task.result.combined) {
              const progress = (await swapApprovalContinuationClient
                .getCombined(task.result.transactionId)
                .catch(() => null)) ?? {
                status: 'approving' as const,
                approvalId: task.result.transactionId
              }
              patch({
                preparedTransfer: null,
                pendingApproval: null,
                combinedProgress: progress,
                combinedNetworkName: source.chain.chain.displayName,
                viewStep: 'approval-pending'
              })
              return
            }
            if (task.result.approvalPending) {
              if (!state.pendingApproval || !walletId || !accountId) {
                throw new Error('Swap approval context changed. Review the Swap again.')
              }
              const graph = await new IndexedDbTransactionRepository().get(
                {
                  keyDomainId: parseKeyDomainId(walletId),
                  accountId: parseAccountId(accountId)
                },
                parseTransactionId(task.result.transactionId)
              )
              if (!graph) throw new Error('Swap approval is unavailable. Review the Swap again.')
              patch({
                submittedApproval: {
                  graph,
                  owner: source.refundAddress,
                  executionMode: config.sourceMode,
                  ...state.pendingApproval.approval
                },
                pendingApproval: null,
                viewStep: 'approval-pending'
              })
              return
            }
            navigateToResult(task.result.transactionHash, task.result.transactionId)
          }
        })
        if (funded.error) patch({ preparationError: funded.error })
        return
      }
      if (state.signingReview) {
        const result = await runWalletConfirm(hostedSigning, () =>
          confirmWalletReview(state.signingReview!)
        )
        patch({ signingReview: null })
        navigateToResult(result.sourceHash, result.transactionId)
        return
      }
      if (swap.isZecSource) {
        if (!zcashSource || !state.quote || !state.review) return
        const selectedFee = selectDepositFee(feeEstimate, feeTier)
        const estimate = await estimateDeposit(feeTier)
        const payment = resolveReviewedPayment(selectedFee, selectedFee, estimate)
        if (!payment) {
          feeEstimate.retry()
          return
        }
        const result = await submitZcashQuoteDeposit(
          {
            network: currentNetwork,
            walletId: walletId!,
            accountId: accountId!,
            account: activeAccount
          },
          {
            to: state.depositAddress,
            amount: formatBaseUnitDecimalAmount(state.review.amountIn, ZEC_DECIMALS),
            from: zcashSource.address,
            fromType: fundingSource,
            displayTo: state.quote.recipient,
            quoteBinding: {
              provider: 'rhea-cross-chain-dex',
              quoteHandle: state.quote.quoteHandle,
              executionId: state.review.executionId,
              router: state.review.router,
              isCrossChain: state.review.isCrossChain,
              destinationChain: state.tokenOut?.blockchain,
              depositAddress: state.depositAddress,
              originAsset: state.tokenIn?.assetId,
              destinationAsset: state.tokenOut?.assetId,
              expectedAmountOut: state.review.estimatedOut,
              minAmountOut: state.review.minAmountOut,
              recipient: state.quote.recipient,
              deadline: getRheaSwapQuoteDeadline(state.quote)
            },
            ...payment,
            feeTier,
            fee: formatBaseUnitDecimalAmount(
              String(
                selectedFee.feeZats ?? previewFeeZats(feeTier, feeEstimate.feeByTier[feeTier])
              ),
              ZEC_DECIMALS
            )
          },
          sendTransaction
        )
        if ('txHash' in result && result.txHash)
          navigateToResult(result.txHash, result.transactionId)
        else if ('error' in result && result.error) patch({ preparationError: result.error })
        return
      }
      const preparedTransfer = state.preparedTransfer
      if (!preparedTransfer) {
        await review()
        return
      }
      const pendingApproval = state.pendingApproval
      if (pendingApproval?.combined && preparedTransfer.family === 'evm') {
        const { graph, review: evmReview } = preparedTransfer.review
        const progress = await swapApprovalContinuationClient.startCombined({
          approvalId: graph.root.id,
          approvalFingerprint: evmReview.payloadFingerprint.digestHex,
          binding: pendingApproval.combined.binding,
          executionMode: config.sourceMode,
          feeBudgetWei: (
            pendingApproval.combined.limit.approvalFeeWei +
            pendingApproval.combined.limit.swapFeeWei
          ).toString(),
          feeSelection: pendingApproval.combined.feeSelection
        })
        patch({
          preparedTransfer: null,
          pendingApproval: null,
          combinedProgress: progress,
          combinedNetworkName: preparedTransfer.source.chain.chain.displayName,
          viewStep: 'approval-pending'
        })
        return
      }
      const rawSubmission = await runWalletConfirm(hostedSigning, () =>
        quoteDepositTransferClient.approve(preparedTransfer)
      )
      patch({ preparedTransfer: null })
      const finished = await finishQuoteDepositSubmission({
        submission: rawSubmission,
        preparedTransfer,
        hostedSigning,
        pendingApproval,
        network: currentNetwork,
        walletId,
        accountId,
        sourceAssetId: state.tokenIn?.assetId ?? '',
        destinationAssetId: state.tokenOut?.assetId ?? '',
        amountIn: state.amountIn,
        recipientAddress: state.recipientAddress,
        sourceMode: config.sourceMode,
        destinationMode: config.destinationMode,
        customRecipient: config.customRecipient,
        quoteHandle: state.quote?.quoteHandle,
        quoteRequestKey: liveQuoteRequest?.key,
        purpose: config.publicPrivacySend ? 'public-private-send' : undefined,
        networkName: preparedTransfer.source.chain.chain.displayName
      })
      if (finished.kind === 'closed') return
      if (finished.kind === 'submitted') {
        patch({
          submittedApproval: finished.approval,
          pendingApproval: null,
          viewStep: 'approval-pending'
        })
        return
      }
      const result = finished.submission.value
      if (pendingApproval) {
        if (result.status !== 'broadcast') {
          patch({
            viewStep: 'input',
            quote: null,
            review: null,
            quoteError: 'Approval was not submitted.'
          })
          return
        }
        patch({
          submittedApproval: {
            graph: result.graph,
            owner: preparedTransfer.source.refundAddress,
            executionMode: config.sourceMode,
            ...pendingApproval.approval
          },
          pendingApproval: null,
          viewStep: 'approval-pending'
        })
        return
      }
      if (!('graph' in result) || !result.graph) {
        throw new Error('This transfer is not ready for confirmation.')
      }
      const origin = result.graph.segments.filter(segment => segment.role === 'origin').at(-1)
      navigateToResult(origin?.evidence?.transactionHash, result.graph.root.id)
    } catch (error) {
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
    estimateDeposit,
    feeEstimate,
    feeTier,
    fundingSource,
    gas,
    hostedSigning,
    liveQuoteRequest,
    navigateToResult,
    patch,
    portfolio,
    quoteReview.isAccepted,
    review,
    sendTransaction,
    sourceCapabilities,
    stationPaysGas,
    swap.isZecSource,
    walletId,
    walletOwnedSource,
    zcashSource
  ])

  return {
    swap,
    review,
    confirm,
    acceptQuote,
    returnToInput,
    maximum,
    navigateToResult,
    walletOwnedSource,
    sourceMode: config.sourceMode,
    destinationMode: config.destinationMode,
    liveQuoteRequest,
    feeEstimate,
    quoteExpired,
    quoteAccepted,
    quoteAcceptanceLabel,
    quoteChanges: reviewStatus.changes,
    reviewedFeeSelection,
    reviewedFeeTier: activeReviewFeeTier,
    quoteRetryable,
    retryQuote,
    preparedFeeUnaffordable,
    reviewBalanceSymbol,
    gasStationSupported: Boolean(config.allowGasStation) && gasStationCatalog.supported,
    gasStationCatalogLoading: gasStationCatalog.loading,
    gas,
    stationPaysGas,
    sequence
  }
}
