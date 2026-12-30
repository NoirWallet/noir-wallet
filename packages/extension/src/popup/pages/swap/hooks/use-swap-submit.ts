import { useCallback, useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { matchesShieldSwapReview } from '@/services/shield/swap-form'
import { isRheaSwapQuoteFresh } from '@/core/transactions/rhea-swap-quote-validity'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { getChainFromAssetId } from '@/lib/format'
import { useNavigate } from '@/popup/provider/Router'
import { useTransaction } from '@/popup/hooks/useTransaction'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { presentSwapApproval } from '../utils/swap-view-model'
import { submitZcashQuoteDeposit } from '@/services/swap/quote-deposit-transfer-client'
import {
  buildSwapStationPayment,
  reviewZcashDepositFee,
  rheaZcashDeposit
} from '@/services/swap/quote-payment'
import { recoverFundedQuoteApproval } from '@/services/swap/quote-approval'
import {
  approvalPending,
  combinedApprovalPending,
  submitPreparedQuote
} from '@/popup/hooks/quote-submission'
import { confirmWalletReview, getRheaLedgerDrawerSteps } from '@/services/swap/rhea/rhea-review'
import { getSwapSubmissionErrorMessage } from '@/services/swap/rhea/rhea-swap-client'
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
import { isZcashSendSyncRequired } from '@/popup/hooks/useZcashSendSyncRecovery'
import { ZcashFeeQuoteExpiredError } from '@/core/zcash/transfer-result'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import type { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import type { usePrivateSwap } from '@/popup/pages/swap/hooks/use-private-swap'
import type { useSwapQuoteReview } from '@/popup/pages/swap/hooks/use-swap-quote-review'

type PublicSwap = ReturnType<typeof usePublicIncognitoSwap>
type PrivateSwap = ReturnType<typeof usePrivateSwap>
type QuoteReview = ReturnType<typeof useSwapQuoteReview>
type GasPayment = ReturnType<typeof useSwapGasStationPayment>

function isDepositResult(
  result: Awaited<ReturnType<typeof submitZcashQuoteDeposit>>
): result is Extract<Awaited<ReturnType<typeof submitZcashQuoteDeposit>>, { txHash?: string }> {
  return (
    'txHash' in result ||
    'error' in result ||
    result.step === 'success' ||
    result.step === 'pending'
  )
}

function recoverZcashSyncRequired(error: unknown, retryFee: () => void): boolean {
  if (!isZcashSendSyncRequired(error)) return false
  zcashWalletRuntimeClient.requestSync()
  retryFee()
  return true
}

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
  const { currentNetwork, activeAccount, walletId, accountId, portfolio } = useSwapAccount()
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
    (txHash?: string, originChain?: string, activityTransactionId?: string) => {
      const state = getState()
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
        {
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
            originChain ||
            state.tokenIn?.blockchain ||
            getChainFromAssetId(state.tokenIn?.assetId || ''),
          originTxHash: txHash,
          approvalProgress: presentSwapApproval(state),
          activityTransactionId,
          sourceExecutionMode: sourceMode
        },
        resultReturnPath
      )
      navigate('/transaction-result', { replace: true })
    },
    [accountId, getState, navigate, params, setResult, walletId]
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
                describeError: getSwapSubmissionErrorMessage,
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
                  if (task?.result?.kind !== 'confidential') return
                  const plan = await confidentialFundingClient.get(task.result.planId)
                  if (!isCurrent()) return
                  if (canOpenShieldActivity(plan))
                    patch({ confidentialActivityId: plan.transactionId, viewStep: 'progress' })
                  else await review.inspectConfidential(plan.planId)
                }
              }
            : undefined
        })
        if (funded.error) patch({ preparationError: funded.error })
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
        if (
          !matchesNativeZecSwapReview(current, nativeReview, {
            network: currentNetwork,
            walletId,
            accountId
          })
        ) {
          throw new Error('Intents Swap quote changed. Review again.')
        }
        const payment = await reviewZcashDepositFee(feeTier, privateSwap.feeEstimate)
        if (!payment) {
          if (nativeReview.expiresAt <= Date.now() + 5_000 || privateSwap.feeEstimate.feeQuote) {
            privateSwap.refreshQuote()
          }
          return
        }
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
        if (result.step === 'sync-required') {
          recoverZcashSyncRequired({ code: 'ZCASH_SYNC_REQUIRED' }, () =>
            privateSwap.feeEstimate.retry()
          )
          return
        }
        if (result.step === 'refresh-fee') return privateSwap.refreshQuote()
        if (
          isDepositResult(result) &&
          (result.step === 'success' || result.step === 'pending' || result.txHash)
        ) {
          navigateToSwapResult(result.txHash, 'zcash', result.transactionId)
        } else if (isDepositResult(result) && result.error) {
          patch({ preparationError: result.error })
        }
        return
      }

      const signing = state.signingReview
      const submitSigning = async () => {
        if (!signing) return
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
        navigateToSwapResult(
          result.sourceHash,
          'originChain' in result ? result.originChain : undefined,
          result.transactionId
        )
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
        if (!payment) {
          if (publicSwap.feeEstimate.feeQuote) publicSwap.refreshQuote()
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
            ...rheaZcashDeposit(state, state.quote, state.review),
            from: publicSwap.zcashSource.address,
            fromType: publicSwap.fundingSource,
            ...payment
          },
          sendTransaction,
          interactWithZcashQuoteSigner
        )
        if (result.step === 'sync-required') {
          recoverZcashSyncRequired({ code: 'ZCASH_SYNC_REQUIRED' }, () =>
            publicSwap.feeEstimate.retry()
          )
          return
        }
        if (result.step === 'refresh-fee') return publicSwap.refreshQuote()
        if (isDepositResult(result) && result.step === 'success') {
          navigateToSwapResult(result.txHash, 'zcash', result.transactionId)
        } else if (isDepositResult(result) && result.error) {
          patch({ preparationError: result.error })
        }
        return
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
        if (result) navigateToSwapResult(result.txHash, undefined, result.transactionId)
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
            navigateToSwapResult(task.result.transactionHash, undefined, task.result.transactionId)
          }
        }
      })
      if (funded.error) patch({ preparationError: funded.error })
    } catch (error) {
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
      patch({ preparationError: getSwapSubmissionErrorMessage(error) })
    } finally {
      submitting.current = false
      if (getState().scopeKey === state.scopeKey) patch({ sending: false })
    }
  }, [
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
