import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  EVM_GAS_PAYMENT_PROTOCOL,
  isEvmGasPaymentChainEnabled,
  listEvmGasPaymentTokens
} from '@/config/evm-gas-payment'
import { NETWORK_FEE_TIERS, type NetworkFeeTier } from '@/core/transactions/domain'
import {
  EVM_GAS_CONFIRM_FRESHNESS_TIMEOUT_MS,
  EVM_GAS_POPUP_TIMEOUT_PADDING_MS,
  EVM_GAS_PREPARE_TIMEOUT_MS,
  EVM_GAS_QUOTE_TIMEOUT_MS,
  EVM_GAS_REVIEW_REFRESH_TIMEOUT_MS,
  EVM_GAS_SEND_TIMEOUT_MS
} from '@/infrastructure/chains/evm/gas-payment/timeouts'
import { configuredEvmGasApiOrigin } from '@/infrastructure/chains/evm/gas-payment/gas-worker-client'
import { LatestAttempt } from '@/lib/async-utils'
import { formatBaseUnitAmount } from '@/lib/number-format'
import type { EvmTransferSubmission } from '@/popup/services/evm-wallet-client'
import { evmWalletClient } from '@/popup/services/evm-wallet-client'
import {
  EvmGasPaymentClientError,
  evmGasPaymentClient,
  type EvmGasPaymentQuoteResult,
  type EvmSponsoredReview
} from '@/popup/services/evm-gas-payment-client'
import type { EvmGasTokenOption } from '@/popup/components/evm/EvmGasTokenSelector'
import type { NetworkFeePreviews } from '@/popup/services/network-fee-presentation'
import type { TransactionNoticeContent } from '@/popup/components/transaction/TransactionNotice'
import {
  evmGasPaymentDelegationLine,
  evmGasPaymentPrepareFailureMessage,
  evmGasPaymentReviewAction,
  evmGasPaymentSpeed,
  evmGasQuoteUnavailableMessage,
  isEvmGasPaymentAssetBlocked,
  isEvmGasPaymentSurfaceEnabled,
  resolveEvmGasPaymentCandidates,
  selectEvmGasPayment,
  type EvmGasPaymentDelegation,
  type EvmGasPaymentReviewPhase,
  type EvmGasPaymentSelection,
  type EvmGasPaymentTokenConfig
} from '@/popup/services/evm-gas-payment'
import {
  recordSendApprovalFailure,
  recordSendResult,
  recordSendSubmission
} from '@/popup/services/send-transaction-analytics'
import type { EvmSendRoute } from '@/popup/services/evm-send-routing'
import type { EvmSendSourceMode } from '@/popup/services/evm-send-validation'
import { useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'

const QUOTE_TIMEOUT_MS = EVM_GAS_QUOTE_TIMEOUT_MS + EVM_GAS_POPUP_TIMEOUT_PADDING_MS
const PREPARE_TIMEOUT_MS = EVM_GAS_PREPARE_TIMEOUT_MS + EVM_GAS_POPUP_TIMEOUT_PADDING_MS
const REFRESH_TIMEOUT_MS = EVM_GAS_REVIEW_REFRESH_TIMEOUT_MS + EVM_GAS_POPUP_TIMEOUT_PADDING_MS
// Approve performs the confirm-time freshness check and then the send.
const APPROVE_TIMEOUT_MS =
  EVM_GAS_CONFIRM_FRESHNESS_TIMEOUT_MS + EVM_GAS_SEND_TIMEOUT_MS + EVM_GAS_POPUP_TIMEOUT_PADDING_MS
const QUOTE_DEBOUNCE_MS = 450
const SILENT_RETRY_DELAY_MS = 2_000

interface GasReview extends EvmSponsoredReview {
  readonly intentKey: string
  readonly amount: string
  readonly amountRaw: string
  readonly recipient: string
  readonly symbol: string
  readonly decimals: number
  readonly acceptedFeeRaw: string
}

export function useEvmGasPayment({
  active,
  networkMode,
  chainId,
  walletId,
  accountId,
  accountKind,
  sourceMode,
  sendPrivately,
  route,
  assetId,
  assetSymbol,
  assetBlocked,
  portfolioAssets,
  nativeBalanceRaw,
  nativeSymbol,
  nativeEstimateInsufficient,
  nativeFeeText,
  recipient,
  amount,
  amountRaw,
  validRecipient,
  feeTier,
  intentKey,
  onSubmitted
}: {
  readonly active: boolean
  readonly networkMode: 'mainnet' | 'testnet'
  readonly chainId: string
  readonly walletId: string | null
  readonly accountId: string | null
  readonly accountKind: 'software' | 'hardware' | 'private-key' | null
  readonly sourceMode: EvmSendSourceMode
  readonly sendPrivately: boolean
  readonly route: EvmSendRoute
  readonly assetId: string
  readonly assetSymbol: string
  readonly assetBlocked: boolean
  readonly portfolioAssets: readonly {
    readonly id: string
    readonly chainId: string
    readonly namespace: string
    readonly reference: string
    readonly decimals: number
    readonly symbol: string
    readonly balanceRaw: string
  }[]
  readonly nativeBalanceRaw: string | null
  readonly nativeSymbol: string
  readonly nativeEstimateInsufficient: boolean
  readonly nativeFeeText: string | null
  readonly recipient: string
  readonly amount: string
  readonly amountRaw: string | null
  readonly validRecipient: boolean
  readonly feeTier: NetworkFeeTier
  readonly intentKey: string
  readonly onSubmitted: (submission: EvmTransferSubmission) => void
}) {
  const [manual, setManual] = useState<EvmGasPaymentSelection | null>(null)
  const [delegation, setDelegation] = useState<EvmGasPaymentDelegation | null>(null)
  const [degraded, setDegraded] = useState(false)
  const [quote, setQuote] = useState<EvmGasPaymentQuoteResult | null>(null)
  const [quoteLoading, setQuoteLoading] = useState(false)
  const [quoteError, setQuoteError] = useState<EvmGasPaymentClientError | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [prepareError, setPrepareError] = useState<string | null>(null)
  const [review, setReview] = useState<GasReview | null>(null)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [approving, setApproving] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const reviewRef = useRef<GasReview | null>(null)
  const intentRef = useRef(intentKey)
  const selectionRef = useRef<EvmGasPaymentSelection>({ kind: 'native' })
  const quoteAttempt = useRef(new LatestAttempt())
  const prepareAttempt = useRef(new LatestAttempt())
  const reviewAttempt = useRef(new LatestAttempt())
  const prefetchAttempt = useRef(new LatestAttempt())
  reviewRef.current = review
  intentRef.current = intentKey

  const originConfigured = configuredEvmGasApiOrigin().length > 0
  const configured = useMemo(
    () => readConfiguredTokens(networkMode, chainId),
    [networkMode, chainId]
  )
  const eligible =
    isEvmGasPaymentSurfaceEnabled({
      originConfigured,
      chainEnabled: configured.enabled,
      accountKind,
      sourceMode,
      sendPrivately,
      assetBlocked: assetBlocked || isEvmGasPaymentAssetBlocked(undefined)
    }) && route === 'onchain'
  const candidates = useMemo(
    () =>
      eligible ? resolveEvmGasPaymentCandidates(chainId, configured.tokens, portfolioAssets) : [],
    [eligible, chainId, configured.tokens, portfolioAssets]
  )
  const visibleCandidates = delegation?.state === 'contract' ? [] : candidates
  const canQuote =
    eligible &&
    active &&
    visibleCandidates.length > 0 &&
    validRecipient &&
    amountRaw !== null &&
    /^(0|[1-9][0-9]*)$/.test(amountRaw) &&
    BigInt(amountRaw) > 0n
  const quoteKey = JSON.stringify([
    canQuote,
    networkMode,
    chainId,
    walletId,
    accountId,
    assetId,
    recipient,
    amountRaw,
    feeTier,
    visibleCandidates.map(candidate => candidate.assetId).join(',')
  ])
  const requestQuoteRef = useRef<
    (attempt: number, manualRetry: boolean, allowAutoRetry: boolean) => Promise<void>
  >(async () => undefined)

  requestQuoteRef.current = async (attempt, manualRetry, allowAutoRetry) => {
    if (!canQuote || !amountRaw || !walletId || !accountId) return
    setQuoteLoading(true)
    setRetrying(manualRetry)
    if (manualRetry) setQuoteError(null)
    try {
      const result = await evmGasPaymentClient.estimateQuote(
        JSON.stringify([
          networkMode,
          chainId,
          walletId,
          accountId,
          assetId,
          recipient,
          amountRaw,
          feeTier
        ]),
        {
          chainId,
          assetId,
          recipient,
          amountRaw,
          feeTier,
          speed: evmGasPaymentSpeed(feeTier),
          ...(manualRetry ? { manualRetry: true } : {})
        },
        QUOTE_TIMEOUT_MS,
        !manualRetry
      )
      if (!quoteAttempt.current.isCurrent(attempt)) return
      const normalized = normalizeDelegation(result)
      setQuote({ ...result, state: normalized.state })
      setDelegation(normalized)
      setDegraded(result.degraded)
      setQuoteError(null)
    } catch (error) {
      if (!quoteAttempt.current.isCurrent(attempt)) return
      const failure = asGasError(error)
      if (failure.code === 'gas-payment-degraded') setDegraded(true)
      if (allowAutoRetry && failure.retriable && failure.code !== 'gas-payment-degraded') {
        await wait(SILENT_RETRY_DELAY_MS)
        if (!quoteAttempt.current.isCurrent(attempt)) return
        await requestQuoteRef.current(attempt, false, false)
        return
      }
      setQuoteError(failure)
    } finally {
      if (quoteAttempt.current.isCurrent(attempt)) {
        setQuoteLoading(false)
        setRetrying(false)
      }
    }
  }

  useEffect(() => {
    setManual(null)
    setQuote(null)
    setQuoteError(null)
    setDelegation(null)
    setDegraded(false)
    setPrepareError(null)
  }, [networkMode, chainId, walletId, accountId])

  useEffect(() => {
    if (!eligible || !walletId || !accountId) return
    const attempt = prefetchAttempt.current.begin()
    const key = JSON.stringify([networkMode, chainId, walletId, accountId])
    void evmGasPaymentClient.prefetch(key, chainId, QUOTE_TIMEOUT_MS).then(
      result => {
        if (!prefetchAttempt.current.isCurrent(attempt)) return
        setDelegation(normalizeDelegation(result))
        setDegraded(current => current || result.degraded)
      },
      () => undefined
    )
    return () => prefetchAttempt.current.invalidate()
  }, [eligible, networkMode, chainId, walletId, accountId])

  useEffect(() => {
    if (!canQuote) {
      setQuote(null)
      setQuoteError(null)
      setQuoteLoading(false)
      return
    }
    const attempt = quoteAttempt.current.begin()
    setQuoteLoading(true)
    const timer = window.setTimeout(() => {
      void requestQuoteRef.current(attempt, false, true)
    }, QUOTE_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      quoteAttempt.current.invalidate()
    }
  }, [canQuote, quoteKey])

  useEffect(() => {
    const current = reviewRef.current
    if (!current || current.intentKey === intentKey) return
    setReview(null)
    setReviewError(null)
    void evmWalletClient.rejectTransfer(current.transactionId).catch(() => undefined)
  }, [intentKey])

  useEffect(() => {
    if (active) return
    const current = reviewRef.current
    if (!current) return
    setReview(null)
    setReviewError(null)
    void evmWalletClient.rejectTransfer(current.transactionId).catch(() => undefined)
  }, [active])

  const quotes = useMemo(() => {
    const views: Record<string, { feeRaw: string | null; unavailable?: boolean }> = {}
    for (const token of quote?.tokens ?? []) {
      views[token.assetId] = {
        feeRaw: token.feeRaw,
        ...(token.unavailable ? { unavailable: true } : {})
      }
    }
    return views
  }, [quote])
  const selection = selectEvmGasPayment({
    manual,
    nativeBalanceRaw,
    nativeEstimateInsufficient,
    transferAssetId: assetId,
    transferAmountRaw: amountRaw,
    candidates: visibleCandidates,
    quotes,
    quotesReady: quote !== null && quoteError === null,
    degraded
  })
  const selectorVisible = eligible && visibleCandidates.length > 0
  const paymentSelection = selection.selection
  const payingWithToken = selectorVisible && paymentSelection.kind === 'token'
  selectionRef.current = paymentSelection
  useEffect(() => {
    if (payingWithToken || !reviewRef.current) return
    const current = reviewRef.current
    reviewRef.current = null
    setReview(null)
    setReviewError(null)
    setUncertain(false)
    void evmWalletClient.rejectTransfer(current.transactionId).catch(() => undefined)
  }, [payingWithToken, review])
  const selectedCandidate =
    paymentSelection.kind === 'token'
      ? (visibleCandidates.find(candidate => candidate.assetId === paymentSelection.assetId) ??
        null)
      : null
  const selectedQuote = selectedCandidate
    ? quote?.tokens.find(token => token.assetId === selectedCandidate.assetId)
    : undefined
  const usableFeeRaw =
    payingWithToken && !quoteLoading && !quoteError && !degraded && !selection.manualInvalid
      ? (selectedQuote?.feeRaw ?? null)
      : null

  const retry = useCallback((assetIdToSelect?: string) => {
    if (assetIdToSelect) setManual({ kind: 'token', assetId: assetIdToSelect })
    const attempt = quoteAttempt.current.begin()
    void requestQuoteRef.current(attempt, true, false)
  }, [])

  const applyReview = (
    next: EvmSponsoredReview,
    cap: string | null,
    details: { readonly symbol: string; readonly decimals: number },
    captured: {
      readonly intentKey: string
      readonly amount: string
      readonly amountRaw: string
      readonly recipient: string
    }
  ) => {
    const previous = reviewRef.current
    if (previous && previous.transactionId !== next.transactionId) {
      void evmWalletClient.rejectTransfer(previous.transactionId).catch(() => undefined)
    }
    const acceptedFeeRaw = cap ?? next.feeRaw
    const applied: GasReview = {
      ...next,
      delegation: normalizeDelegation(next.delegation),
      intentKey: captured.intentKey,
      amount: captured.amount,
      amountRaw: captured.amountRaw,
      recipient: captured.recipient,
      symbol: details.symbol,
      decimals: details.decimals,
      acceptedFeeRaw
    }
    reviewRef.current = applied
    setReview(applied)
    setReviewError(null)
    setUncertain(false)
    setDelegation(applied.delegation)
  }

  const prepare = async () => {
    const candidate = selectedCandidate
    if (!payingWithToken || !candidate || !amountRaw || !validRecipient || preparing || approving)
      return
    const attempt = prepareAttempt.current.begin()
    const captured = { intentKey, amount, amountRaw, recipient }
    const renewing = reviewRef.current?.intentKey === intentKey
    const cap = renewing ? (reviewRef.current?.acceptedFeeRaw ?? null) : null
    setPreparing(true)
    setPrepareError(null)
    try {
      const next = await evmGasPaymentClient.prepare(
        {
          chainId,
          assetId,
          recipient,
          amountRaw,
          feeTokenAssetId: candidate.assetId,
          feeTier,
          speed: evmGasPaymentSpeed(feeTier)
        },
        PREPARE_TIMEOUT_MS
      )
      const stillSelected =
        selectionRef.current.kind === 'token' && selectionRef.current.assetId === candidate.assetId
      if (
        !prepareAttempt.current.isCurrent(attempt) ||
        intentRef.current !== captured.intentKey ||
        !stillSelected
      ) {
        await evmWalletClient.rejectTransfer(next.transactionId).catch(() => undefined)
        return
      }
      applyReview(next, cap, candidate, captured)
    } catch (error) {
      if (!prepareAttempt.current.isCurrent(attempt) || intentRef.current !== captured.intentKey)
        return
      const failure = asGasError(error)
      if (failure.review) {
        applyReview(failure.review, cap, candidate, captured)
        return
      }
      if (renewing) setReviewError(failure.message)
      else setPrepareError(evmGasPaymentPrepareFailureMessage(candidate.symbol))
    } finally {
      if (prepareAttempt.current.isCurrent(attempt)) setPreparing(false)
    }
  }

  const refreshReview = async () => {
    const current = reviewRef.current
    if (!current || refreshing || approving || preparing) return
    const attempt = reviewAttempt.current.begin()
    setRefreshing(true)
    try {
      const next = await evmGasPaymentClient.refresh(current.transactionId, REFRESH_TIMEOUT_MS)
      if (!reviewAttempt.current.isCurrent(attempt) || intentRef.current !== current.intentKey) {
        await evmWalletClient.rejectTransfer(next.transactionId).catch(() => undefined)
        return
      }
      applyReview(next, current.acceptedFeeRaw, current, current)
    } catch (error) {
      if (!reviewAttempt.current.isCurrent(attempt)) return
      const failure = asGasError(error)
      if (failure.review && intentRef.current === current.intentKey) {
        applyReview(failure.review, current.acceptedFeeRaw, current, current)
        return
      }
      if (current.expiresAt <= Date.now()) setReviewError(failure.message)
    } finally {
      if (reviewAttempt.current.isCurrent(attempt)) setRefreshing(false)
    }
  }

  const feeChange =
    review && rawExceeds(review.feeRaw, review.acceptedFeeRaw)
      ? { previous: review.acceptedFeeRaw, current: review.feeRaw }
      : null
  const expired = useQuoteReviewTimer({
    expiresAt: review?.expiresAt ?? null,
    active: review !== null,
    refresh:
      review && !feeChange && !reviewError && !uncertain && !approving && !refreshing && !preparing
        ? () => void refreshReview()
        : undefined,
    autoRefreshMs: 60_000
  })
  const phase: EvmGasPaymentReviewPhase | null = !review
    ? null
    : uncertain
      ? 'ready'
      : reviewError
        ? 'prepare-failed'
        : expired
          ? 'expired'
          : feeChange
            ? 'fee-changed'
            : 'ready'

  const acceptFee = () => {
    setReview(current => {
      if (!current) return current
      const accepted = { ...current, acceptedFeeRaw: current.feeRaw }
      reviewRef.current = accepted
      return accepted
    })
  }

  const approve = async () => {
    const current = reviewRef.current
    if (!current || approving || preparing || refreshing || uncertain) return
    if (rawExceeds(current.feeRaw, current.acceptedFeeRaw)) return
    if (Date.now() >= current.expiresAt) {
      setReview(value => (value ? { ...value, expiresAt: Date.now() - 1 } : value))
      return
    }
    setApproving(true)
    setReviewError(null)
    if (current.graph) recordSendSubmission(current.graph, assetSymbol, sourceMode)
    try {
      const submission = await evmGasPaymentClient.approve(
        current.transactionId,
        current.payloadFingerprint,
        APPROVE_TIMEOUT_MS
      )
      if (intentRef.current !== current.intentKey) return
      reviewRef.current = null
      setReview(null)
      recordSendResult(submission.graph, assetSymbol, sourceMode)
      onSubmitted(submission)
    } catch (error) {
      const failure = asGasError(error)
      if (current.graph) recordSendApprovalFailure(current.graph, assetSymbol, sourceMode)
      if (failure.code === 'gas-quote-expired' || failure.code === 'expired') {
        setReview(value => (value ? { ...value, expiresAt: Date.now() - 1 } : value))
        return
      }
      if (failure.review) {
        applyReview(failure.review, current.acceptedFeeRaw, current, current)
        return
      }
      if (failure.code === 'user-operation-uncertain') {
        if (failure.graph) {
          reviewRef.current = null
          setReview(null)
          recordSendResult(failure.graph, assetSymbol, sourceMode)
          onSubmitted({ status: 'signed-pending-broadcast', graph: failure.graph })
          return
        }
        setUncertain(true)
        setReviewError(failure.message)
        return
      }
      setReviewError(failure.message)
    } finally {
      setApproving(false)
    }
  }

  const confirmReview = async () => {
    if (!review) return
    if (phase === 'prepare-failed' || phase === 'expired') {
      await prepare()
      return
    }
    if (phase === 'fee-changed') {
      acceptFee()
      return
    }
    await approve()
  }

  const closeReview = async () => {
    const current = reviewRef.current
    prepareAttempt.current.invalidate()
    reviewAttempt.current.invalidate()
    reviewRef.current = null
    setReview(null)
    setReviewError(null)
    setUncertain(false)
    if (current) await evmWalletClient.rejectTransfer(current.transactionId).catch(() => undefined)
  }

  const reviewAction =
    phase === null
      ? null
      : evmGasPaymentReviewAction({
          phase,
          onConfirm: () => void confirmReview(),
          onRefresh: () => void prepare(),
          onAcceptFee: acceptFee,
          confirmDisabled: approving || preparing || refreshing || uncertain
        })
  const tokenOptions: EvmGasTokenOption[] = visibleCandidates.map(candidate => {
    const tokenQuote = quote?.tokens.find(token => token.assetId === candidate.assetId)
    const selected = selectedCandidate?.assetId === candidate.assetId
    const rowError = selected ? quoteError : null
    const unavailable = degraded || tokenQuote?.unavailable != null || rowError !== null
    const retriable =
      degraded || tokenQuote?.unavailable?.retriable === true || rowError?.retriable === true
    const unavailableMessage = degraded
      ? 'Unavailable'
      : (tokenQuote?.unavailable?.message ?? rowError?.message ?? null)
    return {
      assetId: candidate.assetId,
      symbol: candidate.symbol,
      feeText:
        tokenQuote?.feeRaw && !unavailable
          ? formatBaseUnitAmount(tokenQuote.feeRaw, candidate.decimals)
          : null,
      loading: quoteLoading && !degraded && !tokenQuote?.unavailable,
      unavailable: unavailable && !quoteLoading,
      unavailableMessage,
      retriable
    }
  })
  const feeSymbol = selectedCandidate?.symbol ?? nativeSymbol
  const feeText =
    selectedCandidate && usableFeeRaw
      ? formatBaseUnitAmount(usableFeeRaw, selectedCandidate.decimals)
      : null
  const feeNotice: TransactionNoticeContent | null =
    payingWithToken && !quoteLoading && quoteError
      ? quoteError.retriable
        ? {
            message: evmGasQuoteUnavailableMessage(feeSymbol),
            tone: 'warning',
            onRetry: () => retry(),
            retrying
          }
        : { message: quoteError.message }
      : payingWithToken && selection.manualInvalid
        ? { message: selectedQuote?.unavailable?.message ?? 'Unavailable' }
        : null
  const prepareNotice: TransactionNoticeContent | null = prepareError
    ? {
        message: prepareError,
        tone: 'warning',
        onRetry: () => void prepare(),
        retrying: preparing
      }
    : null

  const loadTierPreviews = useCallback(async (): Promise<NetworkFeePreviews> => {
    const tokenQuote = selectedCandidate
      ? quote?.tokens.find(token => token.assetId === selectedCandidate.assetId)
      : undefined
    const previews: NetworkFeePreviews = {}
    if (!selectedCandidate || !tokenQuote) return previews
    for (const tier of NETWORK_FEE_TIERS) {
      const raw = tokenQuote.tierFeeRaw[tier] ?? (tier === feeTier ? tokenQuote.feeRaw : null)
      if (!raw) continue
      previews[tier] = {
        amount: formatBaseUnitAmount(raw, selectedCandidate.decimals),
        symbol: selectedCandidate.symbol,
        approximate: tier !== feeTier
      }
    }
    return previews
  }, [feeTier, quote, selectedCandidate])

  return {
    selectorVisible,
    payingWithToken,
    blocksContinue:
      payingWithToken &&
      (quoteLoading ||
        retrying ||
        preparing ||
        degraded ||
        selection.manualInvalid ||
        quoteError !== null ||
        usableFeeRaw === null),
    continueLoading: payingWithToken && (quoteLoading || retrying || preparing),
    feeNotice,
    prepareNotice,
    nativeSymbol,
    nativeFeeText,
    tokens: tokenOptions,
    selected: paymentSelection.kind === 'native' ? 'native' : paymentSelection.assetId,
    selectedSymbol: feeSymbol,
    selectedFeeText: payingWithToken ? feeText : nativeFeeText,
    selectedLoading: payingWithToken && quoteLoading,
    feeRaw: usableFeeRaw,
    feeTokenAssetId: selectedCandidate?.assetId ?? null,
    feeDecimals: selectedCandidate?.decimals ?? null,
    feeText,
    loadTierPreviews,
    selectPayment: (next: 'native' | string) => {
      setPrepareError(null)
      setManual(next === 'native' ? { kind: 'native' } : { kind: 'token', assetId: next })
    },
    retry,
    error: quoteError !== null,
    errorMessage: quoteError?.message ?? null,
    retrying,
    review,
    phase,
    reviewAction,
    reviewError,
    expired,
    feeChange,
    delegationLine: review ? evmGasPaymentDelegationLine(review.delegation) : null,
    approving,
    refreshing,
    preparing,
    confirmReview,
    closeReview,
    prepare
  }
}

function readConfiguredTokens(
  networkMode: 'mainnet' | 'testnet',
  chainId: string
): { readonly enabled: boolean; readonly tokens: readonly EvmGasPaymentTokenConfig[] } {
  try {
    if (!isEvmGasPaymentChainEnabled(networkMode, chainId)) return { enabled: false, tokens: [] }
    return {
      enabled: true,
      tokens: listEvmGasPaymentTokens(networkMode, chainId).map(token => ({
        address: token.address,
        symbol: token.symbol,
        decimals: token.decimals,
        priority: token.priority,
        ...(token.approveResetRequired ? { approveResetRequired: true } : {})
      }))
    }
  } catch {
    return { enabled: false, tokens: [] }
  }
}

function normalizeDelegation(delegation: EvmGasPaymentDelegation): EvmGasPaymentDelegation {
  if (
    delegation.state === 'other' &&
    delegation.delegate?.toLowerCase() === EVM_GAS_PAYMENT_PROTOCOL.delegate.toLowerCase()
  ) {
    return { state: 'ours' }
  }
  return delegation
}

function asGasError(error: unknown): EvmGasPaymentClientError {
  return error instanceof EvmGasPaymentClientError
    ? error
    : new EvmGasPaymentClientError('gas-quote-unavailable', 'The fee quote is unavailable.', true)
}

function rawExceeds(feeRaw: string, capRaw: string): boolean {
  try {
    return BigInt(feeRaw) > BigInt(capRaw)
  } catch {
    return false
  }
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => {
    window.setTimeout(resolve, ms)
  })
}

export type EvmGasPaymentState = ReturnType<typeof useEvmGasPayment>
