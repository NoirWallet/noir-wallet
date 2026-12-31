import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { createStore, useStore } from 'zustand'
import { useSearchParams } from 'react-router-dom'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { getQuoteDepositCapabilities } from '@/services/swap/quote-deposit-transfer-client'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import {
  usePortfolioSnapshot,
  useZcashBalance,
  useZcashFundingOptions
} from '@/popup/hooks/usePortfolioSnapshot'
import { resolveEffectiveActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import { createSwapTokenPreferenceScope } from '@/services/swap/swap-token-selection'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import type { FundingSource } from '@/types'
import type { RheaSwapToken } from '@/services/swap/rhea'
import type { SwapRouteOption } from '@/services/swap/quote-routing'
import type { NativeZecIntentsSwapReview } from '@/services/swap/intents/native-zec-intents-swap-client'
import type { ConfidentialFundingReview } from '@/services/shield'
import type { RheaEvmFeeEstimate } from '@/services/swap/rhea/rhea-review'
import type { ShieldTokenPickerItem } from '@/services/shield/transfer'
import { isPublicPrivacySendRoute, type SwapBalanceDomain } from '@/popup/pages/swap/swap-route'
import type { QuoteTermsChange } from '@/services/swap/quote-review'
import type { ChainDefinition } from '@/core/chains/registry/chain-registry'
import type { WalletOwnedQuoteAsset } from '@/core/chains/contracts/quote-deposit'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { liveFeePolicy } from '@/services/send/network-fee-presentation'
import type { PrepareConfidentialFundingRequest } from '@/services/shield/funding/client'
import {
  buildZcashSwapRows,
  resolveShieldNativeZecSwapAvailable,
  type NativeZecSwapRow
} from '@/services/shield/swap-zec-sources'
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

import {
  initialQuoteState,
  type SwapQuoteState,
  type QuoteViewStep
} from '@/popup/hooks/useSwapQuoteState'
export type SwapPickerSide = 'in' | 'out' | null
export type PrivateSwapPath = 'confidential' | 'native-zec'
export type SwapPickerKind = 'catalog' | 'shield'

export type SwapReviewReason =
  | 'statusPending'
  | 'statusUnavailable'
  | 'reviewAndRetry'
  | 'awaitingBroadcast'
  | 'near-shortage'

export interface SwapPageState extends SwapQuoteState<QuoteViewStep | 'progress'> {
  quoteReason?: import('@/services/swap/swap-quote-error-message').SwapQuoteReason
  reviewReason?: SwapReviewReason
  scopeKey: string | null
  submittingSwap: boolean
  approvalRecoveryKey: string | null
  approvalFailed: boolean
  domain: SwapBalanceDomain
  privatePath: PrivateSwapPath
  picker: SwapPickerSide
  pickerKind: SwapPickerKind
  amountFocusToken: number
  amountDraft: string
  amountDecimals?: number
  sourceTokens: readonly RheaSwapToken[]
  destinationTokens: readonly RheaSwapToken[]
  displayPair?: SavedSwapTokenSelection
  walletOwnedSource: WalletOwnedQuoteAsset | null
  tokenInPrice?: number
  tokenOutPrice?: number
  switchingTokens: boolean
  shieldPickerRows: readonly ShieldTokenPickerItem[]
  shieldPickerSelectedKey?: string
  fromFiat: string
  toFiat: string
  rate: string
  slippage: number
  quoteRetryable: boolean
  catalogError: boolean
  tokensLoading: boolean
  destinationLoading: boolean
  nativeReview: NativeZecIntentsSwapReview | null
  confidentialReview: ConfidentialFundingReview | null
  sourceBadge: string
  destinationBadge: string
  destinationIsConfidential: boolean
  availableBalance: string
  pendingBalance: string
  fundingSource: FundingSource | null
  zecDestinationType: FundingSource
  insufficientMessage: string | null
  canSwitchTokens: boolean
  reverseUnavailableReason: string | null
  quoteExpired: boolean
  quoteAcceptanceLabel: string | undefined
  quoteChanges: readonly QuoteTermsChange[]
  enabledChains: readonly ChainDefinition[] | undefined
  connectRequired: boolean
  connecting: boolean
  balanceLoading: boolean
  isZecSource: boolean
  isZecDestination: boolean
  providerName: string | undefined
  routerName: string | undefined
  providerAlternatives: readonly SwapRouteOption[]
  maxDisabled: boolean
  sourceNetworkFee: { readonly amount: string; readonly symbol: string } | null
  feeUnavailable: boolean
  feeError: boolean
  feeByTier: Record<'standard' | 'fast', number | null> | null
  feeLoadingByTier: Record<'standard' | 'fast', boolean> | null
  feeFastAvailable: boolean
  feeLoading: boolean
  feePicker: keyof typeof liveFeePolicy | null
  appFee: { readonly sourceAmountRaw: string; readonly bps: number } | null
  providerIsBestPrice: boolean
  maxDisabledReason: string | null
  retryQuoteLabel: string | null
  reverseError: import('@/services/swap/swap-quote-error-message').SwapQuoteIssue | null
  swapFeeError: { readonly quoteHandle: string; readonly message: string } | null
  stationEvmEstimate: RheaEvmFeeEstimate | null
  confidentialRequest: PrepareConfidentialFundingRequest | null
  gasFeeSelection: EvmFeeSelection | null
  gasCustomFee: Readonly<{ approval: boolean; selection: EvmFeeSelection }> | null
  networkFeeTier: NetworkFeeTier
  confidentialActivityId: string | null
  zecSourceRows: readonly NativeZecSwapRow[]
  selectedZecSource: NativeZecSwapRow | undefined
  zecDestinationRows: ReturnType<typeof buildZcashSwapRows>['destinations']
  canEnableReceiveNetwork: boolean
  session: SwapSession
  sessionSnapshotScope: string | null
  sessionSnapshotPair: SavedSwapTokenSelection | undefined
}

const EMPTY_SWAP_SESSION: SwapSession = {
  domain: null,
  selection: null,
  pair: null,
  amount: '',
  revision: 0
}

const initialState: SwapPageState = {
  quoteReason: undefined,
  reviewReason: undefined,
  ...initialQuoteState,
  scopeKey: null,
  submittingSwap: false,
  approvalRecoveryKey: null,
  approvalFailed: false,
  domain: 'public',
  privatePath: 'confidential',
  picker: null,
  pickerKind: 'catalog',
  amountFocusToken: 0,
  amountDraft: '',
  sourceTokens: [],
  destinationTokens: [],
  walletOwnedSource: null,
  tokenInPrice: undefined,
  tokenOutPrice: undefined,
  switchingTokens: false,
  shieldPickerRows: [],
  fromFiat: '',
  toFiat: '',
  rate: '',
  slippage: 1,
  quoteRetryable: false,
  catalogError: false,
  tokensLoading: false,
  destinationLoading: false,
  nativeReview: null,
  confidentialReview: null,
  sourceBadge: 'Public',
  destinationBadge: 'Public',
  destinationIsConfidential: false,
  availableBalance: '0',
  pendingBalance: '0',
  fundingSource: null,
  zecDestinationType: 'shielded',
  insufficientMessage: null,
  canSwitchTokens: false,
  reverseUnavailableReason: null,
  quoteExpired: false,
  quoteAcceptanceLabel: undefined,
  quoteChanges: [],
  enabledChains: undefined,
  connectRequired: false,
  connecting: false,
  balanceLoading: false,
  isZecSource: false,
  isZecDestination: false,
  providerName: undefined,
  routerName: undefined,
  providerAlternatives: [],
  maxDisabled: false,
  sourceNetworkFee: null,
  feeUnavailable: false,
  feeError: false,
  feeByTier: null,
  feeLoadingByTier: null,
  feeFastAvailable: false,
  feeLoading: false,
  feePicker: null,
  appFee: null,
  providerIsBestPrice: false,
  maxDisabledReason: null,
  retryQuoteLabel: null,
  reverseError: null,
  swapFeeError: null,
  stationEvmEstimate: null,
  confidentialRequest: null,
  gasFeeSelection: null,
  gasCustomFee: null,
  networkFeeTier: DEFAULT_NETWORK_FEE_TIER,
  confidentialActivityId: null,
  zecSourceRows: [],
  selectedZecSource: undefined,
  displayPair: undefined,
  zecDestinationRows: [],
  canEnableReceiveNetwork: false,
  session: EMPTY_SWAP_SESSION,
  sessionSnapshotScope: null,
  sessionSnapshotPair: undefined
}

interface SwapPageStore extends SwapPageState {
  patch: (partial: Partial<SwapPageState>) => void
  dispatchSession: (action: SwapSessionAction) => void
  reset: (scopeKey: string | null, domain: SwapBalanceDomain) => void
}

const createSwapStore = () =>
  createStore<SwapPageStore>(set => ({
    ...initialState,
    patch: partial =>
      set({
        ...('quoteError' in partial && { quoteReason: undefined }),
        ...('preparationError' in partial && { reviewReason: undefined }),
        ...partial
      }),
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

const SwapStateContext = createContext<ReturnType<typeof createSwapStore> | null>(null)

function useSwapAccountSnapshot() {
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const {
    activeAccount,
    error: accountError,
    refresh: refreshAccountNetworks
  } = useActiveAccountNetworks({ retryOnError: true })
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const walletId = effective?.walletId ?? null
  const accountId = effective?.accountId ?? null
  const portfolioSnapshot = usePortfolioSnapshot(walletId, accountId)
  const zcashBalance = useZcashBalance(currentNetwork, walletId, accountId)
  const enabledChains = useMemo(
    () => activeAccount?.networks.map(network => network.chain),
    [activeAccount]
  )
  const nearMessageKey = useNearMessageKeyFacts(activeAccount)
  const depositCapabilities = getQuoteDepositCapabilities(activeAccount, currentNetwork)
  const [params] = useSearchParams()
  const nativeZecShieldAvailable = resolveShieldNativeZecSwapAvailable({
    network: currentNetwork,
    portfolio: portfolioSnapshot.model,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
    zcashAccountEnabled: Boolean(enabledChains?.some(chain => chain.family === 'zcash'))
  })
  const fundingOptions = useZcashFundingOptions(
    zcashBalance,
    currentAccount?.addresses,
    depositCapabilities.zcash.keySource,
    currentNetwork,
    nativeZecShieldAvailable && depositCapabilities.zcash.bonsai
  )
  const showZcashOptions = nativeZecShieldAvailable || isPublicPrivacySendRoute(params)
  const zcashOptions = useMemo(
    () => (showZcashOptions ? fundingOptions : []),
    [showZcashOptions, fundingOptions]
  )
  return {
    currentNetwork,
    currentWalletId,
    currentAccountId,
    currentAccount,
    activeAccount,
    accountError,
    refreshAccountNetworks,
    effective,
    walletId,
    accountId,
    enabledChains,
    nearMessageKey,
    depositCapabilities,
    nativeZecShieldAvailable,
    zcashOptions,
    portfolioSnapshot,
    portfolio: portfolioSnapshot.model,
    zcashBalance,
    preferenceScope: createSwapTokenPreferenceScope(walletId, accountId, currentNetwork),
    walletSourcesScope:
      walletId && accountId
        ? `${currentNetwork}:${walletId}:${accountId}:${chainEndpointRuntimeKey}`
        : null
  }
}

const SwapAccountContext = createContext<ReturnType<typeof useSwapAccountSnapshot> | null>(null)

export function useSwapAccount() {
  const account = useContext(SwapAccountContext)
  if (!account) throw new Error('Swap account requires a SwapStateProvider')
  return account
}

export function SwapStateProvider({ children }: { readonly children: ReactNode }) {
  const [store] = useState(createSwapStore)
  const account = useSwapAccountSnapshot()
  return (
    <SwapStateContext.Provider value={store}>
      <SwapAccountContext.Provider value={account}>{children}</SwapAccountContext.Provider>
    </SwapStateContext.Provider>
  )
}

export function useSwapStore() {
  const store = useContext(SwapStateContext)
  if (!store) throw new Error('Swap state requires a SwapStateProvider')
  return store
}

export function useSwapWorkflowState(): SwapPageStore
export function useSwapWorkflowState<Selected>(
  selector: (state: SwapPageStore) => Selected
): Selected
export function useSwapWorkflowState(selector?: (state: SwapPageStore) => unknown): unknown {
  return useStore(useSwapStore(), selector ?? (state => state))
}
