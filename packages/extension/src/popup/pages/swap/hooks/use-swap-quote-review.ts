import { useCallback, useEffect, useRef } from 'react'
import {
  getRheaSwapQuoteDeadline,
  isRheaSwapQuoteFresh
} from '@/services/swap/rhea/rhea-swap-quote-validity'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { useQuoteReview, useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'
import { useTranslation } from '@/i18n'
import { quoteAcceptanceLabelFor } from '@/popup/components/swap/swap-copy'
import { useResumeRheaSwapReview } from '@/popup/hooks/useRheaSwapQuote'
import {
  rheaSwapClient,
  getRheaSwapQuoteFailure,
  retrySwapRead
} from '@/services/swap/rhea/rhea-swap-client'
import { assertSwapReviewMatchesRequest } from '@/popup/lib/swap-form-network-fee'
import {
  createRheaSwapBinding,
  quoteDepositTransferClient
} from '@/services/swap/quote-deposit-transfer-client'
import { estimateRheaEvmReview, prepareWalletReview } from '@/services/swap/rhea/rhea-review'
import { EvmWalletClientError } from '@/ports/runtime/evm-wallet-response'
import { getNativeZecIntentsSwap } from '@/services/swap/intents/native-zec-intents-swap-client'
import {
  confidentialQuoteTerms,
  nativeZecQuoteTerms,
  rheaQuoteTerms,
  shieldSwapPreviewTerms
} from '@/services/swap/quote-review'
import { confidentialFundingClient } from '@/services/confidential/confidential-funding-client'
import {
  buildShieldSwapRequest,
  matchesShieldSwapReview
} from '@/services/confidential/shield-swap-form'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import type { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import type { usePrivateSwap } from '@/popup/pages/swap/hooks/use-private-swap'
import type { FinalizedOmniTrade } from '@/popup/hooks/useOmniTrade'

type PublicSwap = ReturnType<typeof usePublicIncognitoSwap>
type PrivateSwap = ReturnType<typeof usePrivateSwap>

export function useSwapQuoteReview(publicSwap: PublicSwap | null, privateSwap: PrivateSwap | null) {
  const { t } = useTranslation()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const { activeAccount } = useActiveAccountNetworks({ retryOnError: true })
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const walletId = effective?.walletId ?? null
  const accountId = effective?.accountId ?? null
  const portfolio = usePortfolioSnapshot(walletId, accountId).model
  const patch = useSwapPageStore(state => state.patch)
  const viewStep = useSwapPageStore(state => state.viewStep)
  const quote = useSwapPageStore(state => state.quote)
  const quoteKey = useSwapPageStore(state => state.quoteKey)
  const reviewState = useSwapPageStore(state => state.review)
  const nativeReview = useSwapPageStore(state => state.nativeReview)
  const confidentialReview = useSwapPageStore(state => state.confidentialReview)
  const quoting = useSwapPageStore(state => state.quoting)
  const sending = useSwapPageStore(state => state.sending)
  const quoteReview = useQuoteReview()
  const preparing = useRef(false)
  const feeTier = useSwapPageStore(state => state.networkFeeTier)

  const reviewPublic = useCallback(
    async (finalized?: FinalizedOmniTrade) => {
      if (!publicSwap || preparing.current) return
      const state = useSwapPageStore.getState()
      if (state.insufficient) return
      if (publicSwap.nearDirectExchange && publicSwap.swap.tokenIn && publicSwap.swap.tokenOut) {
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
      patch({ preparing: true, preparationError: null })
      const sequence = ++publicSwap.sequence.current
      try {
        if (state.preparedTransfer) {
          await quoteDepositTransferClient.reject(state.preparedTransfer).catch(() => {})
          patch({ preparedTransfer: null, pendingApproval: null })
        }
        if (!finalized && (!resultToReview || !isRheaSwapQuoteFresh(resultToReview))) {
          resultToReview = await retrySwapRead(
            () =>
              rheaSwapClient.quote(
                liveQuoteRequest.request,
                publicSwap.purpose,
                publicSwap.swap.isZecSource ? publicSwap.fundingSource : undefined
              ),
            () => sequence === publicSwap.sequence.current
          )
        }
        if (sequence !== publicSwap.sequence.current) {
          if (resultToReview)
            void rheaSwapClient.discard(resultToReview.quoteHandle).catch(() => {})
          return
        }
        if (!resultToReview) return
        const review =
          finalized?.review ??
          (publicSwap.formFee.review?.quoteHandle === resultToReview.quoteHandle
            ? publicSwap.formFee.review
            : await rheaSwapClient.prepare(resultToReview.quoteHandle))
        if (sequence !== publicSwap.sequence.current) {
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
          const current = useSwapPageStore.getState()
          const stationPaysGas = current.gasStationSupported && current.gasPayer === 'station'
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
            isCurrent: () => sequence === publicSwap.sequence.current,
            measure: async <Result>(_stage: string, operation: () => Promise<Result>) =>
              operation(),
            measureRead: async <Result>(_stage: string, operation: () => Promise<Result>) =>
              operation()
          }
          const action =
            publicSwap.walletOwnedSource.family === 'evm' &&
            review.execution.kind === 'evm-transaction' &&
            stationPaysGas
              ? await estimateRheaEvmReview({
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
          if (sequence !== publicSwap.sequence.current || action.kind === 'cancelled') {
            if (action.kind === 'prepared') {
              void quoteDepositTransferClient.reject(action.transfer).catch(() => {})
            } else if (action.kind === 'signing') {
              void rheaSwapClient.cancelExecution(action.signing.review.quoteHandle).catch(() => {})
            }
            return
          }
          if (action.kind === 'signature-required') {
            throw new Error('The source wallet does not support this swap route.')
          }
          if (action.kind === 'blocked') {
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
        if (sequence !== publicSwap.sequence.current) return
        const failure = getRheaSwapQuoteFailure(error)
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
          patch({ preparing: false })
        }
      }
    },
    [feeTier, patch, publicSwap, quoteReview, portfolio]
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
        current.quoteId !== review.quoteId ||
        current.expiresAt <= Date.now() + 5_000 ||
        current.walletId !== walletId ||
        current.accountId !== accountId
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
  }, [patch, privateSwap, quoteReview, accountId, walletId])

  const reviewConfidential = useCallback(async () => {
    if (!privateSwap?.confidential || preparing.current) return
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
      const current = useSwapPageStore.getState()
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
            minAmountOut: confidential.preview.minimumOutputRaw,
            sourceNetworkFee: {
              amount: formatBaseUnitDecimalAmount(fee.raw, fee.decimals),
              symbol: fee.symbol
            }
          })
          return
        }
      }
      const review = await confidentialFundingClient.prepare(request)
      if (sequence !== privateSwap.sequence.current) {
        if (review.phase === 'prepared') {
          void confidentialFundingClient.cancel(review.planId).catch(() => {})
        }
        return
      }
      if (review.phase !== 'prepared') {
        patch({ confidentialActivityId: review.transactionId, viewStep: 'progress' })
        return
      }
      if (!matchesShieldSwapReview(review, request)) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        throw new Error('Swap review changed. Try again.')
      }
      quoteReview.stage(confidential.draftKey, {
        id: JSON.stringify([review.planId, review.payloadFingerprint]),
        terms: confidentialQuoteTerms(review),
        expiresAt: review.expiresAt
      })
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
  }, [patch, privateSwap, quoteReview, accountId, currentNetwork, walletId])

  const cancelReview = useCallback(() => {
    const state = useSwapPageStore.getState()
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
    if (state.confidentialReview) {
      void confidentialFundingClient.cancel(state.confidentialReview.planId).catch(() => {})
    }
    patch({
      viewStep: 'input',
      preparing: false,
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
  }, [patch, privateSwap, publicSwap, quoteReview])

  const getQuote = useCallback(() => {
    const state = useSwapPageStore.getState()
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
  }, [publicSwap, reviewConfidential, reviewNativeZec, reviewPublic])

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
    active: viewStep === 'review' && !preparing.current && !sending,
    refresh: () => {
      if (confidentialReview) void reviewConfidential()
      else if (nativeReview) void reviewNativeZec()
      else void reviewPublic()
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
    reviewNativeZec,
    reviewConfidential,
    preparing,
    reviewScope,
    reviewId,
    reviewStatus
  }
}
