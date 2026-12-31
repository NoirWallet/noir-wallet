import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { presentError } from '@/lib/errors'
import {
  getRheaSwapQuoteDeadline,
  isRheaSwapQuoteFresh
} from '@/core/transactions/rhea-swap-quote-validity'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { useQuoteReview, useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'
import { useTranslation } from '@/i18n'
import { quoteAcceptanceLabelFor } from '@/popup/components/swap/swap-copy'
import { useResumeRheaSwapReview } from '@/popup/hooks/useRheaSwapQuote'
import { rheaSwapClient, getRheaSwapQuoteFailure } from '@/services/swap/rhea/rhea-swap-client'
import { quoteDepositTransferClient } from '@/services/swap/quote-deposit-transfer-client'
import { prepareQuoteReview } from '@/services/swap/prepare-quote-review'
import { getNativeZecIntentsSwap } from '@/services/swap/intents/native-zec-intents-swap-client'
import { matchesNativeZecSwapReview } from '@/core/transactions/native-zec-intents-swap'
import { shieldSwapPreviewTerms } from '@/services/workflows/shield-swap'
import { acceptConfidentialFundingReview } from '@/services/workflows/confidential-funding-review'
import { nativeZecQuoteTerms, rheaQuoteTerms } from '@/services/swap/quote-review'
import {
  applyConfidentialFundingFeeSelection,
  confidentialFundingClient
} from '@/services/shield/funding/client'
import { canOpenShieldActivity, isUnsignedShieldTerminal } from '@/services/shield/transfer'
import { buildShieldSwapRequest, matchesShieldSwapReview } from '@/services/shield/swap-form'
import { useSwapAccount, useSwapWorkflowState, useSwapStore } from '@/popup/pages/swap/swap-state'
import type { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import type { usePrivateSwap } from '@/popup/pages/swap/hooks/use-private-swap'
import type { FinalizedOmniTrade } from '@/popup/hooks/useOmniTrade'

type PublicSwap = ReturnType<typeof usePublicIncognitoSwap>
type PrivateSwap = ReturnType<typeof usePrivateSwap>

export function useSwapQuoteReview(publicSwap: PublicSwap | null, privateSwap: PrivateSwap | null) {
  const { t } = useTranslation()
  const { currentNetwork, walletId, accountId, portfolio, walletSourcesScope } = useSwapAccount()
  const { getState } = useSwapStore()
  const patch = useSwapWorkflowState(state => state.patch)
  const viewStep = useSwapWorkflowState(state => state.viewStep)
  const quote = useSwapWorkflowState(state => state.quote)
  const quoteKey = useSwapWorkflowState(state => state.quoteKey)
  const reviewState = useSwapWorkflowState(state => state.review)
  const nativeReview = useSwapWorkflowState(state => state.nativeReview)
  const exchangeReview = useSwapWorkflowState(state =>
    state.signingReview?.kind === 'exchange' ? state.signingReview.review : null
  )
  const confidentialReview = useSwapWorkflowState(state => state.confidentialReview)
  const quoting = useSwapWorkflowState(state => state.quoting)
  const sending = useSwapWorkflowState(state => state.sending)
  const quoteReview = useQuoteReview()
  const preparing = useRef(false)
  const uncertainPlan = useRef<string | null>(null)
  const currentScope = useRef<string | null>(null)
  const currentRequestKey = useRef<string | undefined>(undefined)
  const requestKey = publicSwap?.liveQuoteRequest?.key
  useLayoutEffect(() => {
    currentRequestKey.current = requestKey
    if (publicSwap) publicSwap.prepareRequoteKey.current = null
    return () => {
      currentRequestKey.current = undefined
    }
  }, [requestKey])
  useLayoutEffect(() => {
    currentScope.current = walletSourcesScope
    uncertainPlan.current = null
    return () => {
      currentScope.current = null
    }
  }, [walletSourcesScope])
  const reviewPublic = useCallback(
    async (
      finalized?: FinalizedOmniTrade,
      recovery?: { requestKey: string; reuseApprovedQuote: boolean },
      feeEdit?: Parameters<typeof prepareQuoteReview>[0]['feeEdit']
    ) => {
      if (!publicSwap || preparing.current) return
      const state = getState()
      if (
        feeEdit &&
        (state.viewStep !== 'review' ||
          state.sending ||
          state.quoting ||
          state.preparing ||
          state.recoveringApproval ||
          state.preparedTransfer?.family !== 'evm' ||
          Boolean(state.pendingApproval) !== feeEdit.approval ||
          !state.quote ||
          state.quoteKey !== currentRequestKey.current ||
          state.review?.quoteHandle !== state.quote?.quoteHandle)
      )
        return
      if (recovery) {
        if (!state.recoveringApproval || state.approvalRecoveryKey !== recovery.requestKey) return
        if (
          currentRequestKey.current !== recovery.requestKey ||
          publicSwap.liveQuoteRequest?.key !== recovery.requestKey ||
          !publicSwap.swap.tokenIn ||
          !publicSwap.swap.tokenOut ||
          state.insufficient
        ) {
          patch({ preparing: false, approvalError: t('swap.inputsChanged') })
          return
        }
      }
      if (state.insufficient) return
      if (
        !recovery &&
        publicSwap.nearDirectExchange &&
        publicSwap.swap.tokenIn &&
        publicSwap.swap.tokenOut
      ) {
        if (!publicSwap.refundAddress || publicSwap.walletOwnedSource?.family !== 'near') {
          patch({ quoteError: t('swap.unsupportedSource') })
          return
        }
        preparing.current = true
        patch({ preparing: true, preparationError: null })
        const sequence = ++publicSwap.sequence.current
        try {
          if (state.signingReview?.kind === 'exchange') {
            patch({ signingReview: null })
            await rheaSwapClient
              .cancelExecution(state.signingReview.review.quoteHandle)
              .catch(() => {})
          }
          if (state.preparedTransfer) {
            await quoteDepositTransferClient.reject(state.preparedTransfer).catch(() => {})
          }
          if (sequence !== publicSwap.sequence.current) return
          const amountYocto = parseDisplayUnitAmount(
            publicSwap.swap.amountIn,
            publicSwap.swap.tokenIn.decimals
          )
          const signing = await rheaSwapClient.prepareExecution({
            sender: publicSwap.refundAddress,
            kind: publicSwap.swap.tokenIn.isNative ? 'direct-wrap' : 'direct-unwrap',
            amountYocto
          })
          if (sequence !== publicSwap.sequence.current) {
            await rheaSwapClient.cancelExecution(signing.review.quoteHandle).catch(() => {})
            return
          }
          patch({
            preparedTransfer: null,
            pendingApproval: null,
            quote: null,
            quoteKey: null,
            review: null,
            signingReview: signing,
            amountOut: publicSwap.swap.amountIn,
            viewStep: 'review'
          })
        } catch (error) {
          if (sequence !== publicSwap.sequence.current) return
          const failure = getRheaSwapQuoteFailure(error, undefined, t)
          patch({
            quoteError: failure.message,
            quoteReason: failure.reason,
            quoteRetryable: failure.retryable,
            viewStep: 'input'
          })
        } finally {
          if (sequence === publicSwap.sequence.current) {
            preparing.current = false
            patch({ preparing: false })
          }
        }
        return
      }

      const liveQuoteRequest = publicSwap.liveQuoteRequest
      let resultToReview = finalized?.quote ?? state.quote
      let failedStage = ''
      if (!liveQuoteRequest || !publicSwap.swap.tokenIn || !publicSwap.swap.tokenOut) return
      preparing.current = true
      patch({ preparing: true, preparationError: null, ...(recovery && { approvalError: null }) })
      const sequence = ++publicSwap.sequence.current
      const isCurrent = () => {
        if (sequence !== publicSwap.sequence.current) return false
        if (feeEdit) {
          const current = getState()
          return (
            current.scopeKey === state.scopeKey &&
            current.viewStep === 'review' &&
            currentRequestKey.current === liveQuoteRequest.key &&
            current.quote?.quoteHandle === state.quote?.quoteHandle
          )
        }
        if (!recovery) return true
        const current = getState()
        return (
          current.scopeKey === state.scopeKey &&
          current.approvalRecoveryKey === recovery.requestKey &&
          currentRequestKey.current === recovery.requestKey
        )
      }
      try {
        const ready = await prepareQuoteReview({
          previous: state,
          live: liveQuoteRequest,
          policy: {
            kind: 'swap',
            t,
            finalized,
            formFee: publicSwap.formFee,
            selectedProvider: () => publicSwap.selectedProvider.current,
            onStageFailure: stage => {
              failedStage = stage
            },
            recovery: recovery && {
              reuseApprovedQuote: recovery.reuseApprovedQuote,
              onRefresh: () => {
                resultToReview = null
                patch({ quote: null, quoteKey: null, review: null })
              }
            },
            onQuote: quote => {
              resultToReview = quote
            }
          },
          portfolio,
          purpose: publicSwap.purpose,
          tokenIn: publicSwap.swap.tokenIn,
          tokenOut: publicSwap.swap.tokenOut,
          source: publicSwap.walletOwnedSource,
          isZecSource: publicSwap.swap.isZecSource,
          fundingSource: publicSwap.fundingSource,
          executionMode: publicSwap.sourceMode,
          capabilities: publicSwap.sourceCapabilities,
          allowCombinedApproval: true,
          feeTier: state.networkFeeTier,
          feeEdit,
          gas: () => ({ stationPaysGas: false, customFee: state.gasCustomFee }),
          debugRequestId: `swap-prepare-${sequence}`,
          isCurrent,
          onReleased: released => patch({ ...released, stationEvmEstimate: null }),
          onReady: (prepared, expiresAt, stationEvmEstimate) => {
            publicSwap.prepareRequoteKey.current = null
            const { review, quoteKey, amountOut } = prepared
            const terms = { ...rheaQuoteTerms(review), sourceAmount: review.amountIn }
            quoteReview.begin(quoteKey, terms, review.quoteHandle)
            quoteReview.stage(quoteKey, {
              id: JSON.stringify([review.quoteHandle, review.executionId]),
              quoteHandle: review.quoteHandle,
              terms,
              expiresAt
            })
            publicSwap.swap.setAmountOut(amountOut)
            const approval = Boolean(prepared.pendingApproval)
            const applied = feeEdit?.approval === approval ? feeEdit : state.gasCustomFee
            const selection =
              applied?.approval === approval
                ? applied.selection
                : { kind: 'tier' as const, tier: state.networkFeeTier }
            patch({
              ...prepared,
              stationEvmEstimate,
              ...(prepared.preparedTransfer?.family === 'evm' && {
                gasFeeSelection: selection,
                gasCustomFee: selection.kind === 'tier' ? null : applied,
                networkFeeTier: selection.kind === 'tier' ? selection.tier : state.networkFeeTier,
                swapFeeError: null
              }),
              ...(recovery && {
                recoveringApproval: false,
                approvalRecoveryKey: null,
                submittedApproval: null,
                combinedProgress: null
              }),
              viewStep: 'review'
            })
          }
        })
        if (!ready && recovery && isCurrent()) patch({ approvalError: t('swap.checkDetails') })
      } catch (error) {
        if (!isCurrent()) return
        if (recovery) {
          const failure = getRheaSwapQuoteFailure(error, undefined, t)
          if (resultToReview && resultToReview === state.quote)
            void rheaSwapClient.discard(resultToReview.quoteHandle).catch(() => {})
          patch({ approvalError: failure.message, quote: null, quoteKey: null, review: null })
          return
        }
        const newlyQuoted = resultToReview !== state.quote
        const failure = getRheaSwapQuoteFailure(
          error,
          {
            stage: failedStage,
            ordinarySwap: true,
            quote: resultToReview,
            quoteKey: newlyQuoted ? liveQuoteRequest.key : state.quoteKey,
            requestKey: liveQuoteRequest.key
          },
          t
        )
        if (failure.requote && !publicSwap.omniSelected && !finalized) {
          const retry = publicSwap.prepareRequoteKey.current !== liveQuoteRequest.key
          publicSwap.prepareRequoteKey.current = liveQuoteRequest.key
          publicSwap.reviewRefreshTarget.current = null
          publicSwap.swap.setDepositAddress('')
          patch({ quoteKey: null, depositAddress: '' })
          if (state.viewStep !== 'review') {
            publicSwap.swap.setAmountOut('')
            patch({ quote: null, review: null, amountOut: '' })
          }
          if (retry) {
            publicSwap.refreshQuote()
            return
          }
        }
        if (
          failure.feeShortfall &&
          publicSwap.sourceMode === 'main' &&
          state.viewStep === 'input' &&
          !newlyQuoted &&
          resultToReview
        ) {
          patch({
            swapFeeError: { quoteHandle: resultToReview.quoteHandle, message: failure.message }
          })
          return
        }
        if (state.viewStep === 'review') {
          patch({
            preparationError: failure.message,
            reviewReason: failure.reason === 'near-shortage' ? 'near-shortage' : undefined
          })
        } else {
          publicSwap.swap.setQuoteError(failure.message, failure.reason)
          publicSwap.swap.setAmountOut('')
          patch({
            quote: null,
            quoteKey: null,
            amountOut: '',
            quoteError: failure.message,
            quoteReason: failure.reason,
            quoteRetryable: failure.retryable,
            viewStep: 'input'
          })
        }
      } finally {
        if (sequence === publicSwap.sequence.current) {
          preparing.current = false
          const current = getState()
          if (current.scopeKey === state.scopeKey) {
            patch({
              preparing: false,
              ...(recovery &&
                current.recoveringApproval &&
                !isCurrent() && { approvalError: t('swap.inputsChanged') })
            })
          }
        }
      }
    },
    [getState, patch, publicSwap, quoteReview, portfolio, t]
  )

  const reviewNativeZec = useCallback(async () => {
    if (!privateSwap?.nativeQuote || !privateSwap.nativeRequest || preparing.current) return
    preparing.current = true
    patch({ preparing: true, preparationError: null })
    const sequence = ++privateSwap.sequence.current
    try {
      const review = privateSwap.nativeQuote.review
      const current = await getNativeZecIntentsSwap(review.quoteId)
      if (sequence !== privateSwap.sequence.current) return
      if (
        !walletId ||
        !accountId ||
        current.expiresAt <= Date.now() + 5_000 ||
        !matchesNativeZecSwapReview(current, review, {
          network: currentNetwork,
          walletId,
          accountId
        })
      ) {
        throw new Error('Intents Swap quote changed. Review again.')
      }
      quoteReview.begin(privateSwap.nativeRequest.scope, nativeZecQuoteTerms(current))
      quoteReview.stage(privateSwap.nativeRequest.scope, {
        id: current.quoteId,
        terms: nativeZecQuoteTerms(current),
        expiresAt: current.expiresAt
      })
      patch({ nativeReview: current, viewStep: 'review' })
    } catch (error) {
      if (sequence !== privateSwap.sequence.current) return
      const failure = getRheaSwapQuoteFailure(error, undefined, t)
      patch({
        quoteError: failure.message,
        quoteReason: failure.reason,
        quoteRetryable: failure.retryable,
        viewStep: 'input'
      })
    } finally {
      if (sequence === privateSwap.sequence.current) {
        preparing.current = false
        patch({ preparing: false })
      }
    }
  }, [patch, privateSwap, quoteReview, accountId, currentNetwork, walletId])

  const inspectConfidential = useCallback(
    async (planId: string, failure?: { cause: unknown }) => {
      const isCurrent = () =>
        walletSourcesScope !== null &&
        currentScope.current === walletSourcesScope &&
        getState().scopeKey === walletSourcesScope &&
        getState().confidentialReview?.planId === planId
      if (!isCurrent()) return
      uncertainPlan.current = planId
      try {
        const plan = await confidentialFundingClient.get(planId)
        if (!isCurrent()) return
        if (
          plan.planId !== planId ||
          plan.network !== currentNetwork ||
          plan.keyDomainId !== walletId ||
          plan.accountId !== accountId
        ) {
          throw new Error('Swap plan scope changed')
        }
        if (canOpenShieldActivity(plan)) {
          uncertainPlan.current = null
          patch({ confidentialActivityId: plan.transactionId, viewStep: 'progress' })
        } else if (isUnsignedShieldTerminal(plan)) {
          uncertainPlan.current = null
          quoteReview.reset()
          patch({
            confidentialReview: null,
            viewStep: 'input',
            preparationError: null,
            quoteError: t('swap.notStarted')
          })
        } else if (plan.phase === 'prepared') {
          uncertainPlan.current = null
          patch({
            reviewReason: failure ? undefined : 'reviewAndRetry',
            preparationError: failure ? presentError(failure.cause, t) : t('swap.reviewAndRetry')
          })
        } else {
          patch({ preparationError: t('swap.statusPending'), reviewReason: 'statusPending' })
        }
      } catch {
        if (isCurrent())
          patch({
            preparationError: t('swap.statusUnavailable'),
            reviewReason: 'statusUnavailable'
          })
      }
    },
    [accountId, currentNetwork, getState, patch, quoteReview, t, walletId, walletSourcesScope]
  )

  const reviewConfidential = useCallback(async () => {
    if (!privateSwap?.confidential || preparing.current) return
    const state = getState()
    if (
      state.sending ||
      (uncertainPlan.current && uncertainPlan.current === state.confidentialReview?.planId)
    )
      return
    const confidential = privateSwap.confidential
    if (
      !state.scopeKey ||
      state.scopeKey !== currentScope.current ||
      !walletId ||
      !accountId ||
      !confidential.from ||
      !confidential.to ||
      !confidential.trustedBalances ||
      !confidential.preview ||
      !confidential.previewRequest
    )
      return
    preparing.current = true
    patch({ preparing: true, preparationError: null, quoteError: null })
    const sequence = ++privateSwap.sequence.current
    const isCurrent = () =>
      sequence === privateSwap.sequence.current &&
      state.scopeKey === currentScope.current &&
      state.scopeKey === getState().scopeKey
    try {
      const built = buildShieldSwapRequest({
        network: currentNetwork,
        keyDomainId: walletId,
        accountId: accountId,
        from: confidential.from,
        to: confidential.to,
        amount: confidential.amount,
        balances: confidential.trustedBalances,
        nativeZecRecipient: confidential.nativeZecRecipient,
        nativeZecFundingSource: confidential.nativeZecDestination ?? undefined,
        slippageBps: confidential.slippageBps
      })
      const current = getState()
      const request = current.gasFeeSelection
        ? applyConfidentialFundingFeeSelection(built, current.gasFeeSelection)
        : built
      quoteReview.begin(
        confidential.draftKey,
        shieldSwapPreviewTerms(confidential.preview, request.operation)
      )
      const review = acceptConfidentialFundingReview(
        await confidentialFundingClient.prepare(request),
        isCurrent(),
        review =>
          matchesShieldSwapReview(review, request) ? undefined : 'Swap review changed. Try again.',
        candidate => quoteReview.stage(confidential.draftKey, candidate)
      )
      if (!review) return
      if (review.phase !== 'prepared') {
        if (!matchesShieldSwapReview(review, request)) throw new Error(t('swap.detailsChanged'))
        patch({ confidentialActivityId: review.transactionId, viewStep: 'progress' })
        return
      }
      patch({
        confidentialReview: review,
        confidentialRequest: request,
        viewStep: 'review'
      })
    } catch (error) {
      if (!isCurrent()) return
      patch({
        quoteError: presentError(error, t, t('swap.prepareReviewFailed')),
        quoteReason: 'other',
        viewStep: 'input'
      })
    } finally {
      if (sequence === privateSwap.sequence.current) {
        preparing.current = false
        patch({ preparing: false })
      }
    }
  }, [getState, patch, privateSwap, quoteReview, accountId, currentNetwork, walletId, t])

  const cancelReview = useCallback(() => {
    const state = getState()
    if (publicSwap) {
      publicSwap.sequence.current += 1
      publicSwap.prepareRequoteKey.current = null
      publicSwap.reviewRefreshTarget.current = null
    }
    if (privateSwap) privateSwap.sequence.current += 1
    quoteReview.reset()
    preparing.current = false
    const signingHandle = state.signingReview?.review.quoteHandle
    if (signingHandle) {
      void rheaSwapClient.cancelExecution(signingHandle).catch(() => {})
    }
    const discarded = new Set<string>()
    for (const handle of [signingHandle, state.review?.quoteHandle, state.quote?.quoteHandle]) {
      if (!handle || discarded.has(handle)) continue
      discarded.add(handle)
      void rheaSwapClient.discard(handle).catch(() => {})
    }
    if (state.preparedTransfer) {
      void quoteDepositTransferClient.reject(state.preparedTransfer).catch(() => {})
    }
    if (state.confidentialReview && uncertainPlan.current !== state.confidentialReview.planId) {
      void confidentialFundingClient.cancel(state.confidentialReview.planId).catch(() => {})
    }
    patch({
      viewStep: 'input',
      preparing: false,
      ...(state.viewStep === 'approval-pending' && {
        submittedApproval: null,
        combinedProgress: null,
        approvalFailed: false,
        recoveringApproval: false,
        approvalRecoveryKey: null,
        approvalError: null
      }),
      quote: null,
      quoteKey: null,
      depositAddress: '',
      quoteError: null,
      review: null,
      nativeReview: null,
      confidentialReview: null,
      signingReview: null,
      preparedTransfer: null,
      pendingApproval: null,
      preparationError: null,
      quoteExpired: false,
      stationEvmEstimate: null,
      confidentialRequest: null,
      swapFeeError: null
    })
    if (publicSwap && !publicSwap.nearDirectExchange) publicSwap.refreshQuote()
  }, [getState, patch, privateSwap, publicSwap, quoteReview])

  const getQuote = useCallback(() => {
    const state = getState()
    if (state.domain === 'shield') {
      if (state.privatePath === 'native-zec') void reviewNativeZec()
      else void reviewConfidential()
      return
    }
    if (publicSwap?.omniSelected && state.quote) {
      publicSwap.omni.start(state.quote.quoteHandle)
      return
    }
    void reviewPublic()
  }, [getState, publicSwap, reviewConfidential, reviewNativeZec, reviewPublic])

  useResumeRheaSwapReview({
    target: publicSwap?.reviewRefreshTarget ?? { current: null },
    request: publicSwap?.liveQuoteRequest ?? null,
    quoteKey: publicSwap ? quoteKey : null,
    quote: publicSwap ? quote : null,
    isQuoting: publicSwap?.swap.isQuoting ?? false,
    onReview: () => reviewPublic()
  })

  const reviewScope =
    confidentialReview && privateSwap?.confidential
      ? privateSwap.confidential.draftKey
      : nativeReview && privateSwap?.nativeRequest
        ? privateSwap.nativeRequest.scope
        : quoteKey
  const reviewId = confidentialReview
    ? JSON.stringify([confidentialReview.planId, confidentialReview.payloadFingerprint])
    : nativeReview
      ? nativeReview.quoteId
      : reviewState
        ? JSON.stringify([reviewState.quoteHandle, reviewState.executionId])
        : null
  const expiresAt =
    confidentialReview?.expiresAt ??
    nativeReview?.expiresAt ??
    exchangeReview?.expiresAt ??
    (quote ? (isRheaSwapQuoteFresh(quote) ? getRheaSwapQuoteDeadline(quote) : 0) : null)
  const quoteExpired = useQuoteReviewTimer({
    expiresAt,
    active:
      viewStep === 'review' &&
      !preparing.current &&
      !sending &&
      !(uncertainPlan.current && uncertainPlan.current === confidentialReview?.planId),
    refresh: () => {
      if (confidentialReview) void reviewConfidential()
      else if (nativeReview) privateSwap?.refreshQuote()
      else if (exchangeReview) void reviewPublic()
      else publicSwap?.refreshQuote()
    },
    autoRefreshMs:
      nativeReview || confidentialReview || exchangeReview ? Number.POSITIVE_INFINITY : 60_000
  })
  const reviewStatus = quoteReview.describe(reviewScope, reviewId)
  const quoteAcceptanceLabel = quoteAcceptanceLabelFor(t, reviewStatus)

  useEffect(() => {
    patch({
      quoteExpired: viewStep === 'review' && (quoteExpired || (expiresAt === null && !quoting)),
      quoteAcceptanceLabel,
      quoteChanges: reviewStatus.changes
    })
  }, [
    expiresAt,
    patch,
    quoteAcceptanceLabel,
    quoteExpired,
    quoting,
    reviewStatus.changes,
    viewStep
  ])

  return {
    quoteReview,
    getQuote,
    cancelReview,
    reviewPublic,
    inspectConfidential,
    uncertainPlan,
    currentScope,
    reviewScope,
    reviewId
  }
}
