import { useCallback, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  isRheaSwapQuoteFresh,
  getRheaSwapQuoteDeadline
} from '@/services/swap/rhea/rhea-swap-quote-validity'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { getChainFromAssetId } from '@/lib/format'
import { useNavigate } from '@/popup/provider/Router'
import { useTransaction } from '@/popup/hooks/useTransaction'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import {
  quoteDepositTransferClient,
  submitZcashQuoteDeposit
} from '@/services/swap/quote-deposit-transfer-client'
import { confirmWalletReview } from '@/services/swap/rhea/rhea-review'
import {
  rheaSwapClient,
  getSwapSubmissionErrorMessage
} from '@/services/swap/rhea/rhea-swap-client'
import {
  getNativeZecIntentsSwap,
  type NativeZecIntentsSwapReview
} from '@/services/swap/intents/native-zec-intents-swap-client'
import { sameNativeZecQuoteBinding } from '@/services/swap/intents/native-zec-intents-swap'
import { selectDepositFee, resolveReviewedPayment } from '@/core/zcash/fee-policy'
import { confidentialFundingClient } from '@/services/confidential/confidential-funding-client'
import { canOpenShieldActivity } from '@/services/confidential/shield-transfer'
import {
  runWalletConfirm,
  usesWalletSigning,
  handoffWalletConfirm
} from '@/services/hardware/wallet-signing'
import { swapApprovalContinuationClient } from '@/services/swap/swap-approval-continuation-client'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain/network-fee-tier'
import { ZEC_DECIMALS } from '@/config/wallet'
import { previewFeeZats } from '@/core/zcash/fee-policy'
import {
  isPreparedSwapFeeUnaffordable,
  resolveSwapResultReturnPaths,
  resolveSwapReviewAction
} from '@/services/swap/swap-page-model'
import {
  nearGasStationPreviewFundingAmount,
  nearGasStationReviewDraft
} from '@/popup/pages/gas-station/gas-panel'
import { parseShieldSwapZecSourceParam } from '@/services/confidential/shield-swap-zec-sources'
import { finishQuoteDepositSubmission } from '@/popup/pages/swap/utils/quote-deposit-hardware'
import { useGasStationPayment } from '@/popup/pages/gas-station/gas-panel'
import { createRheaSwapBinding } from '@/services/swap/quote-deposit-transfer-client'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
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
  const { sendTransaction } = useTransaction()
  const setResult = useTransactionResultStore(state => state.setResult)
  const patch = useSwapPageStore(state => state.patch)
  const submitting = useRef(false)
  const feeTier = useSettingsStore(state => state.feeTier) ?? DEFAULT_NETWORK_FEE_TIER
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
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  const [params] = useSearchParams()
  const portfolio = usePortfolioSnapshot(walletId, accountId).model
  const gasStationSupported = useSwapPageStore(state => state.gasStationSupported)

  const navigateToSwapResult = useCallback(
    (txHash?: string, originChain?: string, activityTransactionId?: string) => {
      const state = useSwapPageStore.getState()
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
          activityTransactionId,
          sourceExecutionMode: sourceMode
        },
        resultReturnPath
      )
      navigate('/transaction-result', { replace: true })
    },
    [accountId, navigate, params, setResult, walletId]
  )

  const confirm = useCallback(async () => {
    if (await handoffWalletConfirm(hostedSigning)) return
    if (submitting.current) return
    const state = useSwapPageStore.getState()
    if (state.viewStep !== 'review' || state.preparing || state.sending) return
    if (state.quoteAcceptanceLabel) return
    submitting.current = true
    patch({ sending: true, preparationError: null })
    try {
      if (state.domain === 'shield' && state.privatePath === 'confidential') {
        if (
          state.gasStationSupported &&
          gas.payer === 'station' &&
          state.confidentialStationPayment
        ) {
          const payment = state.confidentialStationPayment
          const intentKey = JSON.stringify(payment.request)
          const feeKey = `${intentKey}:${payment.feeRaw}`
          const funded = await gas.confirm({
            feeKey,
            draft:
              payment.family === 'near'
                ? nearGasStationReviewDraft({
                    intentKey,
                    sourceAddress: payment.sourceAddress,
                    nativeBalance: payment.nativeBalanceRaw,
                    nativePrincipal: payment.nativePrincipal,
                    maximumNetworkFee: payment.feeRaw,
                    storageReserve: payment.storageReserveRaw,
                    attachedDeposits: payment.attachedDepositsRaw,
                    scope: JSON.stringify([
                      currentNetwork,
                      walletId,
                      accountId,
                      payment.chainId,
                      payment.sourceAddress
                    ]),
                    chainId: payment.chainId,
                    feeKey
                  })
                : {
                    intentKey,
                    sourceAddress: payment.sourceAddress,
                    nativeBalance: payment.nativeBalanceRaw,
                    nativePrincipal: payment.nativePrincipal,
                    maximumNetworkFee: payment.feeRaw,
                    l1FeeWei: payment.l1FeeWei,
                    scope: JSON.stringify([
                      currentNetwork,
                      walletId,
                      accountId,
                      payment.chainId,
                      payment.sourceAddress
                    ]),
                    chainId: payment.chainId,
                    feeKey
                  },
            describeError: cause => getSwapSubmissionErrorMessage(cause),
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
          if (funded && 'error' in funded && funded.error) {
            patch({ preparationError: funded.error })
          }
          return
        }
        const confidentialReview = state.confidentialReview
        if (!confidentialReview) return
        if (
          confidentialReview.keyDomainId &&
          (confidentialReview.keyDomainId !== walletId ||
            confidentialReview.accountId !== accountId)
        ) {
          throw new Error('Swap review changed. Try again.')
        }
        const plan = await runWalletConfirm(hostedSigning, () =>
          confidentialFundingClient.confirm(
            confidentialReview.planId,
            confidentialReview.payloadFingerprint
          )
        )
        if (canOpenShieldActivity(plan)) {
          patch({ confidentialActivityId: plan.transactionId, viewStep: 'progress' })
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
        const selectedFee = selectDepositFee(privateSwap.feeEstimate, feeTier)
        let estimate
        try {
          estimate = await privateSwap.estimateDeposit(feeTier, nativeReview.depositAddress)
        } catch (error) {
          if (recoverZcashSyncRequired(error, () => privateSwap.feeEstimate.retry())) return
          throw error
        }
        const payment = resolveReviewedPayment(selectedFee, selectedFee, estimate)
        if (!payment) {
          privateSwap.feeEstimate.retry()
          return
        }
        const networkFee =
          selectedFee.feeZats === null
            ? formatBaseUnitDecimalAmount(
                String(previewFeeZats(feeTier, privateSwap.feeEstimate.feeByTier[feeTier])),
                ZEC_DECIMALS
              )
            : formatBaseUnitDecimalAmount(String(selectedFee.feeZats), ZEC_DECIMALS)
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
            ...payment,
            feeTier,
            fee: networkFee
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

      if (state.signingReview) {
        if (
          publicSwap?.walletOwnedSource?.family === 'near' &&
          gasStationSupported &&
          gas.payer === 'station' &&
          (state.signingReview.kind === 'batch' || state.signingReview.kind === 'exchange') &&
          state.quote &&
          state.review &&
          state.tokenIn &&
          state.tokenOut
        ) {
          const source = publicSwap.walletOwnedSource
          const nearReview = state.signingReview
          const feeKey = `${state.quote.quoteHandle}:${nearReview.review.networkFeeYocto}`
          const binding = createRheaSwapBinding({
            source,
            portfolio,
            purpose: publicSwap.purpose,
            tokenIn: state.tokenIn,
            tokenOut: state.tokenOut,
            quote: state.quote,
            review: state.review,
            confidentiality: publicSwap.liveQuoteRequest?.request.confidentiality
          })
          const funded = await gas.confirm({
            feeKey,
            draft: nearGasStationReviewDraft({
              intentKey: state.quote.quoteHandle,
              sourceAddress: source.refundAddress,
              nativeBalance: source.networkFeeAsset.balance.availableRaw,
              nativePrincipal:
                source.asset.asset.kind === 'native' ? (state.review.amountIn ?? '0') : '0',
              maximumNetworkFee: nearReview.review.networkFeeYocto,
              storageReserve: nearReview.review.storageReserveYocto,
              attachedDeposits: nearReview.review.attachedDepositsYocto,
              scope: JSON.stringify([
                currentNetwork,
                walletId,
                accountId,
                source.chain.chain.id,
                source.refundAddress
              ]),
              chainId: source.chain.chain.id,
              feeKey
            }),
            describeError: cause => getSwapSubmissionErrorMessage(cause),
            expiresAt: getRheaSwapQuoteDeadline(state.quote),
            continuation: {
              kind: 'swap',
              quoteHandle: state.quote.quoteHandle,
              binding,
              executionMode: publicSwap.sourceMode,
              allowCombinedApproval: false,
              approvalMode: 'unavailable',
              sourceChainId: source.chain.chain.id,
              sourceAssetId: source.asset.asset.id,
              sourceAddress: source.refundAddress,
              sourceAssetKind: source.asset.asset.kind === 'native' ? 'native' : 'token',
              nativeBalanceRaw: source.networkFeeAsset.balance.availableRaw,
              amountIn: state.amountIn,
              destinationAssetId: binding.destination.assetId,
              recipientAddress: state.recipientAddress || state.quote.recipient,
              destinationMode: publicSwap.sourceMode,
              customRecipient: false,
              ...(publicSwap.liveQuoteRequest?.key
                ? { quoteRequestKey: publicSwap.liveQuoteRequest.key }
                : {})
            },
            activity: {
              kind: 'swap',
              senderAddress: source.refundAddress,
              recipientAddress: state.recipientAddress || state.quote.recipient,
              recipientChainId: source.chain.chain.id,
              assetId: source.asset.asset.id,
              amountRaw: state.review.amountIn,
              feeAssetId: source.networkFeeAsset.asset.id,
              feeLimitRaw:
                nearGasStationPreviewFundingAmount({
                  nativeBalance: source.networkFeeAsset.balance.availableRaw,
                  nativePrincipal:
                    source.asset.asset.kind === 'native' ? (state.review.amountIn ?? '0') : '0',
                  maximumNetworkFee: nearReview.review.networkFeeYocto,
                  storageReserve: nearReview.review.storageReserveYocto,
                  attachedDeposits: nearReview.review.attachedDepositsYocto
                }) ?? nearReview.review.networkFeeYocto
            },
            continue: async task => {
              patch({ signingReview: null })
              if (task?.result?.kind !== 'swap') return
              navigateToSwapResult(
                task.result.transactionHash,
                undefined,
                task.result.transactionId
              )
            }
          })
          if (funded && 'error' in funded && funded.error) {
            patch({ preparationError: funded.error })
          }
          return
        }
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
        publicSwap.refundAddress !== state.refundAddress ||
        publicSwap.recipientAddress !== state.recipientAddress
      ) {
        await review.reviewPublic()
        return
      }
      if (!isRheaSwapQuoteFresh(state.quote)) {
        await review.reviewPublic()
        return
      }
      if (gas.payer !== state.gasPayer && state.gasStationSupported) {
        await review.reviewPublic()
        return
      }

      if (publicSwap.swap.isZecSource) {
        if (!publicSwap.zcashSource || !publicSwap.fundingSource) return
        const selectedFee = selectDepositFee(publicSwap.feeEstimate, feeTier)
        let estimate
        try {
          estimate = await publicSwap.estimateDeposit(feeTier)
        } catch (error) {
          if (recoverZcashSyncRequired(error, () => publicSwap.feeEstimate.retry())) return
          throw error
        }
        const payment = resolveReviewedPayment(selectedFee, selectedFee, estimate)
        if (!payment) {
          publicSwap.feeEstimate.retry()
          return
        }
        const amount = formatBaseUnitDecimalAmount(state.review.amountIn, ZEC_DECIMALS)
        const result = await submitZcashQuoteDeposit(
          {
            network: currentNetwork,
            walletId: walletId!,
            accountId: accountId!,
            account: activeAccount
          },
          {
            to: state.depositAddress,
            amount,
            from: publicSwap.zcashSource.address,
            fromType: publicSwap.fundingSource,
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
                selectedFee.feeZats ??
                  previewFeeZats(feeTier, publicSwap.feeEstimate.feeByTier[feeTier])
              ),
              ZEC_DECIMALS
            )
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
      if (reviewAction === 'unavailable') {
        await review.reviewPublic()
        return
      }
      if (gas.payer !== 'station' && isPreparedSwapFeeUnaffordable(preparedTransfer)) {
        return
      }
      const pendingApproval = state.pendingApproval
      if (
        gasStationSupported &&
        gas.payer === 'station' &&
        publicSwap.walletOwnedSource &&
        state.quote &&
        state.review &&
        state.tokenIn &&
        state.tokenOut &&
        (preparedTransfer || stationEstimateReady)
      ) {
        const source = publicSwap.walletOwnedSource
        const feeKey = `${state.quote.quoteHandle}:${state.gasFeeAmountRaw ?? '0'}`
        const binding = createRheaSwapBinding({
          source,
          portfolio,
          purpose: publicSwap.purpose,
          tokenIn: state.tokenIn,
          tokenOut: state.tokenOut,
          quote: state.quote,
          review: state.review,
          confidentiality: publicSwap.liveQuoteRequest?.request.confidentiality
        })
        const funded = await gas.confirm({
          feeKey,
          draft: {
            intentKey: state.quote.quoteHandle,
            sourceAddress: source.refundAddress,
            nativeBalance: source.networkFeeAsset.balance.availableRaw,
            nativePrincipal: source.asset.asset.kind === 'native' ? state.review.amountIn : '0',
            maximumNetworkFee:
              state.stationEvmEstimate?.maximumNetworkFee ?? state.gasFeeAmountRaw ?? '0',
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
            executionMode: publicSwap.sourceMode,
            allowCombinedApproval: true,
            approvalMode: 'unavailable',
            sourceChainId: source.chain.chain.id,
            sourceAssetId: source.asset.asset.id,
            sourceAddress: source.refundAddress,
            sourceAssetKind: source.asset.asset.kind === 'native' ? 'native' : 'token',
            nativeBalanceRaw: source.networkFeeAsset.balance.availableRaw,
            amountIn: state.amountIn,
            destinationAssetId: binding.destination.assetId,
            recipientAddress: state.recipientAddress || state.quote.recipient,
            destinationMode: publicSwap.sourceMode,
            customRecipient: false,
            ...(publicSwap.liveQuoteRequest?.key
              ? { quoteRequestKey: publicSwap.liveQuoteRequest.key }
              : {})
          },
          activity: {
            kind: 'swap',
            senderAddress: source.refundAddress,
            recipientAddress: state.recipientAddress || state.quote.recipient,
            recipientChainId: source.chain.chain.id,
            assetId: source.asset.asset.id,
            amountRaw: state.review.amountIn,
            feeAssetId: source.networkFeeAsset.asset.id,
            feeLimitRaw: state.stationEvmEstimate?.maximumNetworkFee ?? state.gasFeeAmountRaw ?? '0'
          },
          continue: async task => {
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
      if (pendingApproval?.combined && preparedTransfer.family === 'evm') {
        const { graph, review: evmReview } = preparedTransfer.review
        const input = {
          approvalId: graph.root.id,
          approvalFingerprint: evmReview.payloadFingerprint.digestHex,
          binding: pendingApproval.combined.binding,
          executionMode: publicSwap.sourceMode,
          feeBudgetWei: (
            pendingApproval.combined.limit.approvalFeeWei +
            pendingApproval.combined.limit.swapFeeWei
          ).toString(),
          feeSelection: pendingApproval.combined.feeSelection
        }
        const progress = await swapApprovalContinuationClient.startCombined(input)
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
        sourceMode: publicSwap.sourceMode,
        destinationMode: publicSwap.sourceMode,
        customRecipient: false,
        quoteHandle: state.quote?.quoteHandle,
        quoteRequestKey: publicSwap.liveQuoteRequest?.key,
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
      const submission = finished.submission
      const result = submission.value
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
            executionMode: publicSwap.sourceMode,
            ...pendingApproval.approval
          },
          pendingApproval: null,
          viewStep: 'approval-pending'
        })
        return
      }
      if (!('graph' in result) || !result.graph) {
        throw new Error('This swap route is not ready for confirmation.')
      }
      const origin = result.graph.segments.filter(segment => segment.role === 'origin').at(-1)
      navigateToSwapResult(origin?.evidence?.transactionHash, undefined, result.graph.root.id)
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
      patch({ sending: false })
    }
  }, [
    feeTier,
    gas,
    gasStationSupported,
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
    walletId
  ])

  return { confirm, navigateToSwapResult }
}
