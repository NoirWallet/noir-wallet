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
import { submitPreparedQuote } from '@/popup/hooks/quote-submission'
import { confirmWalletReview } from '@/services/swap/rhea/rhea-review'
import {
  rheaSwapClient,
  getSwapSubmissionErrorMessage
} from '@/services/swap/rhea/rhea-swap-client'
import {
  getNativeZecIntentsSwap,
  type NativeZecIntentsSwapReview
} from '@/services/swap/intents/native-zec-intents-swap-client'
import { sameNativeZecQuoteBinding } from '@/core/transactions/native-zec-intents-swap'
import { confidentialFundingClient } from '@/services/shield/funding/client'
import { canOpenShieldActivity } from '@/services/shield/transfer'
import {
  runWalletConfirm,
  usesWalletSigning,
  handoffWalletConfirm
} from '@/services/hardware/wallet-signing'
import { useSettingsStore } from '@/store/settings-store'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain/network-fee-tier'
import { resolveSwapResultReturnPaths } from '@/services/workflows/shield-swap'
import {
  isPreparedSwapFeeUnaffordable,
  matchesSwapApprovalRecipient,
  resolveSwapReviewAction
} from '@/services/swap/swap-page-model'
import { nearGasStationReviewDraft } from '@/popup/pages/gas-station/gas-panel'
import { parseShieldSwapZecSourceParam } from '@/services/shield/swap-zec-sources'
import { useGasStationPayment } from '@/popup/pages/gas-station/gas-panel'
import { useSwapAccount, useSwapWorkflowState, useSwapStore } from '@/popup/pages/swap/swap-state'
import { isZcashSendSyncRequired } from '@/popup/hooks/useZcashSendSyncRecovery'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import type { usePublicIncognitoSwap } from '@/popup/pages/swap/hooks/use-public-incognito-swap'
import type { usePrivateSwap } from '@/popup/pages/swap/hooks/use-private-swap'
import type { useSwapQuoteReview } from '@/popup/pages/swap/hooks/use-swap-quote-review'

type PublicSwap = ReturnType<typeof usePublicIncognitoSwap>
type PrivateSwap = ReturnType<typeof usePrivateSwap>
type QuoteReview = ReturnType<typeof useSwapQuoteReview>
type GasPayment = ReturnType<typeof useGasStationPayment>

function sameNativeZecDestination(
  left: NativeZecIntentsSwapReview['destination'],
  right: NativeZecIntentsSwapReview['destination']
): boolean {
  return (
    left.chainId === right.chainId &&
    left.assetId === right.assetId &&
    left.protocolAssetId === right.protocolAssetId &&
    left.recipient === right.recipient
  )
}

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
  const gasStationSupported = useSwapWorkflowState(state => state.gasStationSupported)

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
    if (state.viewStep !== 'review' || state.preparing || state.sending) return
    const checkingStatus = state.confidentialReview?.planId === review.uncertainPlan.current
    if (!checkingStatus && state.quoteAcceptanceLabel) return
    if (!checkingStatus && (await handoffWalletConfirm(hostedSigning))) return
    if (
      submitting.current ||
      getState().scopeKey !== state.scopeKey ||
      review.currentScope.current !== state.scopeKey ||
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
        if (
          state.gasStationSupported &&
          gas.payer === 'station' &&
          state.confidentialStationPayment
        ) {
          const payment = state.confidentialStationPayment
          const intentKey = JSON.stringify(payment.request)
          const feeKey = `${intentKey}:${payment.feeRaw}`
          const draft = {
            intentKey,
            sourceAddress: payment.sourceAddress,
            nativeBalance: payment.nativeBalanceRaw,
            nativePrincipal: payment.nativePrincipal,
            maximumNetworkFee: payment.feeRaw,
            scope: JSON.stringify([
              currentNetwork,
              walletId,
              accountId,
              payment.chainId,
              payment.sourceAddress
            ]),
            chainId: payment.chainId,
            feeKey
          }
          const funded = await gas.confirm({
            feeKey,
            draft:
              payment.family === 'near'
                ? nearGasStationReviewDraft({
                    ...draft,
                    storageReserve: payment.storageReserveRaw,
                    attachedDeposits: payment.attachedDepositsRaw
                  })
                : { ...draft, l1FeeWei: payment.l1FeeWei },
            describeError: getSwapSubmissionErrorMessage,
            expiresAt: payment.expiresAt,
            continuation: {
              kind: 'confidential',
              request: payment.request,
              planId: crypto.randomUUID()
            },
            activity: {
              kind: 'swap',
              senderAddress: payment.sourceAddress,
              recipientAddress: payment.sourceAddress,
              recipientChainId: payment.recipientChainId,
              assetId: payment.assetId,
              amountRaw: payment.request.source.amountRaw,
              feeAssetId: payment.nativeFeeAssetId,
              feeLimitRaw: payment.feeRaw
            },
            continue: async task => {
              if (task?.result?.kind !== 'confidential') return
              const plan = await confidentialFundingClient.get(task.result.planId)
              if (canOpenShieldActivity(plan)) {
                patch({ confidentialActivityId: plan.transactionId, viewStep: 'progress' })
              }
            }
          })
          if (funded.error) patch({ preparationError: funded.error })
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
          current.quoteId !== nativeReview.quoteId ||
          current.walletId !== walletId ||
          current.accountId !== accountId ||
          current.amountZats !== nativeReview.amountZats ||
          current.depositAddress !== nativeReview.depositAddress ||
          !sameNativeZecDestination(current.destination, nativeReview.destination) ||
          !sameNativeZecQuoteBinding(current.quoteBinding, nativeReview.quoteBinding)
        ) {
          throw new Error('Intents Swap quote changed. Review again.')
        }
        let payment
        try {
          payment = await reviewZcashDepositFee(feeTier, privateSwap.feeEstimate, () =>
            privateSwap.estimateDeposit(feeTier, nativeReview.depositAddress)
          )
        } catch (error) {
          if (recoverZcashSyncRequired(error, privateSwap.feeEstimate.retry)) return
          throw error
        }
        if (!payment) return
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
          sendTransaction
        )
        if (result.step === 'sync-required') {
          recoverZcashSyncRequired({ code: 'ZCASH_SYNC_REQUIRED' }, () =>
            privateSwap.feeEstimate.retry()
          )
          return
        }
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

      const stationPaysGas = gasStationSupported && gas.payer === 'station'
      const nearReview =
        stationPaysGas &&
        publicSwap?.walletOwnedSource?.family === 'near' &&
        (state.signingReview?.kind === 'batch' || state.signingReview?.kind === 'exchange') &&
        state.quote &&
        state.review &&
        state.tokenIn &&
        state.tokenOut
          ? state.signingReview.review
          : null
      if (state.signingReview && !nearReview) {
        const result = await runWalletConfirm(hostedSigning, () =>
          confirmWalletReview(state.signingReview!)
        )
        patch({ signingReview: null })
        navigateToSwapResult(
          result.sourceHash,
          'originChain' in result ? result.originChain : undefined,
          result.transactionId
        )
        return
      }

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
        !nearReview &&
        (publicSwap.refundAddress !== state.refundAddress ||
          publicSwap.recipientAddress !== state.recipientAddress ||
          !isRheaSwapQuoteFresh(state.quote) ||
          (gas.payer !== state.gasPayer && state.gasStationSupported))
      ) {
        await review.reviewPublic()
        return
      }
      if (!nearReview && publicSwap.swap.isZecSource) {
        if (!publicSwap.zcashSource || !publicSwap.fundingSource) return
        let payment
        try {
          payment = await reviewZcashDepositFee(feeTier, publicSwap.feeEstimate, () =>
            publicSwap.estimateDeposit(feeTier)
          )
        } catch (error) {
          if (recoverZcashSyncRequired(error, publicSwap.feeEstimate.retry)) return
          throw error
        }
        if (!payment) return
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
          sendTransaction
        )
        if (result.step === 'sync-required') {
          recoverZcashSyncRequired({ code: 'ZCASH_SYNC_REQUIRED' }, () =>
            publicSwap.feeEstimate.retry()
          )
          return
        }
        if (isDepositResult(result) && result.step === 'success') {
          if (result.txHash) {
            await rheaSwapClient.recordTransactionSubmission(state.quote.quoteHandle, result.txHash)
          }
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
      if (gas.payer !== 'station' && isPreparedSwapFeeUnaffordable(preparedTransfer)) {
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
      if (
        stationPaysGas &&
        publicSwap.walletOwnedSource &&
        state.tokenIn &&
        state.tokenOut &&
        (nearReview || preparedTransfer || stationEstimateReady)
      ) {
        const payment = buildSwapStationPayment(
          scope,
          route,
          {
            source: publicSwap.walletOwnedSource,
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
            feeRaw: nearReview?.networkFeeYocto ?? state.gasFeeAmountRaw ?? '0',
            maximumNetworkFee: nearReview ? undefined : state.stationEvmEstimate?.maximumNetworkFee,
            allowCombinedApproval: !nearReview,
            approvalMode: 'unavailable'
          }
        )
        const funded = await gas.confirm({
          ...payment,
          continue: async task => {
            if (nearReview) patch({ signingReview: null })
            if (task?.result?.kind !== 'swap') return
            navigateToSwapResult(task.result.transactionHash, undefined, task.result.transactionId)
          }
        })
        if (funded.error) patch({ preparationError: funded.error })
        return
      }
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
    } catch (error) {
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
    gasStationSupported,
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
