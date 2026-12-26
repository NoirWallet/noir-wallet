import { create } from 'zustand'
import type { FundingSource } from '@/types'
import type {
  RheaSwapQuoteView,
  RheaSwapReviewView,
  RheaSwapRouteView,
  RheaSwapToken
} from '@/services/swap/rhea'
import type { NativeZecIntentsSwapReview } from '@/services/swap/intents/native-zec-intents-swap-client'
import type { ConfidentialFundingReview } from '@/services/confidential'
import type { PreparedQuoteDepositTransfer } from '@/services/swap/quote-deposit-transfer-client'
import type {
  PendingRheaEvmAfterApproval,
  RheaEvmFeeEstimate
} from '@/services/swap/rhea/rhea-review'
import type { RheaExecutionReview } from '@/services/swap/rhea/rhea-swap-client'
import type { SubmittedSwapApproval } from '@/popup/hooks/useSwapApprovalContinuation'
import type { ShieldTokenPickerItem } from '@/services/confidential/shield-transfer'
import type { SwapBalanceDomain } from '@/popup/pages/swap/swap-route'
import type { QuoteTermsChange } from '@/services/swap/quote-review'
import type { ChainDefinition } from '@/core/chains/registry/chain-registry'
import type { EvmFeeEstimate, EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { EvmFeeDefaults } from '@/services/send/network-fee-presentation'
import type { PrepareConfidentialFundingRequest } from '@/services/confidential/confidential-funding-client'
import type { CombinedEvmSwapProgress } from '@/background/swap/combined-evm-swap'
import {
  buildZcashSwapRows,
  type NativeZecSwapRow
} from '@/services/confidential/shield-swap-zec-sources'
import {
  DEFAULT_NETWORK_FEE_TIER,
  type NetworkFeeTier
} from '@/core/transactions/domain/network-fee-tier'
import {
  swapSessionReducer,
  type SwapSession,
  type SwapSessionAction
} from '@/services/swap/swap-page-model'
import type { SavedSwapTokenSelection } from '@/store/swap-store'

export type SwapViewStep = 'input' | 'review' | 'approval-pending' | 'progress'
export type SwapPickerSide = 'in' | 'out' | null
export type PrivateSwapPath = 'confidential' | 'native-zec'
export type SwapPickerKind = 'catalog' | 'shield'

export interface SwapPageState {
  scopeKey: string | null
  domain: SwapBalanceDomain
  privatePath: PrivateSwapPath
  viewStep: SwapViewStep
  picker: SwapPickerSide
  pickerKind: SwapPickerKind
  amountFocusToken: number
  tokenIn: RheaSwapToken | null
  tokenOut: RheaSwapToken | null
  sourceTokens: readonly RheaSwapToken[]
  destinationTokens: readonly RheaSwapToken[]
  shieldPickerRows: readonly ShieldTokenPickerItem[]
  amountIn: string
  amountOut: string
  fromFiat: string
  toFiat: string
  rate: string
  slippage: number
  quoting: boolean
  quoteError: string | null
  quoteRetryable: boolean
  catalogError: boolean
  tokensLoading: boolean
  destinationLoading: boolean
  quote: RheaSwapQuoteView | null
  quoteKey: string | null
  review: RheaSwapReviewView | null
  nativeReview: NativeZecIntentsSwapReview | null
  confidentialReview: ConfidentialFundingReview | null
  depositAddress: string
  recipientAddress: string
  refundAddress: string
  sourceBadge: string
  destinationBadge: string
  destinationIsConfidential: boolean
  spendableBalance: string
  availableBalance: string
  pendingBalance: string
  fundingSource: FundingSource | null
  zecDestinationType: FundingSource
  insufficient: boolean
  insufficientMessage: string | null
  canGetQuote: boolean
  canSwitchTokens: boolean
  reverseUnavailableReason: string | null
  preparing: boolean
  sending: boolean
  preparationError: string | null
  quoteExpired: boolean
  quoteAcceptanceLabel: string | undefined
  quoteChanges: readonly QuoteTermsChange[]
  enabledChains: readonly ChainDefinition[] | undefined
  preparedTransfer: PreparedQuoteDepositTransfer | null
  pendingApproval: PendingRheaEvmAfterApproval | null
  signingReview: RheaExecutionReview | null
  submittedApproval: SubmittedSwapApproval | null
  approvalError: string | null
  actionLabel: string
  connectRequired: boolean
  hardwareTabRequired: boolean
  hardwarePath: string
  omniDialog: unknown
  isZecSource: boolean
  isZecDestination: boolean
  providerName: string | undefined
  routerName: string | undefined
  providerAlternatives: readonly RheaSwapRouteView[]
  providerSelectedAmountRaw: string | undefined
  showProviderCard: boolean
  networkFee: string | undefined
  maxDisabled: boolean
  reviewAmountIn: string
  reviewAmountOut: string
  minAmountOut: string
  priceImpact: number | undefined
  sourceNetworkFee: { readonly amount: string; readonly symbol: string } | null
  feeUnavailable: boolean
  feeError: boolean
  feeByTier: Record<'standard' | 'fast', number | null> | null
  feeLoadingByTier: Record<'standard' | 'fast', boolean> | null
  feeFastAvailable: boolean
  feeFamily: 'evm' | 'bitcoin' | 'near' | 'zcash' | null
  feeIsApproximate: boolean
  gasFeeDetails: EvmFeeEstimate | EvmFeeDefaults | null
  appFee: { readonly sourceAmountRaw: string; readonly bps: number } | null
  providerIsBestPrice: boolean
  maxDisabledReason: string | null
  retryQuoteLabel: string | null
  reverseError: string | null
  swapFeeError: { readonly quoteHandle: string; readonly message: string } | null
  stationEvmEstimate: RheaEvmFeeEstimate | null
  confidentialIntentKey: string
  confidentialStationPayment: {
    readonly request: PrepareConfidentialFundingRequest
    readonly feeRaw: string
    readonly storageReserveRaw: string
    readonly attachedDepositsRaw: string
    readonly l1FeeWei: string | null
    readonly sourceAddress: string
    readonly nativeBalanceRaw: string
    readonly nativeFeeAssetId: string
    readonly nativePrincipal: string
    readonly expiresAt: number
    readonly chainId: string
    readonly family: 'evm' | 'near'
    readonly assetId: string
    readonly recipientChainId: string
  } | null
  gasStationSupported: boolean
  gasChainId: string
  gasFamily: 'evm' | 'near' | null
  gasFeeAmountRaw: string | null
  gasDisplayTierFeeWei: Partial<Record<NetworkFeeTier, string>> | null
  gasFeeLoading: boolean
  gasNativeDecimals: number
  gasNativeSymbol: string
  gasFeeSelection: EvmFeeSelection | null
  gasCustomFee: Readonly<{ approval: boolean; selection: EvmFeeSelection }> | null
  networkFeeTier: NetworkFeeTier
  confidentialActivityId: string | null
  combinedProgress: CombinedEvmSwapProgress | null
  combinedNetworkName: string | null
  recoveringApproval: boolean
  approvalRecoveryError: string | null
  gasPayer: 'token' | 'station'
  zecSourceRows: readonly NativeZecSwapRow[]
  zecDestinationRows: ReturnType<typeof buildZcashSwapRows>['destinations']
  canEnableReceiveNetwork: boolean
  session: SwapSession
  sessionHydrated: boolean
  sessionSnapshotScope: string | null
  sessionSnapshotPair: SavedSwapTokenSelection | undefined
}

export const EMPTY_SWAP_SESSION: SwapSession = {
  domain: null,
  selection: null,
  pair: null,
  amount: '',
  revision: 0
}

const initialState: SwapPageState = {
  scopeKey: null,
  domain: 'public',
  privatePath: 'confidential',
  viewStep: 'input',
  picker: null,
  pickerKind: 'catalog',
  amountFocusToken: 0,
  tokenIn: null,
  tokenOut: null,
  sourceTokens: [],
  destinationTokens: [],
  shieldPickerRows: [],
  amountIn: '',
  amountOut: '',
  fromFiat: '',
  toFiat: '',
  rate: '',
  slippage: 1,
  quoting: false,
  quoteError: null,
  quoteRetryable: false,
  catalogError: false,
  tokensLoading: false,
  destinationLoading: false,
  quote: null,
  quoteKey: null,
  review: null,
  nativeReview: null,
  confidentialReview: null,
  depositAddress: '',
  recipientAddress: '',
  refundAddress: '',
  sourceBadge: 'Public',
  destinationBadge: 'Public',
  destinationIsConfidential: false,
  spendableBalance: '0',
  availableBalance: '0',
  pendingBalance: '0',
  fundingSource: null,
  zecDestinationType: 'shielded',
  insufficient: false,
  insufficientMessage: null,
  canGetQuote: false,
  canSwitchTokens: false,
  reverseUnavailableReason: null,
  preparing: false,
  sending: false,
  preparationError: null,
  quoteExpired: false,
  quoteAcceptanceLabel: undefined,
  quoteChanges: [],
  enabledChains: undefined,
  preparedTransfer: null,
  pendingApproval: null,
  signingReview: null,
  submittedApproval: null,
  approvalError: null,
  actionLabel: '',
  connectRequired: false,
  hardwareTabRequired: false,
  hardwarePath: '/swap',
  omniDialog: null,
  isZecSource: false,
  isZecDestination: false,
  providerName: undefined,
  routerName: undefined,
  providerAlternatives: [],
  providerSelectedAmountRaw: undefined,
  showProviderCard: false,
  networkFee: undefined,
  maxDisabled: false,
  reviewAmountIn: '',
  reviewAmountOut: '',
  minAmountOut: '',
  priceImpact: undefined,
  sourceNetworkFee: null,
  feeUnavailable: false,
  feeError: false,
  feeByTier: null,
  feeLoadingByTier: null,
  feeFastAvailable: false,
  feeFamily: null,
  feeIsApproximate: false,
  gasFeeDetails: null,
  appFee: null,
  providerIsBestPrice: false,
  maxDisabledReason: null,
  retryQuoteLabel: null,
  reverseError: null,
  swapFeeError: null,
  stationEvmEstimate: null,
  confidentialIntentKey: '',
  confidentialStationPayment: null,
  gasStationSupported: false,
  gasChainId: '',
  gasFamily: null,
  gasFeeAmountRaw: null,
  gasDisplayTierFeeWei: null,
  gasFeeLoading: false,
  gasNativeDecimals: 18,
  gasNativeSymbol: '',
  gasFeeSelection: null,
  gasCustomFee: null,
  networkFeeTier: DEFAULT_NETWORK_FEE_TIER,
  confidentialActivityId: null,
  combinedProgress: null,
  combinedNetworkName: null,
  recoveringApproval: false,
  approvalRecoveryError: null,
  gasPayer: 'token',
  zecSourceRows: [],
  zecDestinationRows: [],
  canEnableReceiveNetwork: false,
  session: EMPTY_SWAP_SESSION,
  sessionHydrated: false,
  sessionSnapshotScope: null,
  sessionSnapshotPair: undefined
}

interface SwapPageStore extends SwapPageState {
  patch: (partial: Partial<SwapPageState>) => void
  dispatchSession: (action: SwapSessionAction) => void
  reset: (scopeKey: string | null, domain: SwapBalanceDomain) => void
}

export const useSwapPageStore = create<SwapPageStore>(set => ({
  ...initialState,
  patch: partial => set(partial),
  dispatchSession: action =>
    set(state => ({
      session: swapSessionReducer(state.session, action)
    })),
  reset: (scopeKey, domain) =>
    set({
      ...initialState,
      scopeKey,
      domain,
      sourceBadge:
        domain === 'private' ? 'Incognito' : domain === 'shield' ? 'Confidential' : 'Public',
      destinationBadge:
        domain === 'private' ? 'Incognito' : domain === 'shield' ? 'Confidential' : 'Public',
      destinationIsConfidential: domain === 'shield',
      pickerKind: domain === 'shield' ? 'shield' : 'catalog'
    })
}))
