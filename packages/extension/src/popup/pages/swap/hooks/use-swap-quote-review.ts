import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { classifyError } from '@/lib/errors'
import {
  getRheaSwapQuoteDeadline,
  isRheaSwapQuoteFresh
} from '@/core/transactions/rhea-swap-quote-validity'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import { useQuoteReview, useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'
import { useTranslation } from '@/i18n'
import { quoteAcceptanceLabelFor } from '@/popup/components/swap/swap-copy'
import { useResumeRheaSwapReview } from '@/popup/hooks/useRheaSwapQuote'
import {
  rheaSwapClient,
  getRheaSwapQuoteFailure,
  resolveSwapProviderQuote,
  retrySwapRead
} from '@/services/swap/rhea/rhea-swap-client'
import { assertSwapReviewMatchesRequest } from '@/services/swap/swap-network-fee'
import { SWAP_PROVIDER_UNAVAILABLE } from '@/services/swap/swap-quote-error-message'
import {
  createRheaSwapBinding,
  quoteDepositTransferClient
} from '@/services/swap/quote-deposit-transfer-client'
import { estimateRheaEvmReview, prepareWalletReview } from '@/services/swap/rhea/rhea-review'
import { EvmWalletClientError } from '@/core/chains/evm/runtime-response'
import { getNativeZecIntentsSwap } from '@/services/swap/intents/native-zec-intents-swap-client'
import { matchesNativeZecSwapReview } from '@/core/transactions/native-zec-intents-swap'
import { shieldSwapPreviewTerms } from '@/services/workflows/shield-swap'
import { acceptConfidentialFundingReview } from '@/services/workflows/confidential-funding-review'
import {
  isCurrentRheaSwapQuote,
  nativeZecQuoteTerms,
  rheaQuoteTerms
} from '@/services/swap/quote-review'
import { confidentialFundingClient } from '@/services/shield/funding/client'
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
  const feeTier = useSwapWorkflowState(state => state.networkFeeTier)

  const reviewPublic = useCallback(
    async (
      finalized?: FinalizedOmniTrade,
      recovery?: { requestKey: string; reuseApprovedQuote: boolean }
    ) => {
      if (!publicSwap || preparing.current) return
      const state = getState()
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
          patch({ quoteError: 'The source wallet does not support this swap route.' })
          return
        }
        preparing.current = true
        patch({ preparing: true, preparationError: null })
        const sequence = ++publicSwap.sequence.current
        try {
          if (state.preparedTransfer) {
            await quoteDepositTransferClient.reject(state.preparedTransfer).catch(() => {})
          }
          const amountYocto = parseDisplayUnitAmount(
            publicSwap.swap.amountIn,
            publicSwap.swap.tokenIn.decimals
          )
          const signing = await rheaSwapClient.prepareExecution({
            sender: publicSwap.refundAddress,
            kind: publicSwap.nearDirectExchange
              ? publicSwap.swap.tokenIn.isNative
                ? 'direct-wrap'
                : 'direct-unwrap'
              : 'direct-wrap',
            amountYocto
          })
          if (sequence !== publicSwap.sequence.current) {
            await rheaSwapClient.cancelExecution(signing.review.quoteHandle).catch(() => {})
            void rheaSwapClient.discard(signing.review.quoteHandle).catch(() => {})
            return
          }
          patch({
            signingReview: signing,
            amountOut: publicSwap.swap.amountIn,
            viewStep: 'review'
          })
        } catch (error) {
          if (sequence !== publicSwap.sequence.current) return
          const failure = getRheaSwapQuoteFailure(error)
          patch({
            quoteError: failure.message,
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
      if (!liveQuoteRequest || !publicSwap.swap.tokenIn || !publicSwap.swap.tokenOut) return
      preparing.current = true
      patch({ preparing: true, preparationError: null, ...(recovery && { approvalError: null }) })
      const sequence = ++publicSwap.sequence.current
      const isCurrent = () => {
        if (sequence !== publicSwap.sequence.current) return false
        if (!recovery) return true
        const current = getState()
        return (
          current.scopeKey === state.scopeKey &&
          current.approvalRecoveryKey === recovery.requestKey &&
          currentRequestKey.current === recovery.requestKey
        )
      }
      try {
        if (state.preparedTransfer) {
          await quoteDepositTransferClient.reject(state.preparedTransfer).catch(() => {})
          if (!isCurrent()) return
          patch({ preparedTransfer: null, pendingApproval: null })
        }
        if (
          !finalized &&
          (recovery
            ? !recovery.reuseApprovedQuote ||
              !isCurrentRheaSwapQuote(resultToReview, state.quoteKey, liveQuoteRequest.key)
            : !resultToReview || !isRheaSwapQuoteFresh(resultToReview))
        ) {
          if (recovery) {
            resultToReview = null
            patch({ quote: null, quoteKey: null, review: null })
          }
          resultToReview = await retrySwapRead(
            () =>
              rheaSwapClient.quote(
                liveQuoteRequest.request,
                publicSwap.purpose,
                publicSwap.swap.isZecSource ? publicSwap.fundingSource : undefined
              ),
            isCurrent
          )
          const provider = !recovery && publicSwap.selectedProvider.current
          if (provider && isCurrent()) {
            resultToReview = await resolveSwapProviderQuote(resultToReview, provider)
            if (!resultToReview) throw new Error(SWAP_PROVIDER_UNAVAILABLE)
          }
        }
        if (!isCurrent()) {
          if (resultToReview)
            void rheaSwapClient.discard(resultToReview.quoteHandle).catch(() => {})
          return
        }
        if (!resultToReview) {
          if (recovery) patch({ approvalError: t('swap.checkDetails') })
          return
        }
        const review =
          finalized?.review ??
          (!recovery && publicSwap.formFee.review?.quoteHandle === resultToReview.quoteHandle
            ? publicSwap.formFee.review
            : await rheaSwapClient.prepare(resultToReview.quoteHandle))
        if (!isCurrent()) {
          void rheaSwapClient.discard(review.quoteHandle).catch(() => {})
          return
        }
        assertSwapReviewMatchesRequest(review, {
          quote: resultToReview,
          swapType: liveQuoteRequest.request.swapType ?? 'EXACT_INPUT',
          requestedAmount: liveQuoteRequest.amount
        })
        if (!publicSwap.swap.isZecSource) {
          if (!publicSwap.walletOwnedSource) {
            throw new Error('The selected source asset is unavailable')
          }
          const binding = createRheaSwapBinding({
            source: publicSwap.walletOwnedSource,
            portfolio,
            purpose: publicSwap.purpose,
            tokenIn: publicSwap.swap.tokenIn,
            tokenOut: publicSwap.swap.tokenOut,
            quote: resultToReview,
            review,
            confidentiality: liveQuoteRequest.request.confidentiality
          })
          const current = getState()
          const stationPaysGas = current.gasStationSupported && current.gasPayer === 'station'
          const feePreview =
            publicSwap.formFee.review?.quoteHandle === review.quoteHandle
              ? publicSwap.formFee.evm
              : null
          const reviewInput = {
            source: publicSwap.walletOwnedSource,
            review,
            binding,
            executionMode: publicSwap.sourceMode,
            capabilities: publicSwap.sourceCapabilities,
            allowCombinedApproval: true,
            feeTier,
            feeEdit: undefined,
            customFee: current.gasCustomFee,
            debugRequestId: `swap-prepare-${sequence}`,
            isCurrent,
            measure: async <Result>(_stage: string, operation: () => Promise<Result>) =>
              operation(),
            measureRead: async <Result>(_stage: string, operation: () => Promise<Result>) =>
              operation()
          }
          const action =
            publicSwap.walletOwnedSource.family === 'evm' &&
            review.execution.kind === 'evm-transaction' &&
            stationPaysGas
              ? feePreview && !recovery
                ? {
                    kind: 'estimated' as const,
                    estimate: {
                      maximumNetworkFee: feePreview.amountRaw,
                      feeEstimate: feePreview.feeEstimate,
                      feeSelection: feePreview.feeSelection,
                      afterApproval: feePreview.afterApproval
                    }
                  }
                : await estimateRheaEvmReview({
                    ...reviewInput,
                    source: publicSwap.walletOwnedSource,
                    execution: review.execution.kind,
                    stationPaysGas: true
                  })
              : await prepareWalletReview({
                  ...reviewInput,
                  ...(publicSwap.walletOwnedSource.family === 'near' &&
                  review.execution.kind === 'near-transaction-batch' &&
                  stationPaysGas
                    ? { stationPaysGas: true }
                    : {})
                })
          if (!isCurrent() || action.kind === 'cancelled') {
            if (action.kind === 'prepared') {
              void quoteDepositTransferClient.reject(action.transfer).catch(() => {})
            } else if (action.kind === 'signing') {
              void rheaSwapClient.cancelExecution(action.signing.review.quoteHandle).catch(() => {})
            }
            if (recovery && isCurrent()) patch({ approvalError: t('swap.checkDetails') })
            return
          }
          if (action.kind === 'signature-required') {
            throw new Error('The source wallet does not support this swap route.')
          }
          if (action.kind === 'blocked') {
            if (recovery) throw new Error(action.notice)
            patch({ preparationError: action.notice, stationEvmEstimate: null })
          } else if (action.kind === 'signing') {
            patch({ signingReview: action.signing, stationEvmEstimate: null })
          } else if (action.kind === 'estimated') {
            patch({
              stationEvmEstimate: action.estimate,
              preparedTransfer: null,
              pendingApproval: action.estimate.afterApproval
            })
          } else if (action.kind === 'prepared') {
            patch({
              preparedTransfer: action.transfer,
              pendingApproval: action.afterApproval,
              stationEvmEstimate: null
            })
          }
        }
        quoteReview.begin(
          liveQuoteRequest.key,
          { ...rheaQuoteTerms(review), sourceAmount: review.amountIn },
          resultToReview.quoteHandle
        )
        quoteReview.stage(liveQuoteRequest.key, {
          id: JSON.stringify([review.quoteHandle, review.executionId]),
          quoteHandle: review.quoteHandle,
          terms: { ...rheaQuoteTerms(review), sourceAmount: review.amountIn },
          expiresAt: getRheaSwapQuoteDeadline(resultToReview)
        })
        publicSwap.swap.setAmountOut(
          formatBaseUnitDecimalAmount(review.estimatedOut, publicSwap.swap.tokenOut.decimals)
        )
        patch({
          quote: resultToReview,
          quoteKey: liveQuoteRequest.key,
          review,
          ...(recovery && {
            recoveringApproval: false,
            approvalRecoveryKey: null,
            submittedApproval: null,
            combinedProgress: null
          }),
          amountOut: formatBaseUnitDecimalAmount(
            review.estimatedOut,
            publicSwap.swap.tokenOut.decimals
          ),
          depositAddress:
            review.execution.kind === 'zcash-transfer' ||
            review.execution.kind === 'bitcoin-transfer' ||
            review.execution.kind === 'evm-transaction'
              ? (review.execution.target ?? '')
              : '',
          viewStep: 'review'
        })
      } catch (error) {
        if (!isCurrent()) return
        const failure = getRheaSwapQuoteFailure(error)
        if (recovery) {
          if (resultToReview)
            void rheaSwapClient.discard(resultToReview.quoteHandle).catch(() => {})
          patch({ approvalError: failure.message, quote: null, quoteKey: null, review: null })
          return
        }
        if (
          state.viewStep === 'input' &&
          error instanceof EvmWalletClientError &&
          error.code === 'insufficient-funds' &&
          error.shortfallRaw &&
          resultToReview
        ) {
          patch({
            swapFeeError: { quoteHandle: resultToReview.quoteHandle, message: failure.message }
          })
          return
        }
        patch({
          quoteError: failure.message,
          quoteRetryable: failure.retryable,
          preparationError: failure.message,
          viewStep: state.viewStep === 'review' ? 'review' : 'input'
        })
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
    [feeTier, getState, patch, publicSwap, quoteReview, portfolio, t]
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
      const failure = getRheaSwapQuoteFailure(error)
      patch({ quoteError: failure.message, quoteRetryable: failure.retryable, viewStep: 'input' })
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
            preparationError: failure
              ? classifyError(failure.cause).userMessage
              : t('swap.reviewAndRetry')
          })
        } else {
          patch({ preparationError: t('swap.statusPending') })
        }
      } catch {
        if (isCurrent()) patch({ preparationError: t('swap.statusUnavailable') })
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
      const request =
        current.gasStationSupported && current.gasFeeSelection
          ? {
              ...built,
              feeSelection: current.gasFeeSelection,
              ...(current.gasPayer === 'station' ? { stationPaysGas: true } : {})
            }
          : built
      quoteReview.begin(
        confidential.draftKey,
        shieldSwapPreviewTerms(confidential.preview, request.operation)
      )
      if (current.gasStationSupported && current.gasPayer === 'station') {
        const fee = await confidentialFundingClient.previewSourceNetworkFee(request)
        if (sequence !== privateSwap.sequence.current) return
        if (fee && confidential.stationPayment) {
          patch({
            confidentialStationPayment: {
              ...confidential.stationPayment,
              request,
              feeRaw: fee.raw,
              storageReserveRaw: fee.storageReserveRaw ?? '0',
              attachedDepositsRaw: fee.attachedDepositsRaw ?? '0',
              l1FeeWei: fee.l1FeeWei ?? null,
              expiresAt: confidential.preview.expiresAt
            },
            confidentialReview: null,
            viewStep: 'review',
            sourceNetworkFee: {
              amount: formatBaseUnitDecimalAmount(fee.raw, fee.decimals),
              symbol: fee.symbol
            }
          })
          return
        }
      }
      const review = acceptConfidentialFundingReview(
        await confidentialFundingClient.prepare(request),
        sequence === privateSwap.sequence.current,
        review =>
          matchesShieldSwapReview(review, request) ? undefined : 'Swap review changed. Try again.',
        candidate => quoteReview.stage(confidential.draftKey, candidate)
      )
      if (!review) return
      if (review.phase !== 'prepared') {
        patch({ confidentialActivityId: review.transactionId, viewStep: 'progress' })
        return
      }
      patch({
        confidentialReview: review,
        confidentialStationPayment: null,
        viewStep: 'review'
      })
    } catch (error) {
      if (sequence !== privateSwap.sequence.current) return
      patch({
        quoteError: error instanceof Error ? error.message : 'Swap review failed',
        viewStep: 'input'
      })
    } finally {
      if (sequence === privateSwap.sequence.current) {
        preparing.current = false
        patch({ preparing: false })
      }
    }
  }, [getState, patch, privateSwap, quoteReview, accountId, currentNetwork, walletId])

  const cancelReview = useCallback(() => {
    const state = getState()
    if (publicSwap) {
      publicSwap.sequence.current += 1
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
        approvalError: null,
        quote: null,
        quoteKey: null
      }),
      review: null,
      nativeReview: null,
      confidentialReview: null,
      signingReview: null,
      preparedTransfer: null,
      pendingApproval: null,
      preparationError: null,
      quoteExpired: false,
      stationEvmEstimate: null,
      confidentialStationPayment: null,
      swapFeeError: null
    })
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
  const expiresAt = confidentialReview
    ? confidentialReview.expiresAt
    : nativeReview
      ? nativeReview.expiresAt
      : quote && isRheaSwapQuoteFresh(quote)
        ? getRheaSwapQuoteDeadline(quote)
        : quote
          ? 0
          : null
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
      else publicSwap?.refreshQuote()
    },
    autoRefreshMs: nativeReview || confidentialReview ? Number.POSITIVE_INFINITY : 60_000
  })
  const reviewStatus = quoteReview.describe(reviewScope, reviewId)
  const quoteAcceptanceLabel = quoteAcceptanceLabelFor(t, reviewStatus)

  useEffect(() => {
    patch({
      quoteExpired:
        viewStep === 'review' &&
        (quoteExpired || (!quote && !nativeReview && !confidentialReview && !quoting)),
      quoteAcceptanceLabel,
      quoteChanges: reviewStatus.changes
    })
  }, [
    confidentialReview,
    nativeReview,
    patch,
    quote,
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
