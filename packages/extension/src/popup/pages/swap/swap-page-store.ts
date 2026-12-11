import type { RefObject } from 'react'
import { create } from 'zustand'
import type { TrackOptions } from '@/lib/analytics'
import type {
  RheaSwapEvmCallView,
  RheaSwapQuoteView,
  RheaSwapReviewView
} from '@/services/swap/providers/rhea'
import { DEFAULT_NETWORK_FEE_TIER, type NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { QuoteReviewCandidate } from '@/popup/pages/swap/model/quote-review'
import type { CombinedSwapFeeLimit } from '@/popup/pages/swap/model/rhea-evm-approval'
import type { SwapQuoteRefreshTarget } from '@/popup/pages/swap/model/page-model'
import type { AdditionalReceiveTargetView } from '@/popup/services/receive-targets-client'
import type {
  NativeZecNearIntentsSwapReview,
  PrepareNativeZecNearIntentsSwapInput
} from '@/popup/pages/swap/client/native-zec-swap-client'
import type { PreparedQuoteDepositTransfer } from '@/popup/pages/swap/model/quote-deposit-transfer-client'
import type { buildLiveSwapQuoteRequest } from '@/popup/pages/swap/model/page-model'
import type { SwapQuoteProviderId } from '@/services/swap/types'
import type {
  PendingRheaEvmAfterApproval,
  PendingRheaSigningReview,
  SwapSessionBindings,
  SwapViewStep
} from './types'

export type SwapPageSnapshot = Record<string, any>

type CustomReviewFee = {
  scope: string
  approval: boolean
  selection: EvmFeeSelection
} | null

type SessionSharedSource = Pick<
  SwapSessionBindings,
  | 'crossChainSend'
  | 'crossChainSendRequested'
  | 'currentNetwork'
  | 'destinationMode'
  | 'effectiveAccountId'
  | 'effectiveWalletId'
  | 'executionSourceMode'
  | 'feeTier'
  | 'fundingSource'
  | 'isLedgerWallet'
  | 'isPrivateFunding'
  | 'isTransferAnalyticsFlow'
  | 'lockedAssetFlowRequested'
  | 'mainWalletOwnedSource'
  | 'nativeConfidentialDestinations'
  | 'nativeNearIntentsCatalog'
  | 'nativeNearIntentsManagedAssets'
  | 'ordinarySwapRequested'
  | 'portfolio'
  | 'privateFundingRequestId'
  | 'privateTransferRequested'
  | 'publicPrivacySendRequested'
  | 'requiresRecipientAddress'
  | 'resolvedRecipientAddress'
  | 'shieldNativeZecSwap'
  | 'swap'
  | 'walletSourcesScope'
>

type NullableUnlessBoolean<T> = {
  [K in keyof T]: T[K] extends boolean ? T[K] : T[K] | null
}

type NativeNearIntentsRequest = {
  readonly scope: string
  readonly key: string
  readonly input: PrepareNativeZecNearIntentsSwapInput
}

interface SwapPagePublishedData extends NullableUnlessBoolean<SessionSharedSource> {
  autoReviewStartedScope: RefObject<string | null>
  combinedSwapConsent: RefObject<{
    readonly scope: string
    readonly requestKey: string
    readonly review: RheaSwapReviewView
    readonly feeLimit: CombinedSwapFeeLimit
    readonly transaction: RheaSwapEvmCallView
    readonly owner: string
  } | null>
  lastRequestedQuoteKey: RefObject<string | null>
  pendingQuoteTransfer: RefObject<PreparedQuoteDepositTransfer | null>
  pendingRheaSigningQuote: RefObject<Readonly<{
    kind: PendingRheaSigningReview['kind']
    quoteHandle: string
  }> | null>
  preparingReview: RefObject<boolean>
  quoteRequestSequence: RefObject<number>
  reviewAfterQuoteRefresh: RefObject<SwapQuoteRefreshTarget | null>
  autoReviewRequested: boolean
  discardPreparedQuoteTransfer: (() => Promise<void>) | null
  hasInsufficientFunds: boolean
  isHardwareWallet: boolean
  liveQuoteRequest: ReturnType<typeof buildLiveSwapQuoteRequest>
  privateBalanceTransferRequested: boolean
  stageQuoteReview: ((scope: string, candidate: QuoteReviewCandidate) => boolean) | null
  swapEventBase: (() => TrackOptions) | null
  walletDestinationTarget: AdditionalReceiveTargetView | null
  handleNativeNearIntentsQuoteExpiry: (() => void) | null
  nativeNearIntentsQuote: {
    readonly key: string
    readonly review: NativeZecNearIntentsSwapReview
  } | null
  nativeNearIntentsQuoteReady: boolean
  /** Review and execution use the native ZEC Near Intents quote instead of RHEA. */
  nativeNearIntentsRoute: boolean
  nativeNearIntentsRequest: NativeNearIntentsRequest | null
  nativeNearIntentsRequestKey: string | null
  nativeNearIntentsSubmittingQuoteId: RefObject<string | null>
  reviewLiveQuote:
    | ((
        feeTierOverride?: NetworkFeeTier,
        forceQuote?: boolean,
        evmFeeEdit?: { approval: boolean; selection: EvmFeeSelection }
      ) => Promise<void>)
    | null
  rheaReviewScope: string | null
}

interface SwapPageData extends SwapPagePublishedData {
  viewStep: SwapViewStep
  quoteResult: RheaSwapQuoteView | null
  swapQuoteProvider: SwapQuoteProviderId | null
  rheaReview: RheaSwapReviewView | null
  liveQuoteKey: string | null
  quoteRefreshTick: number
  isPreparingReview: boolean
  isSending: boolean
  isPrivateFundingSubmitting: boolean
  quoteRetryable: boolean
  networkFeeTier: NetworkFeeTier
  maxSelected: boolean
  preparedQuoteTransfer: PreparedQuoteDepositTransfer | null
  rheaSigningReview: PendingRheaSigningReview | null
  pendingRheaEvmAfterApproval: PendingRheaEvmAfterApproval | null
  transferPreparationError: string | null
  quoteReceivedAt: number | null
  customReviewFee: CustomReviewFee
}

export type SwapPageUpdate =
  | Partial<SwapPageData>
  | ((state: SwapPageData) => Partial<SwapPageData>)

interface SwapPageState extends SwapPageData {
  set: (update: SwapPageUpdate) => void
}

const swapPageRefs = {
  autoReviewStartedScope: { current: null as string | null },
  combinedSwapConsent: {
    current: null as {
      readonly scope: string
      readonly requestKey: string
      readonly review: RheaSwapReviewView
      readonly feeLimit: CombinedSwapFeeLimit
      readonly transaction: RheaSwapEvmCallView
      readonly owner: string
    } | null
  },
  lastRequestedQuoteKey: { current: null as string | null },
  nativeNearIntentsSubmittingQuoteId: { current: null as string | null },
  pendingQuoteTransfer: { current: null as PreparedQuoteDepositTransfer | null },
  pendingRheaSigningQuote: {
    current: null as Readonly<{
      kind: PendingRheaSigningReview['kind']
      quoteHandle: string
    }> | null
  },
  preparingReview: { current: false },
  quoteRequestSequence: { current: 0 },
  reviewAfterQuoteRefresh: { current: null as SwapQuoteRefreshTarget | null }
}

function resetSwapPageRefs() {
  swapPageRefs.autoReviewStartedScope.current = null
  swapPageRefs.combinedSwapConsent.current = null
  swapPageRefs.lastRequestedQuoteKey.current = null
  swapPageRefs.nativeNearIntentsSubmittingQuoteId.current = null
  swapPageRefs.pendingQuoteTransfer.current = null
  swapPageRefs.pendingRheaSigningQuote.current = null
  swapPageRefs.preparingReview.current = false
  swapPageRefs.quoteRequestSequence.current = 0
  swapPageRefs.reviewAfterQuoteRefresh.current = null
}

const initialSwapPageData: SwapPageData = {
  viewStep: 'input',
  quoteResult: null,
  swapQuoteProvider: null,
  rheaReview: null,
  liveQuoteKey: null,
  quoteRefreshTick: 0,
  isPreparingReview: false,
  isSending: false,
  isPrivateFundingSubmitting: false,
  quoteRetryable: false,
  networkFeeTier: DEFAULT_NETWORK_FEE_TIER,
  maxSelected: false,
  preparedQuoteTransfer: null,
  rheaSigningReview: null,
  pendingRheaEvmAfterApproval: null,
  transferPreparationError: null,
  quoteReceivedAt: null,
  customReviewFee: null,
  crossChainSend: null,
  autoReviewRequested: false,
  autoReviewStartedScope: swapPageRefs.autoReviewStartedScope,
  combinedSwapConsent: swapPageRefs.combinedSwapConsent,
  crossChainSendRequested: false,
  currentNetwork: null,
  destinationMode: null,
  discardPreparedQuoteTransfer: null,
  effectiveAccountId: null,
  effectiveWalletId: null,
  executionSourceMode: null,
  feeTier: null,
  fundingSource: null,
  hasInsufficientFunds: false,
  isHardwareWallet: false,
  isLedgerWallet: false,
  isPrivateFunding: false,
  isTransferAnalyticsFlow: false,
  lastRequestedQuoteKey: swapPageRefs.lastRequestedQuoteKey,
  liveQuoteRequest: null,
  lockedAssetFlowRequested: false,
  mainWalletOwnedSource: null,
  nativeConfidentialDestinations: null,
  nativeNearIntentsCatalog: [],
  nativeNearIntentsManagedAssets: null,
  ordinarySwapRequested: false,
  pendingQuoteTransfer: swapPageRefs.pendingQuoteTransfer,
  pendingRheaSigningQuote: swapPageRefs.pendingRheaSigningQuote,
  portfolio: null,
  preparingReview: swapPageRefs.preparingReview,
  privateBalanceTransferRequested: false,
  privateFundingRequestId: null,
  privateTransferRequested: false,
  publicPrivacySendRequested: false,
  quoteRequestSequence: swapPageRefs.quoteRequestSequence,
  requiresRecipientAddress: false,
  resolvedRecipientAddress: null,
  reviewAfterQuoteRefresh: swapPageRefs.reviewAfterQuoteRefresh,
  shieldNativeZecSwap: false,
  stageQuoteReview: null,
  swap: null,
  swapEventBase: null,
  walletDestinationTarget: null,
  walletSourcesScope: null,
  handleNativeNearIntentsQuoteExpiry: null,
  nativeNearIntentsQuote: null,
  nativeNearIntentsQuoteReady: false,
  nativeNearIntentsRoute: false,
  nativeNearIntentsRequest: null,
  nativeNearIntentsRequestKey: null,
  nativeNearIntentsSubmittingQuoteId: swapPageRefs.nativeNearIntentsSubmittingQuoteId,
  reviewLiveQuote: null,
  rheaReviewScope: null
}

export function setSwapPageState(update: SwapPageUpdate) {
  useSwapPageStore.setState(state => {
    const partial = typeof update === 'function' ? update(state) : update
    for (const key of Object.keys(partial) as (keyof SwapPageData)[]) {
      if (!Object.is(partial[key], state[key])) return partial
    }
    return state
  })
}

export const useSwapPageStore = create<SwapPageState>(() => ({
  ...initialSwapPageData,
  set: setSwapPageState
}))

export function resetSwapPageStore() {
  resetSwapPageRefs()
  const state = useSwapPageStore.getState()
  useSwapPageStore.setState({ ...initialSwapPageData, set: state.set }, true)
}

export function readSwapPageState(): SwapPageSnapshot {
  return useSwapPageStore.getState()
}

export function readSwapPageRefs() {
  const state = useSwapPageStore.getState()
  return {
    autoReviewStartedScope: state.autoReviewStartedScope,
    combinedSwapConsent: state.combinedSwapConsent,
    lastRequestedQuoteKey: state.lastRequestedQuoteKey,
    nativeNearIntentsSubmittingQuoteId: state.nativeNearIntentsSubmittingQuoteId,
    pendingQuoteTransfer: state.pendingQuoteTransfer,
    pendingRheaSigningQuote: state.pendingRheaSigningQuote,
    preparingReview: state.preparingReview,
    quoteRequestSequence: state.quoteRequestSequence,
    reviewAfterQuoteRefresh: state.reviewAfterQuoteRefresh
  }
}

// Copy shared fields onto the current snapshot so later hooks can read them from
// getState() in this render. Keeping the same snapshot avoids another render.
// setSwapPageState replaces the snapshot and re-renders the page.
export function publishSwapPageFields(source: SwapPageSnapshot, keys: readonly string[]) {
  const state = useSwapPageStore.getState() as SwapPageSnapshot
  for (const key of keys) {
    if (!Object.is(state[key], source[key])) state[key] = source[key]
  }
}

export function readSwapInput(exclusive: SwapPageSnapshot): SwapPageSnapshot {
  return { ...exclusive, ...readSwapPageState() }
}

const swapPageDataKeys = new Set(Object.keys(initialSwapPageData))

export function omitSwapPageData(source: SwapPageSnapshot): SwapPageSnapshot {
  const rest: SwapPageSnapshot = {}
  for (const key of Object.keys(source)) {
    if (!swapPageDataKeys.has(key)) rest[key] = source[key]
  }
  return rest
}

export function pickSwapFields(
  source: SwapPageSnapshot,
  keys: readonly string[]
): SwapPageSnapshot {
  const picked: SwapPageSnapshot = {}
  for (const key of keys) picked[key] = source[key]
  return picked
}

// Published for the current render. Views read these from the store.
const SWAP_PAGE_VIEW_KEYS = [
  'autoReviewRequested',
  'crossChainSendRequested',
  'currentNetwork',
  'destinationMode',
  'effectiveAccountId',
  'effectiveWalletId',
  'executionSourceMode',
  'feeTier',
  'fundingSource',
  'handleNativeNearIntentsQuoteExpiry',
  'hasInsufficientFunds',
  'isPreparingReview',
  'isPrivateFunding',
  'isPrivateFundingSubmitting',
  'isSending',
  'liveQuoteKey',
  'liveQuoteRequest',
  'lockedAssetFlowRequested',
  'nativeConfidentialDestinations',
  'nativeNearIntentsCatalog',
  'nativeNearIntentsManagedAssets',
  'nativeNearIntentsQuote',
  'nativeNearIntentsQuoteReady',
  'nativeNearIntentsRequest',
  'nativeNearIntentsRoute',
  'networkFeeTier',
  'ordinarySwapRequested',
  'pendingRheaEvmAfterApproval',
  'portfolio',
  'preparedQuoteTransfer',
  'privateBalanceTransferRequested',
  'privateFundingRequestId',
  'privateTransferRequested',
  'publicPrivacySendRequested',
  'quoteResult',
  'quoteRetryable',
  'requiresRecipientAddress',
  'resolvedRecipientAddress',
  'reviewLiveQuote',
  'rheaReview',
  'rheaSigningReview',
  'shieldNativeZecSwap',
  'swap',
  'transferPreparationError',
  'viewStep',
  'walletDestinationTarget',
  'walletSourcesScope'
] as const

export function readSwapPageView(): SwapPageSnapshot {
  return pickSwapFields(readSwapPageState(), SWAP_PAGE_VIEW_KEYS)
}

export function useSwapPageView(): SwapPageSnapshot {
  return pickSwapFields(useSwapPageStore(), SWAP_PAGE_VIEW_KEYS)
}
