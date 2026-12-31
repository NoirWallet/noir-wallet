import { useCallback, useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { matchesShieldSwapReview } from '@/services/shield/swap-form'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { getChainFromAssetId } from '@/lib/format'
import { useNavigate } from '@/popup/provider/Router'
import { useTransaction } from '@/popup/hooks/useTransaction'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { presentSwapApproval, presentSwapReviewDetails } from '../utils/swap-view-model'
import { submitZcashQuoteDeposit } from '@/services/swap/quote-deposit-transfer-client'
import {
  buildSwapStationPayment,
  isReviewedZcashFeeCurrent,
  resolveZcashDepositOutcome,
  reviewZcashDepositFee,
  rheaZcashDeposit
} from '@/services/swap/quote-payment'
import { recoverFundedQuoteApproval } from '@/services/swap/quote-approval'
import {
  approvalPending,
  combinedApprovalPending,
  finishZcashQuoteDeposit,
  presentSubmittedQuote,
  recoverZcashSyncRequired,
  type SubmittedQuote,
  submitPreparedQuote
} from '@/popup/hooks/quote-submission'
import { confirmWalletReview, getRheaLedgerDrawerSteps } from '@/services/swap/rhea/rhea-review'
import {
  getSwapSubmissionErrorMessage,
  isSwapAwaitingBroadcast
} from '@/services/swap/rhea/rhea-swap-client'
import { getNativeZecIntentsSwap } from '@/services/swap/intents/native-zec-intents-swap-client'
import { matchesNativeZecSwapReview } from '@/core/transactions/native-zec-intents-swap'
import { confidentialFundingClient } from '@/services/shield/funding/client'
import { canOpenShieldActivity } from '@/services/shield/transfer'
import { runWalletConfirm, usesWalletSigning } from '@/services/hardware/wallet-signing'
import { handoffWalletConfirm, interactWithZcashQuoteSigner } from '@/popup/lib/wallet-signing'
import { useSettingsStore } from '@/store/settings-store'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain/network-fee-tier'
import { resolveSwapResultReturnPaths } from '@/services/workflows/shield-swap'
import {
  isPreparedSwapFeeUnaffordable,
  matchesSwapApprovalRecipient,
  resolveSwapReviewAction
} from '@/services/swap/swap-page-model'
import { quoteDepositTransferClient } from '@/services/swap/quote-deposit-transfer-client'
import { parseShieldSwapZecSourceParam } from '@/services/shield/swap-zec-sources'
import type { useSwapGasStationPayment } from './use-swap-gas-station-payment'
import { useSwapAccount, useSwapWorkflowState, useSwapStore } from '@/popup/pages/swap/swap-state'
import { ZcashFeeQuoteExpiredError } from '@/core/zcash/transfer-result'
import type { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import type { usePrivateSwap } from '@/popup/pages/swap/hooks/use-private-swap'
import type { useSwapQuoteReview } from '@/popup/pages/swap/hooks/use-swap-quote-review'

type PublicSwap = ReturnType<typeof usePublicIncognitoSwap>
type PrivateSwap = ReturnType<typeof usePrivateSwap>
type QuoteReview = ReturnType<typeof useSwapQuoteReview>
type GasPayment = ReturnType<typeof useSwapGasStationPayment>

export function useSwapSubmit(
  publicSwap: PublicSwap | null,
  privateSwap: PrivateSwap | null,
  review: QuoteReview,
  gas: GasPayment
) {
  const { navigate } = useNavigate()
  const { t } = useTranslation()
  const { sendTransaction } = useTransaction()
  const setResult = useTransactionResultStore(state => state.setResult)
  const { getState } = useSwapStore()
  const patch = useSwapWorkflowState(state => state.patch)
  const submitting = useRef(false)
  const unsentApprovalScope = useRef<string | null>(null)
  const viewStep = useSwapWorkflowState(state => state.viewStep)
  const feeTier = useSettingsStore(state => state.feeTier) ?? DEFAULT_NETWORK_FEE_TIER
  const depositFee = privateSwap?.feeEstimate ?? publicSwap?.feeEstimate
  const latestFee = useRef({ feeTier, feeEstimate: depositFee })
  latestFee.current = { feeTier, feeEstimate: depositFee }
  const { currentNetwork, activeAccount, walletId, accountId, portfolio, walletSourcesScope } =
    useSwapAccount()
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  const [params] = useSearchParams()

  useEffect(() => {
    if (viewStep !== 'input' || !unsentApprovalScope.current) return
    const scope = unsentApprovalScope.current
    unsentApprovalScope.current = null
    if (!publicSwap || getState().scopeKey !== scope) return
    const quoteError = t('swap.approvalUnsent')
    publicSwap.swap.setQuoteError(quoteError)
    patch({ quoteError, quoteRetryable: false })
  }, [getState, patch, publicSwap, t, viewStep])

  const navigateToSwapResult = useCallback(
    (result: SubmittedQuote) => {
      const state = getState()
      if (
        !walletId ||
        !accountId ||
        state.scopeKey !== walletSourcesScope ||
        review.currentScope.current !== walletSourcesScope
      )
        return
      const accountKey = buildAccountKey(currentNetwork, walletId, accountId)
      if (result.accountKey && result.accountKey !== accountKey) return
      const native = state.domain === 'shield' ? state.nativeReview : null
      const internalDestination = native?.recipientType === 'CONFIDENTIAL_INTENTS'
      const direct = state.signingReview?.kind === 'exchange'
      const sourceMode = state.domain === 'private' ? 'private' : 'main'
      const { resultReturnPath } = resolveSwapResultReturnPaths({
        sourceAssetId: state.tokenIn?.assetId,
        originPath: params.get('originPath'),
        crossChainScopeMatches: false,
        crossChainSend: false,
        publicPrivacySend: false,
        privateBalanceTransfer: false,
        privateTransfer: false,
        privateFundingRequestId: null,
        walletId,
        accountId,
        sourceMode,
        shieldSelected: state.domain === 'shield',
        shieldSource: (() => {
          const parsed = parseShieldSwapZecSourceParam(params.get('shieldZecSource'))
          if (!parsed) return null
          return parsed === 'intents' ? 'intents' : (`native-${parsed}` as const)
        })()
      })
      setResult(
        result.zcashResult ?? {
          type: 'swap',
          activityDomain: state.domain,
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
          reviewDetails: { ...presentSwapReviewDetails(state), accountKey },
          approvalProgress: presentSwapApproval(state),
          rheaQuoteHandle: direct || native ? undefined : state.quote?.quoteHandle,
          ...(native
            ? {
                nativeIntentsQuoteHandle: native.quoteId,
                nativeIntentsInternalDestination: internalDestination
              }
            : {}),
          router: native
            ? internalDestination
              ? 'NEAR Confidential Intents'
              : 'Near Intents'
            : state.quote?.router,
          sourceExecutionMode: sourceMode
        },
        resultReturnPath
      )
      navigate('/transaction-result', { replace: true })
    },
    [
      accountId,
      currentNetwork,
      getState,
      navigate,
      params,
      review.currentScope,
      setResult,
      walletId,
      walletSourcesScope
    ]
  )

  const confirm = useCallback(async () => {
    if (submitting.current) return
    const state = getState()
    if (state.viewStep !== 'review' || state.preparing || state.sending || state.quoting) return
    const checkingStatus = state.confidentialReview?.planId === review.uncertainPlan.current
    if (!checkingStatus && state.quoteAcceptanceLabel) return
    if (!checkingStatus && (await handoffWalletConfirm(hostedSigning))) return
    if (
      submitting.current ||
      getState().scopeKey !== state.scopeKey ||
      review.currentScope.current !== state.scopeKey ||
      getState().quoting ||
      getState().quote?.quoteHandle !== state.quote?.quoteHandle ||
      getState().viewStep !== 'review'
    )
      return
    submitting.current = true
    patch({ sending: true, preparationError: null })
    const isCurrentDeposit = () => {
      const current = getState()
      return (
        current.viewStep === 'review' &&
        current.scopeKey === state.scopeKey &&
        review.currentScope.current === state.scopeKey &&
        current.nativeReview?.quoteId === state.nativeReview?.quoteId &&
        current.review?.quoteHandle === state.review?.quoteHandle &&
        current.review?.executionId === state.review?.executionId
      )
    }
    const isReviewedFeeCurrent = () =>
      isReviewedZcashFeeCurrent({ feeTier, feeEstimate: depositFee }, latestFee.current)
    const finishDeposit = (
      outcome: ReturnType<typeof resolveZcashDepositOutcome>,
      fee: string,
      flow: PublicSwap | PrivateSwap
    ) => {
      if (!isCurrentDeposit()) return
      finishZcashQuoteDeposit(outcome, fee, {
        navigate: navigateToSwapResult,
        retryFee: flow.feeEstimate.retry,
        refresh: flow.refreshQuote,
        showError: preparationError => patch({ preparationError }),
        timeoutMessage: t('send.hardwareTimeout')
      })
    }
    try {
      if (state.domain === 'shield' && state.privatePath === 'confidential') {
        if (checkingStatus && state.confidentialReview) {
          await review.inspectConfidential(state.confidentialReview.planId)
          return
        }
        const confidentialReview = state.confidentialReview
        if (!confidentialReview) return
        const draft = privateSwap?.confidential
        const { planId, payloadFingerprint } = confidentialReview
        const isCurrent = () =>
          state.scopeKey !== null &&
          review.currentScope.current === state.scopeKey &&
          getState().scopeKey === state.scopeKey &&
          getState().confidentialReview?.planId === planId
        if (!isCurrent()) return
        if (
          !draft?.previewRequest ||
          !matchesShieldSwapReview(confidentialReview, draft.previewRequest) ||
          !review.quoteReview.isAccepted(
            draft.draftKey,
            JSON.stringify([planId, payloadFingerprint])
          )
        ) {
          patch({ preparationError: t('swap.detailsChanged') })
          return
        }
        if (confidentialReview.expiresAt <= Date.now()) return
        const payWithWallet = async () => {
          try {
            const plan = await runWalletConfirm(hostedSigning, () =>
              confidentialFundingClient.confirm(planId, payloadFingerprint)
            )
            if (!isCurrent()) return
            if (
              plan.planId === planId &&
              plan.transactionId === confidentialReview.transactionId &&
              plan.network === currentNetwork &&
              plan.keyDomainId === walletId &&
              plan.accountId === accountId &&
              canOpenShieldActivity(plan)
            ) {
              patch({ confidentialActivityId: plan.transactionId, viewStep: 'progress' })
            } else {
              await review.inspectConfidential(planId)
            }
          } catch (cause) {
            await review.inspectConfidential(planId, { cause })
          }
        }
        if (!gas.transaction) return await payWithWallet()
        const request = state.confidentialRequest
        if (!request || !gas.feeRef.current || !gas.fee || gas.feeState?.blocked) return
        const senderAddress = confidentialReview.sourceAddress
        const funded = await gas.feeRef.current.confirm({
          payWithWallet,
          station: draft.nativeFeeAsset
            ? {
                beforeFund: async () => {
                  await confidentialFundingClient.cancel(planId)
                },
                onFundFailed: () => {
                  if (isCurrent()) patch({ confidentialReview: null, viewStep: 'input' })
                },
                describeError: error => getSwapSubmissionErrorMessage(error, t),
                expiresAt: confidentialReview.expiresAt,
                continuation: { kind: 'confidential', request, planId: crypto.randomUUID() },
                activity: {
                  kind: 'swap',
                  senderAddress,
                  recipientAddress: senderAddress,
                  recipientChainId: request.destination.chainId,
                  assetId: request.source.assetId,
                  amountRaw: request.source.amountRaw,
                  feeAssetId: draft.nativeFeeAsset.asset.id,
                  feeLimitRaw: gas.fee.raw
                },
                onComplete: async task => {
                  if (!isCurrent()) return
                  if (
                    task?.result?.kind !== 'confidential' ||
                    task.status !== 'completed' ||
                    task.network !== currentNetwork ||
                    task.keyDomainId !== walletId ||
                    task.accountId !== accountId ||
                    task.continuation.kind !== 'confidential' ||
                    task.continuation.planId !== task.result.planId ||
                    task.transactionId !== task.result.transactionId
                  ) {
                    throw new Error(t('swap.statusUnavailable'))
                  }
                  patch({ confidentialActivityId: task.result.transactionId, viewStep: 'progress' })
                }
              }
            : undefined
        })
        if (funded.error && isCurrent()) patch({ preparationError: funded.error })
        return
      }

      if (state.domain === 'shield' && state.privatePath === 'native-zec') {
        const nativeReview = state.nativeReview
        if (
          !nativeReview ||
          !privateSwap?.nativeRequest ||
          !walletId ||
          !accountId ||
          !privateSwap.zcashSourceAddress ||
          !privateSwap.fundingSource ||
          !state.tokenOut
        )
          return
        const current = await getNativeZecIntentsSwap(nativeReview.quoteId)
        if (!isCurrentDeposit()) return
        if (
          current.refundAddress !== nativeReview.refundAddress ||
          !matchesNativeZecSwapReview(current, nativeReview, {
            network: currentNetwork,
            walletId,
            accountId
          })
        ) {
          throw new Error('Intents Swap quote changed. Review again.')
        }
        const payment = await reviewZcashDepositFee(feeTier, privateSwap.feeEstimate)
        if (!isCurrentDeposit() || !isReviewedFeeCurrent()) return
        if (Math.min(current.expiresAt, nativeReview.expiresAt) <= Date.now() + 5_000) {
          privateSwap.refreshQuote()
          return
        }
        if (!payment) {
          if (privateSwap.feeEstimate.feeQuote) privateSwap.refreshQuote()
          return
        }
        patch({ submittingSwap: true })
        const result = await submitZcashQuoteDeposit(
          {
            network: currentNetwork,
            walletId: walletId,
            accountId: accountId,
            account: activeAccount
          },
          {
            to: nativeReview.depositAddress,
            amount: nativeReview.amountZec,
            from: privateSwap.zcashSourceAddress,
            fromType: privateSwap.fundingSource,
            displayTo: nativeReview.destination.recipient ?? nativeReview.depositAddress,
            quoteBinding: nativeReview.quoteBinding,
            monitorParams: {
              depositAddress: nativeReview.depositAddress,
              tokenInSymbol: 'ZEC',
              tokenOutSymbol: formatSwapReceiveSymbol(state.tokenOut),
              amountOut: formatBaseUnitDecimalAmount(
                nativeReview.expectedOutputRaw,
                state.tokenOut.decimals
              ),
              actionName: 'Swap',
              originChain: 'zcash',
              destinationChain: state.tokenOut.blockchain
            },
            ...payment
          },
          sendTransaction,
          interactWithZcashQuoteSigner
        )
        return finishDeposit(
          resolveZcashDepositOutcome(result, nativeReview.amountZec, 'near-intents'),
          payment.fee,
          privateSwap
        )
      }

      const signing = state.signingReview
      const submitSigning = async () => {
        if (!signing) return
        patch({ submittingSwap: true })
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
        if (getState().signingReview !== signing) return
        navigateToSwapResult({ ...result, txHash: result.sourceHash })
        patch({ signingReview: null })
      }
      const nearReview =
        signing?.kind === 'batch' || signing?.kind === 'exchange' ? signing.review : null
      if (signing && (!nearReview || !state.quote || !state.review)) return await submitSigning()

      if (!publicSwap || !state.quote || !state.review) return
      if (
        state.pendingApproval &&
        !matchesSwapApprovalRecipient(
          state.review.recipient,
          publicSwap.recipientAddress,
          publicSwap.destinationTarget?.kind === 'evm'
        )
      ) {
        patch({ preparationError: t('swap.destinationChanged') })
        return
      }
      if (
        publicSwap.refundAddress !== state.refundAddress ||
        publicSwap.recipientAddress !== state.recipientAddress ||
        !isRheaSwapQuoteFresh(state.quote)
      ) {
        await review.reviewPublic()
        return
      }
      if (!nearReview && publicSwap.swap.isZecSource) {
        if (!publicSwap.zcashSource || !publicSwap.fundingSource) return
        const payment = await reviewZcashDepositFee(feeTier, publicSwap.feeEstimate)
        if (!isCurrentDeposit() || !isReviewedFeeCurrent()) return
        if (!payment) {
          if (publicSwap.feeEstimate.feeQuote) publicSwap.refreshQuote()
          return
        }
        const deposit = rheaZcashDeposit(state, state.quote, state.review, publicSwap.purpose)
        patch({ submittingSwap: true })
        const result = await submitZcashQuoteDeposit(
          {
            network: currentNetwork,
            walletId: walletId!,
            accountId: accountId!,
            account: activeAccount
          },
          {
            ...deposit,
            from: publicSwap.zcashSource.address,
            fromType: publicSwap.fundingSource,
            ...payment
          },
          sendTransaction,
          interactWithZcashQuoteSigner
        )
        return finishDeposit(
          resolveZcashDepositOutcome(result, deposit.amount, deposit.quoteBinding.provider),
          payment.fee,
          publicSwap
        )
      }

      const preparedTransfer = state.preparedTransfer
      const stationEstimateReady =
        Boolean(state.stationEvmEstimate) &&
        !preparedTransfer &&
        publicSwap.walletOwnedSource?.family === 'evm' &&
        state.review.execution.kind === 'evm-transaction'
      const reviewAction = resolveSwapReviewAction({
        isZecSource: publicSwap.swap.isZecSource,
        hasDepositAddress: Boolean(state.depositAddress),
        hasSigningReview: Boolean(state.signingReview),
        hasPreparedTransfer: Boolean(preparedTransfer),
        stationEstimateReady
      })
      if (!nearReview && reviewAction === 'unavailable') {
        await review.reviewPublic()
        return
      }
      if (
        gas.feeState?.blocked ||
        (!gas.transaction && isPreparedSwapFeeUnaffordable(preparedTransfer))
      ) {
        return
      }
      const scope = { network: currentNetwork, walletId, accountId, hostedSigning }
      const route = {
        kind: 'swap' as const,
        sourceMode: publicSwap.sourceMode,
        destinationMode: publicSwap.sourceMode,
        customRecipient: false,
        amountIn: state.amountIn,
        recipientAddress: state.recipientAddress,
        quoteRequestKey: publicSwap.liveQuoteRequest?.key
      }
      const payWithWallet = async () => {
        if (signing) return await submitSigning()
        if (!preparedTransfer) {
          await review.reviewPublic()
          return
        }
        patch({ submittingSwap: true })
        const result = await submitPreparedQuote(scope, route, preparedTransfer, state, update => {
          if (getState().scopeKey !== state.scopeKey) return
          if ('quoteError' in update && state.pendingApproval) {
            unsentApprovalScope.current = state.scopeKey
            patch({
              ...update,
              quoteError: t('swap.approvalUnsent'),
              quoteKey: null,
              pendingApproval: null,
              quoteRetryable: false
            })
            return
          }
          patch(update)
        })
        if (result) navigateToSwapResult(result)
      }
      if (!gas.transaction) return await payWithWallet()
      const source = publicSwap.walletOwnedSource
      if (!source || !gas.feeRef.current || !gas.fee || !state.tokenIn || !state.tokenOut) return
      const capabilities = publicSwap.sourceCapabilities
      const payment = buildSwapStationPayment(
        route,
        {
          source,
          portfolio,
          purpose: publicSwap.purpose,
          tokenIn: state.tokenIn,
          tokenOut: state.tokenOut,
          quote: state.quote,
          review: state.review,
          confidentiality: publicSwap.liveQuoteRequest?.request.confidentiality
        },
        {
          nearReview,
          feeRaw: gas.fee.raw,
          feeSelection: state.gasFeeSelection ?? { kind: 'tier', tier: state.networkFeeTier },
          allowCombinedApproval: true,
          approvalMode: !capabilities.approval
            ? 'unavailable'
            : capabilities.combinedApproval
              ? 'combined'
              : hostedSigning
                ? 'hosted'
                : 'separate'
        }
      )
      const funded = await gas.feeRef.current.confirm({
        payWithWallet,
        station: {
          ...payment,
          beforeFund: async () => {
            if (preparedTransfer) await quoteDepositTransferClient.reject(preparedTransfer)
            patch({ preparedTransfer: null, signingReview: null })
          },
          onFundFailed: () => patch({ viewStep: 'input' }),
          onComplete: async task => {
            if (getState().scopeKey !== state.scopeKey) return
            if (task?.result?.kind === 'awaiting-signature') return window.close()
            if (task?.result?.kind !== 'swap') return
            if (task.result.combined || task.result.approvalPending) {
              const recovered = await recoverFundedQuoteApproval(
                task.result,
                scope,
                source.refundAddress,
                route.sourceMode,
                state.pendingApproval
              )
              if (getState().scopeKey === state.scopeKey)
                patch(
                  recovered.progress
                    ? combinedApprovalPending(recovered.progress)
                    : approvalPending(recovered.approval)
                )
              return
            }
            navigateToSwapResult({
              txHash: task.result.transactionHash,
              transactionId: task.result.transactionId
            })
          }
        }
      })
      if (funded.error) patch({ preparationError: funded.error })
    } catch (error) {
      if (getState().scopeKey !== state.scopeKey || review.currentScope.current !== state.scopeKey)
        return
      if (error instanceof ZcashFeeQuoteExpiredError) {
        if (state.nativeReview) privateSwap?.refreshQuote()
        else if (publicSwap?.swap.isZecSource) publicSwap.refreshQuote()
        return
      }
      if (
        recoverZcashSyncRequired(error, () => {
          publicSwap?.feeEstimate.retry()
          privateSwap?.feeEstimate.retry()
        })
      )
        return
      patch({
        preparationError: getSwapSubmissionErrorMessage(error, t),
        reviewReason: isSwapAwaitingBroadcast(error) ? 'awaitingBroadcast' : undefined
      })
    } finally {
      submitting.current = false
      if (getState().scopeKey === state.scopeKey) patch({ sending: false, submittingSwap: false })
    }
  }, [
    depositFee,
    feeTier,
    gas,
    getState,
    hostedSigning,
    navigateToSwapResult,
    portfolio,
    patch,
    accountId,
    activeAccount,
    currentNetwork,
    privateSwap,
    publicSwap,
    review,
    sendTransaction,
    t,
    walletId
  ])

  return { confirm, navigateToSwapResult }
}
