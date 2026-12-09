import { useState, useEffect, useRef } from 'react'
import {
  resolveEvmFeatureRuntimePolicy,
  resolveSolanaFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import type { SubmittedSwapApproval } from './use-swap-approval-continuation'
import { useQuoteReview } from '@/popup/hooks/useQuoteReview'
import { getCrossChainSendWalletAssetId } from '@/popup/services/cross-chain-send-assets'
import type { SwapApprovalProgress } from '@/popup/services/transaction-progress'
import { type TransactionGraph } from '@/core/transactions/domain'
import { createDebugRequestId } from '@/lib/logger'
import type { QuoteDepositExecutionMode } from '@/popup/services/quote-deposit-transfer-client'
import type { CombinedEvmSwapProgress } from '@/background/combined-evm-swap'
import type { SwapApprovalContinuation } from '@/background/swap-approval-continuation'
import type { PrivateBalanceTransferReview } from '@/popup/services/private-balance-transfer-review'
import type { SwapSessionBindings } from '../types'
import { omitSwapPageData, publishSwapPageFields, readSwapPageState } from '../swap-page-store'
import { useSwapSessionSetup } from './use-swap-session-setup'
import { useSwapPair } from './use-swap-pair'
import { useSwapCatalogs } from './use-swap-catalogs'
import { useSwapSourceSelection } from './use-swap-source-selection'
import { useSwapDestinationTargets } from './use-swap-destination-targets'
import { useSwapDestinationEligibility } from './use-swap-destination-eligibility'
import { useSwapLiveQuote } from './use-swap-live-quote'

export const CROSS_CHAIN_SEND_CAPABILITIES = Object.freeze({
  evm: resolveEvmFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled,
  solana: resolveSolanaFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
})

const emptySwapSearchParams = new URLSearchParams()

export function useSwapSession() {
  const setupResult = useSwapSessionSetup({
    emptySwapSearchParams
  } as unknown as SwapSessionBindings)
  const { walletSourcesScope, crossChainSend } = readSwapPageState()
  const {
    maximumRequested,
    portfolioSnapshot,
    accountNetworksReady,
    crossChainSendDraft,
    requestedSourceAssetId,
    requestedDestinationAssetId,
    requestedSendDestinationChainId,
    requestedCrossChainRecipient,
    requestedCrossChainAmount
  } = setupResult

  const pairResult = useSwapPair({
    ...setupResult
  } as unknown as SwapSessionBindings)

  const maxSelectedReady = useRef(false)
  if (!maxSelectedReady.current) {
    maxSelectedReady.current = true
    if (readSwapPageState().maxSelected !== maximumRequested) {
      publishSwapPageFields({ maxSelected: maximumRequested }, ['maxSelected'])
    }
  }

  const [approvalReviewScope, setApprovalReviewScope] = useState<string | null>(null)
  const {
    begin: beginQuoteReview,
    stage: stageQuoteReview,
    reset: resetQuoteReview,
    accept: acceptQuoteReview,
    isAccepted: isQuoteReviewAccepted,
    describe: describeQuoteReview
  } = useQuoteReview()
  const [privateBalanceTransferReview, setPrivateBalanceTransferReview] =
    useState<PrivateBalanceTransferReview | null>(null)
  const [amountFocusToken, setAmountFocusToken] = useState(0)
  const [refreshedNativeFeeScope, setRefreshedNativeFeeScope] = useState<string | null>(null)
  const [swapFeeError, setSwapFeeError] = useState<{
    quoteHandle: string
    message: string
  } | null>(null)
  const [sourceSelectorOpen, setSourceSelectorOpen] = useState(false)
  const catalogResult = useSwapCatalogs({
    ...setupResult,
    ...pairResult,
    CROSS_CHAIN_SEND_CAPABILITIES
  } as unknown as SwapSessionBindings)
  const { receiveTargetsSnapshot } = catalogResult

  const [walletSourcesTraceId] = useState(() => createDebugRequestId('swap-wallet-sources'))
  const selectedAssetRegistrationKey = useRef<string | null>(null)
  const selectedAssetRegistrationAttempts = useRef<{ key: string; count: number } | null>(null)
  const selectedAssetRegistrationTimer = useRef<number | null>(null)
  const [assetRegistrationRetry, setAssetRegistrationRetry] = useState(0)
  useEffect(
    () => () => {
      if (selectedAssetRegistrationTimer.current !== null)
        window.clearTimeout(selectedAssetRegistrationTimer.current)
    },
    []
  )
  const [receiveTargetsLoading, setReceiveTargetsLoading] = useState(true)
  const [manualPortfolioRefreshScope, setManualPortfolioRefreshScope] = useState<string | null>(
    null
  )
  const walletSourcesLoading =
    receiveTargetsLoading ||
    (walletSourcesScope !== null && manualPortfolioRefreshScope === walletSourcesScope) ||
    !portfolioSnapshot.settled ||
    !accountNetworksReady ||
    receiveTargetsSnapshot.scope !== walletSourcesScope
  const [submittedApproval, setSubmittedApproval] = useState<SubmittedSwapApproval | null>(null)
  const [combinedApprovalNetwork, setCombinedApprovalNetwork] = useState<Pick<
    SwapApprovalProgress,
    'chainId' | 'networkName'
  > | null>(null)
  const [approvalError, setApprovalError] = useState<string | null>(null)
  const [backgroundCombinedProgress, setBackgroundCombinedProgress] =
    useState<CombinedEvmSwapProgress | null>(null)
  const [approvalToRestore, setApprovalToRestore] = useState<{
    record: SwapApprovalContinuation
    graph: TransactionGraph
  } | null>(null)
  const restoredApprovalId = useRef<string | null>(null)
  const activeScopeRef = useRef<string | null | undefined>(undefined)
  const expiredPrepareRetryKey = useRef<string | null>(null)
  const initializedPrivateFundingScope = useRef<string | null>(null)
  const initializedDestinationScope = useRef<string | null>(null)
  const initializedPrivateFundingAmountScope = useRef<string | null>(null)
  const initializedPrivateTransferScope = useRef<string | null>(null)
  const initializedCrossChainSendScope = useRef<string | null>(null)
  const [hydratedCrossChainSendScope, setHydratedCrossChainSendScope] = useState<string | null>(
    null
  )
  const crossChainDraftScope = crossChainSendDraft
    ? [
        walletSourcesScope ?? 'route-pending',
        requestedSourceAssetId,
        requestedDestinationAssetId,
        requestedSendDestinationChainId,
        requestedCrossChainRecipient,
        requestedCrossChainAmount
      ].join(':')
    : null
  const crossChainDraftPending =
    crossChainDraftScope !== null && hydratedCrossChainSendScope !== crossChainDraftScope
  const { crossChainSendScopeMatches } = setupResult
  const { swap } = readSwapPageState()
  const { selectedSendDestinationChainId } = catalogResult
  const returnFromCrossChainSend = (action: 'network' | 'asset' | 'shield') => {
    if (!crossChainSend || !crossChainSendScopeMatches) return
    const { draft } = crossChainSend
    const sourceChainId = draft.sourceAssetId.split('/')[0]
    const destinationChainId =
      action === 'network'
        ? sourceChainId
        : (selectedSendDestinationChainId ?? draft.destinationChainId)
    const destinationAssetId =
      action === 'network'
        ? draft.sourceAssetId
        : swap.tokenOut
          ? getCrossChainSendWalletAssetId(swap.tokenOut)
          : draft.destinationAssetId
    crossChainSend.onReturn(
      {
        sourceAssetId: draft.sourceAssetId,
        destinationAssetId:
          destinationAssetId?.split('/')[0] === destinationChainId ? destinationAssetId : null,
        destinationChainId,
        recipient: crossChainDraftPending ? draft.recipient : swap.recipientAddress,
        amount: crossChainDraftPending ? draft.amount : swap.amountIn
      },
      action
    )
  }
  const [destinationModeSelection, setDestinationModeSelection] = useState<{
    readonly scope: string
    readonly mode: QuoteDepositExecutionMode
  } | null>(null)
  const [destinationSelectorOpen, setDestinationSelectorOpen] = useState(false)
  const sourceResult = useSwapSourceSelection({
    ...setupResult,
    ...pairResult,
    ...catalogResult,
    restoredApprovalId,
    setApprovalToRestore,
    setReceiveTargetsLoading,
    walletSourcesTraceId,
    setManualPortfolioRefreshScope,
    setDestinationModeSelection,
    walletSourcesLoading,
    selectedAssetRegistrationKey,
    selectedAssetRegistrationAttempts,
    selectedAssetRegistrationTimer,
    activeScopeRef,
    setAssetRegistrationRetry,
    assetRegistrationRetry
  } as unknown as SwapSessionBindings)

  const destinationTargetResult = useSwapDestinationTargets({
    ...setupResult,
    ...pairResult,
    ...catalogResult,
    ...sourceResult,
    destinationModeSelection,
    CROSS_CHAIN_SEND_CAPABILITIES,
    setSourceSelectorOpen,
    walletSourcesLoading,
    setPrivateBalanceTransferReview,
    activeScopeRef,
    initializedPrivateFundingScope,
    setCombinedApprovalNetwork,
    setBackgroundCombinedProgress,
    initializedPrivateFundingAmountScope,
    initializedCrossChainSendScope,
    setHydratedCrossChainSendScope,
    setSubmittedApproval,
    setApprovalError,
    resetQuoteReview
  } as unknown as SwapSessionBindings)

  const destinationEligibilityResult = useSwapDestinationEligibility({
    ...setupResult,
    ...pairResult,
    ...catalogResult,
    ...sourceResult,
    ...destinationTargetResult,
    walletSourcesLoading,
    initializedPrivateFundingScope,
    initializedPrivateTransferScope,
    crossChainDraftScope,
    initializedCrossChainSendScope,
    setHydratedCrossChainSendScope,
    CROSS_CHAIN_SEND_CAPABILITIES,
    initializedDestinationScope
  } as unknown as SwapSessionBindings)

  const liveQuoteResult = useSwapLiveQuote({
    ...setupResult,
    ...pairResult,
    ...catalogResult,
    ...sourceResult,
    ...destinationTargetResult,
    ...destinationEligibilityResult,
    initializedPrivateFundingAmountScope,
    walletSourcesLoading,
    approvalToRestore,
    restoredApprovalId,
    setDestinationModeSelection,
    setSubmittedApproval
  } as unknown as SwapSessionBindings)

  const session = {
    ...setupResult,
    ...pairResult,
    ...catalogResult,
    ...sourceResult,
    ...destinationTargetResult,
    ...destinationEligibilityResult,
    ...liveQuoteResult,
    acceptQuoteReview,
    activeScopeRef,
    amountFocusToken,
    approvalError,
    approvalReviewScope,
    approvalToRestore,
    backgroundCombinedProgress,
    beginQuoteReview,
    combinedApprovalNetwork,
    crossChainDraftPending,
    describeQuoteReview,
    destinationSelectorOpen,
    expiredPrepareRetryKey,
    initializedDestinationScope,
    isQuoteReviewAccepted,
    privateBalanceTransferReview,
    returnFromCrossChainSend,
    refreshedNativeFeeScope,
    resetQuoteReview,
    setAmountFocusToken,
    setApprovalError,
    setApprovalReviewScope,
    setBackgroundCombinedProgress,
    setCombinedApprovalNetwork,
    setDestinationModeSelection,
    setDestinationSelectorOpen,
    setPrivateBalanceTransferReview,
    setRefreshedNativeFeeScope,
    setSourceSelectorOpen,
    setSubmittedApproval,
    setSwapFeeError,
    sourceSelectorOpen,
    submittedApproval,
    swapFeeError,
    walletSourcesLoading
  }
  publishSwapPageFields({ stageQuoteReview }, ['stageQuoteReview'])
  return omitSwapPageData(session)
}
