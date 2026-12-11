import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type {
  ConfidentialFundingPreview,
  ConfidentialFundingReview
} from '@/core/transactions/confidential-funding'
import type { Network } from '@/types'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatShieldSymbol } from '@/lib/format'
import { useQuoteReview, useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'
import {
  confidentialFundingClient,
  type PrepareConfidentialFundingRequest
} from '@/popup/pages/shield/client/confidential-funding-client'
import {
  getSwapQuoteFailureMessage,
  isSwapQuoteTimeout,
  SWAP_QUOTE_DISPLAY_ERROR
} from '@/services/swap/providers/rhea/quote-errors'
import {
  canOpenShieldActivity,
  isUnsignedShieldTerminal,
  type ShieldFundingAsset
} from '@/popup/pages/shield/model/transfer'
import {
  buildShieldSwapRequest,
  matchesShieldSwapReview
} from '@/popup/pages/shield/model/swap-form'
import {
  confidentialQuoteTerms,
  shieldSwapPreviewTerms
} from '@/popup/pages/swap/model/quote-review'
import type {
  ConfidentialActivityDisplay,
  ConfidentialActivityTarget
} from '@/popup/components/transaction/ConfidentialActivitySheet'

type ShieldBalance = Readonly<{ tokenId: string; available: string }>

export type PreparedShieldSwap = Readonly<{
  review: ConfidentialFundingReview
  request: PrepareConfidentialFundingRequest
  from: ShieldFundingAsset
  to: ShieldFundingAsset
  amount: string
}>

export type ShieldSwapActivity = Readonly<{
  plan: ConfidentialActivityTarget
  display?: ConfidentialActivityDisplay
}>

function shieldSwapQuoteErrorMessage(cause: unknown): string {
  const quoteMessage = getSwapQuoteFailureMessage(cause)
  if (isSwapQuoteTimeout(cause) || quoteMessage === SWAP_QUOTE_DISPLAY_ERROR)
    return SWAP_QUOTE_DISPLAY_ERROR
  return quoteMessage ?? (cause instanceof Error ? cause.message : 'Swap quote unavailable')
}

export function useShieldSwapReview(input: {
  readonly active: boolean
  readonly account: Readonly<{ walletId: string; accountId: string }> | null
  readonly canManageNear: boolean
  readonly from: ShieldFundingAsset | null
  readonly to: ShieldFundingAsset | null
  readonly trustedBalances: readonly ShieldBalance[] | null
  readonly validAmount: boolean
  readonly previewRequest: PrepareConfidentialFundingRequest | null
  readonly preview: ConfidentialFundingPreview | null
  readonly connectShieldRequired: boolean
  readonly network: Network
  readonly amount: string
  readonly setAmount: Dispatch<SetStateAction<string>>
  readonly nativeZecRecipient: string | undefined
  readonly nativeZecDestination: 'transparent' | 'shielded' | null
  readonly slippageBps: number
  readonly draftKey: string
  readonly busy: boolean
  readonly setBusy: Dispatch<SetStateAction<boolean>>
  readonly error: string | null
  readonly setError: Dispatch<SetStateAction<string | null>>
  readonly scopeStillCurrent: () => boolean
  readonly draftStillCurrent: () => boolean
  readonly navigate: (path: string) => void
}) {
  const {
    active,
    account,
    canManageNear,
    from,
    to,
    trustedBalances,
    validAmount,
    previewRequest,
    preview,
    connectShieldRequired,
    network,
    amount,
    setAmount,
    nativeZecRecipient,
    nativeZecDestination,
    slippageBps,
    draftKey,
    busy,
    setBusy,
    error,
    setError,
    scopeStillCurrent,
    draftStillCurrent,
    navigate
  } = input
  const [prepared, setPrepared] = useState<PreparedShieldSwap | null>(null)
  const [activeActivity, setActiveActivity] = useState<ShieldSwapActivity | null>(null)
  const quoteReview = useQuoteReview()
  const [refreshingReview, setRefreshingReview] = useState(false)
  const [showReviewMore, setShowReviewMore] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const cancelledPlanId = useRef<string | null>(null)
  const reviewRequestId = useRef(0)
  const confirmationAttempt = useRef<string | null>(null)

  const resetReview = () => {
    reviewRequestId.current += 1
    setPrepared(null)
    quoteReview.reset()
    setActiveActivity(null)
    setRefreshingReview(false)
    setUncertain(false)
    confirmationAttempt.current = null
  }
  const pauseReview = () => {
    reviewRequestId.current += 1
    setRefreshingReview(false)
  }
  const openActivity = (transactionId: string) => {
    if (!scopeStillCurrent() || !account) return
    const display: ConfidentialActivityDisplay | undefined = prepared
      ? {
          operation: 'swap',
          amount: prepared.amount,
          symbol: formatShieldSymbol(prepared.from.asset.metadata.symbol),
          receiveAmount: formatBaseUnitDecimalAmount(
            prepared.review.expectedOutputRaw,
            prepared.to.asset.metadata.decimals
          ),
          receiveSymbol: formatShieldSymbol(prepared.to.asset.metadata.symbol),
          network: prepared.request.externalRecipient
            ? 'NEAR Confidential → Zcash'
            : 'NEAR Confidential',
          recipient: prepared.request.externalRecipient
        }
      : undefined
    setPrepared(null)
    quoteReview.reset()
    setAmount('')
    setUncertain(false)
    setError(null)
    setActiveActivity({
      plan: {
        network,
        keyDomainId: account.walletId,
        accountId: account.accountId,
        transactionId
      },
      display
    })
  }
  const prepare = async () => {
    if (
      !account ||
      !canManageNear ||
      !from ||
      !to ||
      !trustedBalances ||
      !validAmount ||
      !previewRequest ||
      !preview ||
      preview.expiresAt <= Date.now() + 5_000 ||
      connectShieldRequired ||
      busy ||
      !draftStillCurrent()
    )
      return
    const requestId = ++reviewRequestId.current
    setBusy(true)
    setError(null)
    quoteReview.reset()
    try {
      const request = buildShieldSwapRequest({
        network,
        keyDomainId: account.walletId,
        accountId: account.accountId,
        from,
        to,
        amount,
        balances: trustedBalances,
        nativeZecRecipient,
        nativeZecFundingSource: nativeZecDestination ?? undefined,
        slippageBps
      })
      quoteReview.begin(draftKey, shieldSwapPreviewTerms(preview, request.operation))
      const review = await confidentialFundingClient.prepare(request)
      if (!draftStillCurrent()) {
        if (review.phase === 'prepared')
          void confidentialFundingClient.cancel(review.planId).catch(() => {})
        return
      }
      if (review.phase !== 'prepared') {
        openActivity(review.transactionId)
        return
      }
      if (!matchesShieldSwapReview(review, request)) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        throw new Error('Swap review changed. Try again.')
      }
      confirmationAttempt.current = null
      setUncertain(false)
      if (
        !quoteReview.stage(draftKey, {
          id: JSON.stringify([review.planId, review.payloadFingerprint]),
          terms: confidentialQuoteTerms(review),
          expiresAt: review.expiresAt
        })
      ) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        return
      }
      cancelledPlanId.current = null
      setPrepared({ review, request, from, to, amount })
    } catch (cause) {
      if (draftStillCurrent()) {
        quoteReview.reset()
        setError(shieldSwapQuoteErrorMessage(cause))
      }
    } finally {
      if (scopeStillCurrent() && reviewRequestId.current === requestId) setBusy(false)
    }
  }
  const inspectPlan = async (planId: string) => {
    const plan = await confidentialFundingClient.get(planId)
    if (!scopeStillCurrent()) return 'changed'
    if (canOpenShieldActivity(plan)) {
      openActivity(plan.transactionId)
      return 'started'
    }
    if (isUnsignedShieldTerminal(plan)) {
      setPrepared(null)
      quoteReview.reset()
      setUncertain(false)
      setError('Swap was not started. Try again.')
      return 'failed'
    }
    return plan.phase === 'prepared' ? 'prepared' : 'pending'
  }
  const reviewMatchesDraft =
    prepared !== null &&
    previewRequest !== null &&
    (prepared.request.purpose !== 'same-asset-zec-swap' || validAmount) &&
    JSON.stringify(previewRequest) === JSON.stringify(prepared.request)
  const refreshReview = async () => {
    if (!prepared || busy || uncertain || !canManageNear || !scopeStillCurrent()) return
    if (!reviewMatchesDraft || !draftStillCurrent()) {
      setError('Swap details changed. Go back and review again.')
      return
    }
    const requestId = ++reviewRequestId.current
    setBusy(true)
    setRefreshingReview(true)
    setError(null)
    const current = prepared
    try {
      if (
        confirmationAttempt.current === current.review.planId &&
        (await inspectPlan(current.review.planId)) !== 'prepared'
      )
        return
      if (!draftStillCurrent()) return
      if (cancelledPlanId.current !== current.review.planId) {
        await confidentialFundingClient.cancel(current.review.planId)
        cancelledPlanId.current = current.review.planId
      }
      if (!draftStillCurrent()) {
        setPrepared(previous =>
          previous?.review.planId === current.review.planId ? null : previous
        )
        if (reviewRequestId.current === requestId) quoteReview.reset()
        return
      }
      const review = await confidentialFundingClient.prepare(current.request)
      if (!draftStillCurrent()) {
        if (review.phase === 'prepared')
          void confidentialFundingClient.cancel(review.planId).catch(() => {})
        setPrepared(previous =>
          previous?.review.planId === current.review.planId ? null : previous
        )
        if (reviewRequestId.current === requestId) quoteReview.reset()
        return
      }
      if (review.phase !== 'prepared') {
        openActivity(review.transactionId)
        return
      }
      if (!matchesShieldSwapReview(review, current.request)) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        throw new Error('Swap review changed. Try again.')
      }
      if (
        !quoteReview.stage(draftKey, {
          id: JSON.stringify([review.planId, review.payloadFingerprint]),
          terms: confidentialQuoteTerms(review),
          expiresAt: review.expiresAt
        })
      ) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        setPrepared(previous =>
          previous?.review.planId === current.review.planId ? null : previous
        )
        if (reviewRequestId.current === requestId) quoteReview.reset()
        return
      }
      cancelledPlanId.current = null
      setPrepared({ ...current, review })
    } catch (cause) {
      if (draftStillCurrent()) {
        if (cancelledPlanId.current === current.review.planId) {
          setPrepared(null)
          quoteReview.reset()
        }
        setError(shieldSwapQuoteErrorMessage(cause))
      }
    } finally {
      if (scopeStillCurrent() && reviewRequestId.current === requestId) {
        setBusy(false)
        setRefreshingReview(false)
      }
    }
  }
  const reviewId = prepared
    ? JSON.stringify([prepared.review.planId, prepared.review.payloadFingerprint])
    : null
  const reviewAccepted = quoteReview.isAccepted(draftKey, reviewId)
  const reviewDescription = quoteReview.describe(draftKey, reviewId)
  const reviewExpired = useQuoteReviewTimer({
    expiresAt: prepared?.review.expiresAt ?? null,
    active: active && Boolean(prepared),
    refresh:
      reviewAccepted && reviewMatchesDraft && !busy && !uncertain && !error
        ? () => void refreshReview()
        : undefined,
    autoRefreshMs: 60_000
  })
  const cancelReview = async () => {
    if (!prepared || busy || !scopeStillCurrent()) return
    setBusy(true)
    try {
      if (
        confirmationAttempt.current === prepared.review.planId &&
        (await inspectPlan(prepared.review.planId)) !== 'prepared'
      )
        return
      if (cancelledPlanId.current !== prepared.review.planId)
        await confidentialFundingClient.cancel(prepared.review.planId)
      if (!scopeStillCurrent()) return
      setPrepared(null)
      quoteReview.reset()
      setUncertain(false)
    } catch (cause) {
      if (scopeStillCurrent())
        setError(cause instanceof Error ? cause.message : 'Unable to cancel review')
    } finally {
      if (scopeStillCurrent()) setBusy(false)
    }
  }
  const confirm = async () => {
    if (!prepared || busy || !canManageNear || !scopeStillCurrent()) return
    if (!uncertain && prepared.review.expiresAt <= Date.now()) return
    if (
      !uncertain &&
      (!draftStillCurrent() ||
        !quoteReview.isAccepted(
          draftKey,
          JSON.stringify([prepared.review.planId, prepared.review.payloadFingerprint])
        ) ||
        !reviewMatchesDraft ||
        Boolean(error))
    )
      return
    setBusy(true)
    setError(null)
    try {
      if (uncertain) {
        const state = await inspectPlan(prepared.review.planId)
        if (!scopeStillCurrent()) return
        if (state === 'prepared') {
          setUncertain(false)
          setError('Swap was not started. Review and try again.')
        }
        return
      }
      confirmationAttempt.current = prepared.review.planId
      const plan = await confidentialFundingClient.confirm(
        prepared.review.planId,
        prepared.review.payloadFingerprint
      )
      if (canOpenShieldActivity(plan)) openActivity(plan.transactionId)
      else await inspectPlan(plan.planId)
    } catch (cause) {
      try {
        const state = await inspectPlan(prepared.review.planId)
        if (!scopeStillCurrent()) return
        if (state === 'prepared') {
          setUncertain(false)
          setError(cause instanceof Error ? cause.message : 'Swap could not start')
        } else if (state === 'pending') {
          setUncertain(true)
          setError('Swap status is pending. Check status before trying again.')
        }
      } catch {
        if (scopeStillCurrent()) {
          setUncertain(true)
          setError('Swap status unavailable. Check status before trying again.')
        }
      }
    } finally {
      if (scopeStillCurrent()) setBusy(false)
    }
  }
  const finishActivity = useCallback(() => {
    setActiveActivity(null)
  }, [])
  const viewActivity = useCallback(() => {
    const transactionId = activeActivity?.plan.transactionId
    setActiveActivity(null)
    if (transactionId)
      navigate(`/?domain=shield&tab=activity&transactionId=${encodeURIComponent(transactionId)}`)
  }, [activeActivity?.plan.transactionId, navigate])

  return {
    prepared,
    activeActivity,
    refreshingReview,
    showReviewMore,
    setShowReviewMore,
    uncertain,
    confirmationAttempt,
    reviewAccepted,
    reviewDescription,
    reviewExpired,
    reviewMatchesDraft,
    reviewId,
    acceptReview: () => quoteReview.accept(draftKey, reviewId),
    prepare,
    refreshReview,
    cancelReview,
    confirm,
    finishActivity,
    viewActivity,
    resetReview,
    pauseReview
  }
}
