import { ZEC_DECIMALS } from '@/config/wallet'
import { ANALYTICS_EVENTS, sendAnalyticsEvent } from '@/lib/analytics'
import { safeBig } from '@/lib/big'
import { classifyError, InsufficientBalanceError } from '@/lib/errors'
import { createDebugRequestId, logger, traceDebugStage } from '@/lib/logger'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import { parseEvmFeeSelection, type EvmFeeSelection } from '@/infrastructure/chains/evm'
import {
  getCombinedSwapFeeLimit,
  requiredRheaEvmApproval
} from '@/popup/services/rhea-evm-approval'
import { EvmWalletClientError, evmWalletClient } from '@/popup/services/evm-wallet-client'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import {
  createPrivateBalanceTransferReview,
  type PrivateBalanceTransferReview
} from '@/popup/services/private-balance-transfer-review'
import {
  createRheaSwapBinding,
  quoteDepositTransferClient,
  resolveRheaSwapDestinationIdentity,
  type PreparedQuoteDepositTransfer
} from '@/popup/services/quote-deposit-transfer-client'
import { getNativeZecIntentsSwap } from '@/popup/services/native-zec-intents-swap-client'
import { takeQuotePreview } from '@/popup/hooks/useQuoteReview'
import { nativeZecQuoteTerms, rheaQuoteTerms } from '@/popup/services/quote-review'
import { nativeZecIntentsReviewChanged } from '@/core/services/native-zec-intents-swap'
import { formatSwapReceiveSymbol } from '@/lib/swap-receive-symbol'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { getRheaSwapErrorMessage, rheaSwapClient } from '@/popup/services/rhea-swap-client'
import {
  createSwapQuoteRefreshTarget,
  getRheaSwapQuoteDeadline,
  isRheaSwapQuoteFresh
} from '@/popup/services/swap-page-model'
import {
  getSwapQuoteFailureMessage,
  isSwapQuotePriceMoved,
  isSwapQuoteTimeout,
  SWAP_QUOTE_DISPLAY_ERROR
} from '@/popup/services/swap-quote-error-message'
import { privateFundingMinimumShortfall } from '../private-funding-minimum'
import type { PendingRheaEvmAfterApproval } from '../../types'
import { readSwapPageRefs, readSwapPageState, setSwapPageState } from '../../swap-page-store'

export async function prepareSwapReview(
  input: {
    beginQuoteReview: any
    location: any
    setSwapFeeError: any
    quotePurpose: any
    privateFundingMinimumRaw: any
    zcashFundingBalance: any
    walletOwnedSource: any
    expiredPrepareRetryKey: any
    setPrivateBalanceTransferReview: any
    addRecentRecipientAddress: any
  },
  feeTierOverride?: NetworkFeeTier,
  forceQuote = false,
  evmFeeEdit?: { approval: boolean; selection: EvmFeeSelection }
) {
  const {
    beginQuoteReview,
    location,
    setSwapFeeError,
    quotePurpose,
    privateFundingMinimumRaw,
    zcashFundingBalance,
    walletOwnedSource,
    expiredPrepareRetryKey,
    setPrivateBalanceTransferReview,
    addRecentRecipientAddress
  } = input
  const page = readSwapPageState()
  const {
    shieldNativeZecSwap,
    swap,
    hasInsufficientFunds,
    nativeIntentsQuoteReady,
    nativeIntentsQuote,
    nativeIntentsRequestKey,
    nativeIntentsRequest,
    effectiveWalletId,
    effectiveAccountId,
    quoteResult,
    viewStep,
    liveQuoteRequest,
    rheaReviewScope,
    liveQuoteKey,
    publicPrivacySendRequested,
    discardPreparedQuoteTransfer,
    fundingSource,
    isPrivateFunding,
    lockedAssetFlowRequested,
    walletSourcesScope,
    feeTier,
    portfolio,
    privateTransferRequested,
    privateBalanceTransferRequested,
    crossChainSendRequested,
    networkFeeTier,
    executionSourceMode,
    isHardwareWallet,
    isLedgerWallet,
    ordinarySwapRequested,
    stageQuoteReview,
    requiresRecipientAddress,
    resolvedRecipientAddress,
    isTransferAnalyticsFlow,
    swapEventBase,
    customReviewFee
  } = page
  const scopedCustomFee = customReviewFee?.scope === rheaReviewScope ? customReviewFee : null
  const {
    combinedSwapConsent,
    pendingQuoteTransfer,
    pendingRheaSigningQuote,
    preparingReview,
    quoteRequestSequence,
    reviewAfterQuoteRefresh
  } = readSwapPageRefs()
  if (shieldNativeZecSwap && swap.isZecSource) {
    if (hasInsufficientFunds || preparingReview.current) return
    if (
      !nativeIntentsQuoteReady ||
      !nativeIntentsQuote ||
      !nativeIntentsRequestKey ||
      !nativeIntentsRequest
    ) {
      setSwapPageState({ viewStep: 'input' })
      setSwapPageState(state => ({ quoteRefreshTick: state.quoteRefreshTick + 1 }))
      return
    }
    const review = nativeIntentsQuote.review
    const key = nativeIntentsRequestKey
    preparingReview.current = true
    setSwapPageState({ isPreparingReview: true })
    try {
      const current = await getNativeZecIntentsSwap(review.quoteId)
      if (readSwapPageState().nativeIntentsRequest?.key !== key) return
      if (
        nativeZecIntentsReviewChanged({
          current,
          reviewed: review,
          walletId: effectiveWalletId,
          accountId: effectiveAccountId
        })
      )
        throw new Error('Intents Swap quote changed. Review again.')
      beginQuoteReview(nativeIntentsRequest.scope, nativeZecQuoteTerms(review))
      setSwapPageState({ viewStep: 'review' })
    } catch (error) {
      if (readSwapPageState().nativeIntentsRequest?.key !== key) return
      swap.setQuoteError(
        isSwapQuoteTimeout(error)
          ? SWAP_QUOTE_DISPLAY_ERROR
          : (getSwapQuoteFailureMessage(error) ?? classifyError(error).userMessage)
      )
      setSwapPageState({ quoteRetryable: true })
      setSwapPageState({ viewStep: 'input' })
    } finally {
      preparingReview.current = false
      setSwapPageState({ isPreparingReview: false })
    }
    return
  }
  if (hasInsufficientFunds || preparingReview.current) return
  let resultToReview = quoteResult
  const previousQuote = viewStep === 'review' ? quoteResult : null
  let newlyQuoted = false
  const requestKey = liveQuoteRequest?.key
  const { tokenIn, tokenOut } = swap
  if (rheaReviewScope && liveQuoteRequest && resultToReview && liveQuoteKey === requestKey) {
    const carriedPreview = publicPrivacySendRequested
      ? takeQuotePreview(location.pathname + location.search)
      : undefined
    beginQuoteReview(
      rheaReviewScope,
      {
        sourceAmount: liveQuoteRequest.amount,
        ...(carriedPreview ?? rheaQuoteTerms(resultToReview))
      },
      carriedPreview ? undefined : resultToReview.quoteHandle
    )
  }
  const refreshReviewQuote =
    viewStep === 'review' &&
    liveQuoteKey === requestKey &&
    (feeTierOverride !== undefined || evmFeeEdit !== undefined || forceQuote)
  if (
    !liveQuoteRequest ||
    !rheaReviewScope ||
    !requestKey ||
    !tokenIn ||
    !tokenOut ||
    ((!resultToReview || liveQuoteKey !== requestKey || !isRheaSwapQuoteFresh(resultToReview)) &&
      !refreshReviewQuote)
  ) {
    if (viewStep === 'review') {
      if (!liveQuoteRequest || !tokenIn || !tokenOut) {
        setSwapPageState({
          transferPreparationError: 'Swap inputs changed. Check the selected assets and amount.'
        })
        return
      }
      // Preserve the reviewed layout while the bound replacement quote is requested.
      reviewAfterQuoteRefresh.current = createSwapQuoteRefreshTarget(liveQuoteRequest)
      setSwapPageState({ transferPreparationError: null })
    } else {
      reviewAfterQuoteRefresh.current = createSwapQuoteRefreshTarget(liveQuoteRequest)
      setSwapPageState({ quoteResult: null })
      swap.setAmountOut('')
      setSwapPageState({ viewStep: 'input' })
    }
    setSwapPageState({ liveQuoteKey: null })
    setSwapPageState({ quoteReceivedAt: null })
    swap.setDepositAddress('')
    setSwapPageState(state => ({ quoteRefreshTick: state.quoteRefreshTick + 1 }))
    return
  }

  preparingReview.current = true
  setSwapPageState({ isPreparingReview: true })
  setSwapPageState({ transferPreparationError: null })
  setSwapFeeError(null)
  if (feeTierOverride) setSwapPageState({ networkFeeTier: feeTierOverride })
  const requestSequence = ++quoteRequestSequence.current
  const requestId = createDebugRequestId('swap-prepare')
  let failedStage = 'discard-previous-preparation'
  const measure = <T>(stage: string, operation: () => Promise<T>): Promise<T> => {
    failedStage = stage
    return traceDebugStage(requestId, stage, operation)
  }
  try {
    await measure('discard-previous-preparation', discardPreparedQuoteTransfer)
    if (requestSequence !== quoteRequestSequence.current) return
    if (forceQuote || !resultToReview || !isRheaSwapQuoteFresh(resultToReview)) {
      resultToReview = await measure('refresh-review-quote', () =>
        rheaSwapClient.quote(
          liveQuoteRequest.request,
          quotePurpose,
          (quotePurpose === 'wallet-swap' || quotePurpose === 'private-swap') && swap.isZecSource
            ? fundingSource
            : undefined
        )
      )
      newlyQuoted = true
      if (requestSequence !== quoteRequestSequence.current) {
        await rheaSwapClient.discard(resultToReview.quoteHandle).catch(() => {})
        return
      }
    }
    const result = resultToReview
    beginQuoteReview(
      rheaReviewScope,
      { ...rheaQuoteTerms(result), sourceAmount: liveQuoteRequest.amount },
      result.quoteHandle
    )
    const rejectPrivateFundingShortfall = (amountOutRaw: string) => {
      if (!isPrivateFunding) return false
      const message = privateFundingMinimumShortfall({
        minimumRaw: privateFundingMinimumRaw,
        amountOutRaw,
        symbol: formatSwapReceiveSymbol(tokenOut)
      })
      if (!message) return false
      swap.setQuoteError(message)
      if (lockedAssetFlowRequested || feeTierOverride) {
        setSwapPageState({ transferPreparationError: message })
      }
      return true
    }
    if (rejectPrivateFundingShortfall(result.minAmountOut)) return
    const consent = combinedSwapConsent.current
    const review =
      !newlyQuoted &&
      consent !== null &&
      consent.scope === walletSourcesScope &&
      consent.requestKey === requestKey &&
      consent.review.quoteHandle === result.quoteHandle
        ? consent.review
        : await measure('rhea-prepare', () => rheaSwapClient.prepare(result.quoteHandle))
    if (requestSequence !== quoteRequestSequence.current) {
      if (newlyQuoted) await rheaSwapClient.discard(result.quoteHandle).catch(() => {})
      return
    }
    if (
      review.quoteHandle !== result.quoteHandle ||
      review.recipient !== result.recipient ||
      review.amountIn !== liveQuoteRequest.amount
    ) {
      throw new Error('Swap review does not match the requested transfer.')
    }
    if (rejectPrivateFundingShortfall(review.minAmountOut)) return
    let preparedBalanceTransferReview: PrivateBalanceTransferReview | null = null
    if (swap.isZecSource) {
      if (
        review.execution.kind !== 'zcash-transfer' ||
        !review.execution.target ||
        review.execution.amountRaw !== review.amountIn
      ) {
        throw new Error('Zcash transaction amount differs from the quote. Get a new quote.')
      }

      const transferTarget = review.execution.target
      const feeQuote = await zcashWalletRuntimeClient.getFeeQuote()
      const marginalFeeZats = marginalFeeForTier(feeTier, feeQuote.standardMarginalFeeZats)

      const preparedFeeEstimate = await measure('zcash-estimate-fee', () =>
        zcashWalletRuntimeClient.estimateTransferFee({
          to: transferTarget,
          amount: swap.amountIn,
          fundingSource,
          marginalFeeZats,
          feeQuoteId: feeQuote.id,
          debugRequestId: requestId
        })
      )
      if (requestSequence !== quoteRequestSequence.current) return
      const preparedFeeZats = Number(preparedFeeEstimate.feeZats)
      if (
        !/^\d+$/.test(preparedFeeEstimate.feeZats) ||
        !Number.isSafeInteger(preparedFeeZats) ||
        preparedFeeZats <= 0 ||
        preparedFeeEstimate.feeQuote.id !== feeQuote.id ||
        preparedFeeEstimate.feeQuote.expiresAt <= Date.now() ||
        Number(preparedFeeEstimate.marginalFeeZats) !== marginalFeeZats
      )
        throw new Error('Invalid network fee estimate')
      if (
        safeBig(swap.amountIn)
          .plus(formatBaseUnitDecimalAmount(preparedFeeEstimate.feeZats, ZEC_DECIMALS))
          .gt(zcashFundingBalance.available)
      ) {
        throw new InsufficientBalanceError('ZEC')
      }
    } else {
      if (!walletOwnedSource) throw new Error('The selected source asset is unavailable')
      const destination = resolveRheaSwapDestinationIdentity(tokenOut, portfolio)
      const binding = createRheaSwapBinding({
        source: walletOwnedSource,
        destinationAssetId: destination.assetId,
        destinationChainId: destination.chainId,
        tokenIn,
        tokenOut,
        quote: result,
        review,
        ...(isPrivateFunding ||
        privateTransferRequested ||
        privateBalanceTransferRequested ||
        crossChainSendRequested
          ? { userAction: 'transfer' as const }
          : {}),
        ...(liveQuoteRequest?.confidentiality === undefined
          ? {}
          : { confidentiality: liveQuoteRequest.confidentiality })
      })
      if (privateBalanceTransferRequested) {
        preparedBalanceTransferReview = createPrivateBalanceTransferReview({
          binding,
          review,
          sourceDecimals: tokenIn.decimals,
          destinationDecimals: tokenOut.decimals
        })
      }
      let prepared: PreparedQuoteDepositTransfer | null = null
      let pendingEvmAfterApproval: PendingRheaEvmAfterApproval | null = null
      const evmFeeOptions = (approval: boolean) => {
        const selection =
          evmFeeEdit?.approval === approval
            ? evmFeeEdit.selection
            : scopedCustomFee?.approval === approval
              ? scopedCustomFee.selection
              : undefined
        return selection
          ? { feeSelection: selection }
          : { feeTier: feeTierOverride ?? networkFeeTier }
      }
      if (walletOwnedSource.family === 'bitcoin' && review.execution.kind === 'bitcoin-transfer') {
        if (!review.execution.target || review.execution.amountRaw !== review.amountIn) {
          throw new Error('Bitcoin transaction amount differs from the quote. Get a new quote.')
        }
        const depositAddress = review.execution.target
        prepared = await measure('bitcoin-prepare-deposit', () =>
          quoteDepositTransferClient.prepare({
            source: walletOwnedSource,
            depositAddress,
            amountRaw: review.amountIn,
            rheaSwapBinding: binding,
            feeTier: feeTierOverride ?? networkFeeTier
          })
        )
      } else if (
        walletOwnedSource.family === 'evm' &&
        review.execution.kind === 'evm-transaction'
      ) {
        const plan = await measure('rhea-evm-plan', () =>
          rheaSwapClient.getEvmTransactionPlan(result.quoteHandle)
        )
        const requiredApproval = await measure('evm-check-allowance', () =>
          requiredRheaEvmApproval({
            approval: plan.approval,
            chainId: walletOwnedSource.chain.chain.id,
            owner: walletOwnedSource.refundAddress,
            executionMode: executionSourceMode,
            getTokenAllowance: evmWalletClient.getTokenAllowance
          })
        )
        if (requiredApproval) {
          if (isHardwareWallet && !isLedgerWallet) {
            throw new Error('ERC-20 approval Swap routes are not yet supported with Keystone')
          }
          const approvalReview = await measure('evm-prepare-approval', () =>
            evmWalletClient.prepareContractCall(
              {
                chainId: walletOwnedSource.chain.chain.id,
                contractAddress: requiredApproval.transaction.to,
                valueRaw: requiredApproval.transaction.value,
                calldata: requiredApproval.transaction.data
              },
              {
                ...evmFeeOptions(true),
                executionMode: executionSourceMode,
                debugRequestId: requestId
              }
            )
          )
          const approvalSummary = approvalReview.review.summary
          const combinedFeeLimit =
            (ordinarySwapRequested || crossChainSendRequested) &&
            !isHardwareWallet &&
            approvalSummary.schema === 'evm.transaction.v1'
              ? getCombinedSwapFeeLimit(
                  plan.transaction,
                  approvalSummary.fields,
                  walletOwnedSource.networkFeeAsset.balance.availableRaw
                )
              : null
          const swapFeeOptions = evmFeeOptions(false)
          pendingEvmAfterApproval = {
            approval: Object.freeze({
              token: requiredApproval.transaction.to,
              spender: requiredApproval.spender,
              amountRaw: requiredApproval.amountRaw
            }),
            ...(combinedFeeLimit
              ? {
                  combined: {
                    limit: combinedFeeLimit,
                    transaction: plan.transaction,
                    binding,
                    feeSelection: parseEvmFeeSelection(
                      swapFeeOptions.feeSelection ?? swapFeeOptions.feeTier
                    )
                  }
                }
              : {})
          }
          prepared = Object.freeze({
            family: 'evm' as const,
            source: walletOwnedSource,
            review: approvalReview
          })
        } else {
          const isNativeTransfer =
            walletOwnedSource.asset.asset.kind === 'native' && plan.transaction.data === '0x'
          const evmReview = await (isNativeTransfer
            ? measure('evm-prepare-transfer', () =>
                evmWalletClient.prepareTransfer(
                  {
                    assetId: walletOwnedSource.asset.asset.id,
                    recipient: plan.transaction.to,
                    amountRaw: plan.transaction.value
                  },
                  {
                    rheaSwapBinding: binding,
                    ...evmFeeOptions(false),
                    executionMode: executionSourceMode,
                    debugRequestId: requestId
                  }
                )
              )
            : measure('evm-prepare-contract-call', () =>
                evmWalletClient.prepareContractCall(
                  {
                    chainId: walletOwnedSource.chain.chain.id,
                    contractAddress: plan.transaction.to,
                    valueRaw: plan.transaction.value,
                    calldata: plan.transaction.data
                  },
                  {
                    rheaSwapBinding: binding,
                    ...evmFeeOptions(false),
                    executionMode: executionSourceMode,
                    debugRequestId: requestId
                  }
                )
              ))
          if (!evmReview) return
          prepared = Object.freeze({
            family: 'evm' as const,
            source: walletOwnedSource,
            review: evmReview
          })
        }
      } else if (walletOwnedSource.family === 'evm' && review.execution.kind === 'evm-signature') {
        if (isHardwareWallet && !isLedgerWallet) {
          throw new Error('EVM signature Swap routes are not supported with Keystone')
        }
        const signaturePlan = await measure('rhea-evm-signature-plan', () =>
          rheaSwapClient.getEvmSignaturePlan(result.quoteHandle)
        )
        const requiredApproval = await measure('evm-check-allowance', () =>
          requiredRheaEvmApproval({
            approval: signaturePlan.approval,
            chainId: walletOwnedSource.chain.chain.id,
            owner: walletOwnedSource.refundAddress,
            executionMode: executionSourceMode,
            getTokenAllowance: evmWalletClient.getTokenAllowance
          })
        )
        if (requiredApproval) {
          const approvalReview = await measure('evm-prepare-approval', () =>
            evmWalletClient.prepareContractCall(
              {
                chainId: walletOwnedSource.chain.chain.id,
                contractAddress: requiredApproval.transaction.to,
                valueRaw: requiredApproval.transaction.value,
                calldata: requiredApproval.transaction.data
              },
              {
                ...evmFeeOptions(true),
                executionMode: executionSourceMode,
                debugRequestId: requestId
              }
            )
          )
          pendingEvmAfterApproval = {
            approval: Object.freeze({
              token: requiredApproval.transaction.to,
              spender: requiredApproval.spender,
              amountRaw: requiredApproval.amountRaw
            })
          }
          prepared = Object.freeze({
            family: 'evm' as const,
            source: walletOwnedSource,
            review: approvalReview
          })
        } else {
          const signatureReview = await measure('rhea-prepare-evm-signature', () =>
            rheaSwapClient.prepareEvmSignature(result.quoteHandle, binding, executionSourceMode)
          )
          if (requestSequence !== quoteRequestSequence.current) {
            await rheaSwapClient.cancelEvmSignature(result.quoteHandle).catch(() => {})
            return
          }
          pendingRheaSigningQuote.current = {
            kind: 'evm-signature',
            quoteHandle: result.quoteHandle
          }
          setSwapPageState({
            rheaSigningReview: { kind: 'evm-signature', review: signatureReview }
          })
        }
      } else if (
        walletOwnedSource.family === 'solana' &&
        review.execution.kind === 'solana-transaction'
      ) {
        if (isHardwareWallet && !isLedgerWallet) {
          throw new Error('Solana Swap routes are not supported with Keystone')
        }
        const solanaReview = await measure('rhea-prepare-solana', () =>
          rheaSwapClient.prepareSolanaTransaction(result.quoteHandle, binding)
        )
        if (requestSequence !== quoteRequestSequence.current) {
          await rheaSwapClient.cancelSolanaTransaction(result.quoteHandle).catch(() => {})
          return
        }
        pendingRheaSigningQuote.current = {
          kind: 'solana-transaction',
          quoteHandle: result.quoteHandle
        }
        setSwapPageState({
          rheaSigningReview: { kind: 'solana-transaction', review: solanaReview }
        })
      } else if (
        walletOwnedSource.family === 'near' &&
        review.execution.kind === 'near-transaction-batch'
      ) {
        if (isHardwareWallet && !isLedgerWallet) {
          throw new Error('NEAR Swap routes are not supported with Keystone')
        }
        const nearReview = await measure('rhea-prepare-near', () =>
          rheaSwapClient.prepareNearTransactionBatch(result.quoteHandle, binding)
        )
        if (requestSequence !== quoteRequestSequence.current) {
          await rheaSwapClient.cancelNearTransactionBatch(result.quoteHandle).catch(() => {})
          return
        }
        pendingRheaSigningQuote.current = {
          kind: 'near-transaction-batch',
          quoteHandle: result.quoteHandle
        }
        setSwapPageState({
          rheaSigningReview: { kind: 'near-transaction-batch', review: nearReview }
        })
      } else {
        throw new Error('The source wallet does not support this swap route.')
      }
      if (requestSequence !== quoteRequestSequence.current) {
        if (prepared) await quoteDepositTransferClient.reject(prepared).catch(() => {})
        return
      }
      if (prepared) {
        pendingQuoteTransfer.current = prepared
        setSwapPageState({
          preparedQuoteTransfer: prepared,
          pendingRheaEvmAfterApproval: pendingEvmAfterApproval
        })
        if (
          prepared.family === 'evm' &&
          evmFeeEdit?.approval === Boolean(pendingEvmAfterApproval)
        ) {
          const { approval, selection } = evmFeeEdit
          if (selection.kind === 'tier') {
            setSwapPageState({ customReviewFee: null })
            setSwapPageState({ networkFeeTier: selection.tier })
          } else {
            setSwapPageState({ customReviewFee: { scope: rheaReviewScope, approval, selection } })
          }
        }
      }
    }
    if (!isRheaSwapQuoteFresh(result)) throw new Error('Swap quote expired. Refresh it.')
    if (newlyQuoted) {
      setSwapPageState({
        quoteResult: result,
        liveQuoteKey: requestKey,
        quoteReceivedAt: result.receivedAt
      })
      if (previousQuote && previousQuote.quoteHandle !== result.quoteHandle) {
        void rheaSwapClient.discard(previousQuote.quoteHandle).catch(() => {})
      }
    }
    swap.setAmountOut(formatBaseUnitDecimalAmount(review.estimatedOut, tokenOut.decimals))
    stageQuoteReview(rheaReviewScope, {
      id: JSON.stringify([review.quoteHandle, review.executionId]),
      quoteHandle: review.quoteHandle,
      terms: { ...rheaQuoteTerms(review), sourceAmount: review.amountIn },
      expiresAt: getRheaSwapQuoteDeadline(result)
    })
    setSwapPageState({ rheaReview: review })
    expiredPrepareRetryKey.current = null
    setPrivateBalanceTransferReview(preparedBalanceTransferReview)
    swap.setDepositAddress(
      review.execution.kind === 'zcash-transfer' ||
        review.execution.kind === 'bitcoin-transfer' ||
        review.execution.kind === 'evm-transaction'
        ? (review.execution.target ?? '')
        : ''
    )

    if (requiresRecipientAddress && resolvedRecipientAddress) {
      addRecentRecipientAddress(tokenOut.blockchain, resolvedRecipientAddress)
    }
    if (!isTransferAnalyticsFlow) {
      sendAnalyticsEvent(ANALYTICS_EVENTS.SWAP_QUOTED, {
        ...swapEventBase()
      })
    }
    setSwapPageState({ viewStep: 'review' })
  } catch (error) {
    if (requestSequence === quoteRequestSequence.current) {
      if (newlyQuoted && resultToReview)
        await rheaSwapClient.discard(resultToReview.quoteHandle).catch(() => {})
      logger.warn(
        `[Swap] Preparation failed (stage=${failedStage}, category=${error instanceof Error ? error.name : 'UnknownError'})`
      )
      await discardPreparedQuoteTransfer()
      if (requestSequence !== quoteRequestSequence.current) return
      if (
        failedStage === 'rhea-prepare' &&
        (isSwapQuotePriceMoved(error) ||
          /quote.{0,32}expir|expir.{0,32}quote/i.test(error instanceof Error ? error.message : ''))
      ) {
        const priceMoved = isSwapQuotePriceMoved(error)
        const retry = expiredPrepareRetryKey.current !== requestKey
        expiredPrepareRetryKey.current = requestKey ?? null
        reviewAfterQuoteRefresh.current = retry
          ? createSwapQuoteRefreshTarget(liveQuoteRequest)
          : null
        if (viewStep !== 'review') {
          setSwapPageState({ viewStep: 'input' })
          setSwapPageState({ quoteResult: null })
          setSwapPageState({ rheaReview: null })
          swap.setAmountOut('')
        }
        setSwapPageState({ liveQuoteKey: null })
        setSwapPageState({ quoteReceivedAt: null })
        swap.setDepositAddress('')
        if (retry) setSwapPageState(state => ({ quoteRefreshTick: state.quoteRefreshTick + 1 }))
        else {
          const message = priceMoved
            ? getRheaSwapErrorMessage(error)
            : 'Swap quote expired. Refresh it and try again.'
          if (viewStep === 'review') setSwapPageState({ transferPreparationError: message })
          else swap.setQuoteError(message)
          setSwapPageState({ quoteRetryable: true })
        }
        return
      }
      if (isPrivateFunding) {
        setSwapPageState({ isPrivateFundingSubmitting: false })
      }
      const message = getRheaSwapErrorMessage(error)
      if (
        ordinarySwapRequested &&
        executionSourceMode === 'main' &&
        viewStep === 'input' &&
        failedStage === 'evm-prepare-contract-call' &&
        error instanceof EvmWalletClientError &&
        error.code === 'insufficient-funds' &&
        error.shortfallRaw &&
        !newlyQuoted &&
        resultToReview
      ) {
        setSwapFeeError({ quoteHandle: resultToReview.quoteHandle, message })
        return
      }
      if (viewStep === 'review' || lockedAssetFlowRequested || feeTierOverride)
        setSwapPageState({ transferPreparationError: message })
      else {
        setSwapPageState({ quoteResult: null })
        setSwapPageState({ liveQuoteKey: null })
        setSwapPageState({ quoteReceivedAt: null })
        swap.setAmountOut('')
        swap.setQuoteError(message)
        setSwapPageState({ quoteRetryable: classifyError(error).retryable })
      }
    }
    if (feeTierOverride || evmFeeEdit) throw new Error(getRheaSwapErrorMessage(error))
  } finally {
    preparingReview.current = false
    setSwapPageState({ isPreparingReview: false })
  }
}
