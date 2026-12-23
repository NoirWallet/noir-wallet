import { useTranslation } from '@/i18n'
import { createDebugRequestId, logDebugTiming, traceDebugStage } from '@/lib/logger'
import { findCatalogPrice } from '@/core/prices/catalog-price-identity'
import {
  ZCASH_FEE_QUOTE_EXPIRED,
  ZcashFeeQuoteExpiredError,
  ZcashSyncRequiredError
} from '@/core/zcash/transfer-result'
import { ShieldSwapForm } from '@/popup/components/swap/ShieldSwapForm'
import {
  ShieldTokenPicker,
  shieldTokenSelectionItem
} from '@/popup/components/tokens/ShieldTokenPicker'
import { useTokenSelectorReady } from '@/popup/hooks/useTokenSelectorWindow'
import {
  buildShieldDestinationPickerRows,
  sortShieldSwapPickerRows
} from '@/popup/services/shield-swap-form'
import {
  TokenSelectorContent,
  TokenSelectorDialog
} from '@/popup/components/tokens/TokenSelectorDialog'
import type { TokenSelectorExtraItem } from '@/popup/components/swap/SwapCatalogTokenPicker'
import { resolveManagedIntentsCatalog } from '@/popup/services/intents-asset-manager-client'
import {
  getZcashTokenPickerChain,
  listShieldFundingAssets,
  shieldFundingSources,
  shieldPortfolioBalances,
  shieldFundingAvailableRaw,
  type ShieldTokenPickerItem
} from '@/popup/services/shield-transfer'
import {
  buildShieldSwapZecSourceOption,
  buildZcashSwapRows,
  hasNativeZecConfidentialSwapRoute,
  resolveShieldNativeZecSwapAvailable,
  type ShieldSwapZecSourceKind
} from '@/popup/services/shield-swap-zec-sources'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import {
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useTransition,
  type ComponentProps
} from 'react'
import { Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { useNavigate } from '../../provider/Router'
import { openModal } from '../../provider/ModalManager'
import { useWalletStore } from '@/store/wallet-store'
import { currentGasStationChains } from '@/store/gas-station-store'
import { useAccountDataStore } from '@/store/account-data-store'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { useTransactionResultStore } from '@/store/transaction-result-store'
import { useSettingsStore } from '@/store/settings-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import {
  createInitialProductChainRegistry,
  getInitialProductChainDefinitions
} from '@/core/chains/registry'
import {
  resolveEvmFeatureRuntimePolicy,
  resolveSolanaFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import { previewFeeZats, selectDepositFee, resolveReviewedPayment } from '@/core/zcash/fee-policy'
import { isFundingSource, isZcashPaymentAddress } from '@/core/zcash/address'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import { isZecToken, type SwapToken } from '@/core/services/intents-api'
import type {
  RheaSwapEvmSignatureReview,
  RheaSwapNearTransactionBatchReview,
  RheaSwapQuoteView,
  RheaSwapReviewView,
  RheaSwapToken,
  RheaSwapSolanaTransactionReview
} from '@/core/services/rhea-swap'
import {
  detectAddressType,
  formatChainName,
  formatSortAddress,
  formatSymbol,
  getAccountDisplayName,
  getChainFromAssetId
} from '@/lib/format'
import { useSwapPreferences } from '@/store/swap-store'
import { useTransaction } from '../../hooks/useTransaction'
import { useFeeEstimate } from '../../hooks/useFeeEstimate'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import {
  getNativeZecIntentsSwap,
  type NativeZecIntentsSwapReview
} from '@/popup/services/native-zec-intents-swap-client'
import { useNativeZecSwapQuote } from '@/popup/hooks/useNativeZecSwapQuote'
import {
  useSwapApprovalContinuation,
  type SubmittedSwapApproval,
  type SwapApprovalError
} from '@/popup/hooks/useSwapApprovalContinuation'
import { useResumeRheaSwapReview, useRheaSwapQuote } from '@/popup/hooks/useRheaSwapQuote'
import { useSwapFormNetworkFee } from '@/popup/hooks/useSwapFormNetworkFee'
import {
  assertSwapReviewMatchesRequest,
  swapFormEvmTierMaximumFeeWei,
  swapFormEvmTierPreviews
} from '@/popup/services/swap-form-network-fee'
import { takeQuotePreview, useQuoteReview, useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'
import { nativeZecQuoteTerms, rheaQuoteTerms } from '@/popup/services/quote-review'
import {
  insufficientBalanceLabel,
  localizedQuoteAction,
  quoteAcceptanceLabelFor
} from '@/popup/components/swap/swap-copy'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import { sameNativeZecQuoteBinding } from '@/core/services/native-zec-intents-swap'
import {
  openHardwareSignAndWait,
  openHardwareSignTab,
  openMultichainHardwareSignTab
} from '@/lib/hardware-tab'
import { isSidePanelSurface } from '@/lib/extension-display-mode'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'

import { SwapTokenSelector } from '../../components/swap/SwapTokenSelector'
import { isBundledWalletAsset } from '@/core/prices/bundled-market-assets'
import { SwapSettingsButton } from '../../components/swap/SwapSettings'
import { SwapReviewView } from '../../components/swap/SwapReviewView'
import { SwapInputView } from '../../components/swap/SwapInputView'
import { CrossChainSendFormView } from '../../components/transaction/CrossChainSendFormView'
import {
  confidentialFeeCoverageAmounts,
  quotedDebitRaw
} from '@/popup/services/near-confidential-send'
import { useSharedSendForm } from '../../components/transaction/SendFormLayout'
import { CrossChainSendReviewView } from '../../components/transaction/CrossChainSendReviewView'
import { calculateSwapPriceImpact, formatSwapReviewFiat } from '@/popup/services/swap-estimate'
import { useSwapSession, useSwapState } from '../../hooks/useSwapState'
import {
  buildCrossChainSendNetworkOptions,
  getCrossChainSendRouteCost,
  getCrossChainSendDestinationCandidates,
  getCrossChainSendTokenGroup,
  getCrossChainSendWalletAssetId,
  isCrossChainSendChainEnabled,
  isCrossChainSendDestination,
  isCrossChainSendRecipientValid,
  resolveCrossChainSendDestinationByWalletAssetId,
  resolveCrossChainSendRouteAssetDisplay,
  resolveCrossChainSendDraft,
  type CrossChainSendDraft
} from '@/popup/services/cross-chain-send-assets'
import { readEvmSendDestinationSupport } from '@/popup/services/evm-send-catalog'
import {
  FundingSourceSelector,
  fundingSourceSheetClassName
} from '../../components/zcash/FundingSourceSelector'
import { RecipientSelector } from '../../components/transaction/RecipientSelector'
import { getActiveAccountScopeKey } from '@/popup/lib/active-account-scope'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import type { FundingSource } from '@/types/wallet'
import { PageHeader } from '../../components/common/PageHeader'
import type { BalanceDomain } from '../../components/account/BalanceDomainTabs'
import { homeActivityPath } from '@/lib/wallet-entry'
import {
  sendModeLabels,
  swapModeLabels,
  TransactionModeDropdown
} from '@/popup/components/transaction/TransactionModeDropdown'
import {
  balanceTransferLabel,
  resolveCrossChainPrivateWithdrawRoute
} from '@/popup/services/private-balance-transfer'
import { getShieldTransferChainIds } from '@/popup/services/shield-transfer'
import { supportsEvmPrivateExecution } from '@/core/chains/evm'
import { TransactionNotice } from '../../components/transaction/TransactionNotice'
import { ZcashSyncProgress } from '../../components/zcash/ZcashSyncProgress'
import {
  useZcashBalance,
  useZcashFundingOptions,
  useZcashSyncReadStatus
} from '@/popup/hooks/usePortfolioSnapshot'
import { AmountDisplay } from '../../components/common/AmountDisplay'
import { QuoteFeeAmount } from '../../components/transaction/QuoteFeeAmount'
import { Button } from '../../components/ui/button'
import { Skeleton } from '../../components/ui/skeleton'
import { SwapApprovalSubmittedView } from '@/popup/components/transaction/SwapApprovalSubmittedView'
import { SwapStatusDisplay } from '@/popup/components/swap/SwapStatus'
import type { SwapApprovalProgress } from '@/popup/services/transaction-progress'

import {
  type TransactionGraph,
  parseTransactionId,
  DEFAULT_NETWORK_FEE_TIER,
  type NetworkFeeTier
} from '@/core/transactions/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import {
  ExecutionAccountSelectorDialog,
  AccountAddressSelectorButton
} from '../../components/account/ExecutionAccountSelector'
import { useWalletActionExecutionMode } from '../../hooks/useWalletActionExecutionMode'
import { safeBig } from '@/lib/big'
import {
  formatBaseUnitAmount,
  formatBaseUnitDecimalAmount,
  parseDisplayUnitAmount
} from '@/lib/number-format'
import { ZEC_DECIMALS } from '@/config/wallet'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { calculatePrivateFundingSourceAmount } from '@/core/transactions/private-funding'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { getUnavailableSwapNetworks } from '@/popup/services/swap-catalog-loading'
import { classifyError, InsufficientBalanceError } from '@/lib/errors'
import { EvmWalletClientError } from '@/popup/services/evm-wallet-client'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import {
  createRheaSwapBinding,
  listWalletSwapSourceTokens,
  loadQuoteDepositEvmFeePreviews,
  quoteDepositTransferClient,
  resolveRheaSwapDestinationIdentity,
  resolveWalletOwnedQuoteAsset,
  resolveWalletQuoteReceiveTarget,
  resolveWalletSwapSourceToken,
  selectWalletOwnedQuoteAssetExecution,
  type QuoteDepositExecutionMode,
  type PreparedQuoteDepositTransfer
} from '@/popup/services/quote-deposit-transfer-client'
import {
  receiveTargetsClient,
  type AdditionalReceiveTargetsView
} from '@/popup/services/receive-targets-client'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { useManagedTokenCatalog } from '@/popup/hooks/useManagedTokenCatalog'
import { findAssetPrice } from '@/core/prices'
import { resolveRheaSwapCanonicalAssetId } from '@/core/services/rhea-swap/rhea-swap-asset-identity'
import {
  createSwapTokenPreferenceScope,
  findSavedSwapToken,
  getDefaultSwapSourceAssetId,
  getSwapDestinationTokens,
  isSameSwapAsset,
  resolveSavedWalletSwapToken,
  resolveSharedSwapPair,
  resolveSwapTokenSelection,
  shouldWaitForSwapDestination
} from '@/popup/services/swap-token-selection'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import {
  canReverseSwapPair,
  findSwapTokenInCatalog,
  getEnabledSwapChains,
  getSwapDisplayChains,
  getSwapCatalogChainForAsset,
  isSwapAssetOnEnabledChain,
  mergeTokenCatalogs
} from '@/popup/services/swap-catalog-loading'

import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import {
  getRheaSwapErrorMessage,
  getRheaSwapQuoteFailure,
  getSwapSubmissionErrorMessage,
  getSwapPrepareRequoteMessage,
  retrySwapRead,
  rheaSwapClient
} from '@/popup/services/rhea-swap-client'
import { NO_SWAP_ROUTE_NOTICE } from '@/popup/services/swap-quote-error-message'
import {
  intentsAssetManagerClient,
  resolveManagedIntentsCatalogAsset
} from '@/popup/services/intents-asset-manager-client'
import { swapTokenCatalogClient } from '@/popup/services/swap-token-catalog-client'
import { toWalletEvmSwapToken } from '@/popup/services/token-address-discovery'
import {
  buildPublicPrivateSendPath,
  parsePublicPrivateSwapRoute,
  readPublicPrivacySwapType
} from '@/popup/services/public-private-send-preview'
import {
  estimateRheaEvmReview,
  prepareRheaEvmReview,
  type PendingRheaEvmAfterApproval,
  type RheaEvmFeeEstimate
} from '@/popup/services/rhea-evm-review'
import {
  createGasStationPreview,
  GasStationFeeControl,
  GasStationFeeDisplay,
  gasStationSubmissionCopy,
  preferGasStationWhenNativeEmpty,
  resolveGasPayerBalanceNotice,
  supportsGasStation,
  useGasStationFormFeeBalance,
  useGasStationCatalog,
  useGasStationPayment
} from '@/popup/pages/gas-station/gas-panel'
import { swapApprovalContinuationClient } from '@/popup/services/swap-approval-continuation-client'
import type { CombinedEvmSwapProgress } from '@/background/combined-evm-swap'
import type { SwapApprovalContinuation } from '@/background/swap-approval-continuation'
import { TransactionReviewView } from '@/popup/components/transaction/TransactionReviewView'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { parseEvmFeeSelection, type EvmFeeSelection } from '@/infrastructure/chains/evm'
import {
  createPrivateBalanceTransferReview,
  type PrivateBalanceTransferReview
} from '@/popup/services/private-balance-transfer-review'
import {
  buildLiveSwapQuoteRequest,
  createSwapQuoteRefreshTarget,
  type SwapQuoteRefreshTarget,
  buildWalletSwapSourceBalances,
  filterConfidentialFundingSourceTokens,
  filterSwapDestinationTokens,
  filterSelectableSwapDestinationTokens,
  isConfidentialSwapDestinationSupported,
  isPrivateSwapDestinationSupported,
  getPreparedSwapNetworkFee,
  isPreparedSwapFeeUnaffordable,
  isRheaSwapQuoteFresh,
  getRheaSwapQuoteDeadline,
  isSwapSourceAmountInsufficient,
  resolveConfidentialFundingDestinationToken,
  resolveLockedWalletSwapSourceToken,
  resolveSwapRefreshChainId,
  resolveSwapResultReturnPaths,
  resolveSwapExecutionSourceMode,
  resolveSwapSelectorBalanceMode,
  resolveSwapReviewAction,
  resolveReviewedZcashDepositAmount,
  resolveSwapSourceExecutionTarget,
  resolveScopedSwapZcashRecipient,
  resolveSwapRecipientChainId,
  resolveNativeZecIntentsDestination,
  confidentialDestinationFormToken,
  resolveManagedSwapRecipient,
  resolveShieldDomainZecFundingSource,
  resolveSwapEntry,
  type SwapSession
} from '@/popup/services/swap-page-model'
import {
  resolvePortfolioTransferAvailability,
  resolveZcashTransferAvailability
} from '@/popup/services/transfer-availability'
import { getFundingBalance, getFundingAmountError } from '@/core/wallet/funding-balance'
import { getFundingAmountErrorCopy } from '@/popup/services/zcash-send-validation'

type SwapViewStep = 'input' | 'review' | 'approval-pending'
const CROSS_CHAIN_SEND_CAPABILITIES = Object.freeze({
  evm: resolveEvmFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled,
  solana: resolveSolanaFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
})

type PendingRheaSigningReview =
  | Readonly<{ kind: 'evm-signature'; review: RheaSwapEvmSignatureReview }>
  | Readonly<{ kind: 'solana-transaction'; review: RheaSwapSolanaTransactionReview }>
  | Readonly<{ kind: 'near-transaction-batch'; review: RheaSwapNearTransactionBatchReview }>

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

type CrossChainSendOptions = {
  draft: CrossChainSendDraft & { walletId: string; accountId: string }
  originPath: string | null
  onBack: () => void
  localDestination?: {
    option: { id: string; name: string; icon: string }
    onSelect: () => void
  }
  onReturn: (draft: CrossChainSendDraft, action: 'network' | 'asset' | 'shield') => void
}

const emptySwapSearchParams = new URLSearchParams()

export function Swap() {
  const location = useLocation()
  const [params] = useSearchParams()
  const scope = useWalletStore(state =>
    [state.currentNetwork, state.currentWalletId, state.currentAccountId].join(':')
  )
  const entry = resolveSwapEntry(location.pathname, params)
  if (!entry) return <Navigate to="/?domain=shield" replace />
  return <SwapWorkflow key={location.key + scope} entry={entry} />
}

export function CrossChainSendAdapter(options: CrossChainSendOptions) {
  return (
    <SwapWorkflow
      entry={{ domain: null, selection: null, pair: null, amount: '', revision: 0 }}
      crossChainSend={options}
    />
  )
}

function SwapWorkflow({
  entry,
  crossChainSend
}: {
  entry: SwapSession
  crossChainSend?: CrossChainSendOptions
}) {
  const { t } = useTranslation()
  const sharedSendLayout = useSharedSendForm()
  const { goBack, navigate } = useNavigate()
  const location = useLocation()
  const [routeSearchParams] = useSearchParams()
  const searchParams = crossChainSend ? emptySwapSearchParams : routeSearchParams
  const crossChainSendRequested = Boolean(crossChainSend)
  const publicPrivacySendRequested = searchParams.get('publicPrivacySend') === '1'
  const publicPrivacySwapType = publicPrivacySendRequested
    ? readPublicPrivacySwapType(searchParams)
    : undefined
  const crossChainWithdrawRequested = searchParams.has('crossChainWithdraw')
  const privateTransferRequested =
    searchParams.get('privateTransfer') === '1' ||
    publicPrivacySendRequested ||
    crossChainWithdrawRequested
  const autoReviewRequested = searchParams.get('review') === '1'
  const resumeApprovalId = searchParams.get('resumeApproval')
  const privateTransferRecipient = searchParams.get('recipient') ?? ''
  const privateTransferAmount = searchParams.get('amount') ?? ''
  const privateDestinationRequested = searchParams.get('privateDestination') === '1'
  const privateFundingRequestId = searchParams.get('privateFundingRequestId')
  const privateFundingDestinationChain = searchParams.get('destinationChain')
  const privateFundingDestinationAsset = searchParams.get('destinationAsset')
  const privateFundingMinimumRaw = searchParams.get('minimumOutputRaw')
  const privateFundingSuggestedOutputRaw = searchParams.get('suggestedOutputRaw')
  const privateFundingAmount = searchParams.get('amount') ?? ''
  const isPrivateFunding = Boolean(
    privateDestinationRequested && /^\d+$/.test(privateFundingDestinationChain ?? '')
  )
  const ordinarySwapRequested =
    !crossChainSendRequested && !privateTransferRequested && !isPrivateFunding
  const lockedAssetFlowRequested = isPrivateFunding || privateTransferRequested
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const {
    activeAccount: storageV2Account,
    loading: accountNetworksLoading,
    error: accountNetworksError,
    refresh: refreshAccountNetworks
  } = useActiveAccountNetworks({ retryOnError: ordinarySwapRequested })
  const effectiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: storageV2Account
  })
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const swapAccountScope = createSwapTokenPreferenceScope(
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork
  )
  const session = useSwapSession(
    entry,
    swapAccountScope,
    ordinarySwapRequested && !resumeApprovalId
  )
  const {
    state: draft,
    dispatch,
    saved: savedTokenSelection,
    hydrated: swapPreferencesHydrated
  } = session
  const shieldSwapSelected = draft.domain === 'shield'
  const selectedFundingSource =
    draft.selection && draft.selection.kind !== 'confidential'
      ? draft.selection.fundingSource
      : 'shielded'
  const selectedSourceAddress =
    draft.selection && draft.selection.kind !== 'confidential' ? draft.selection.address : undefined
  const [shieldZecPickerOpen, setShieldZecPickerOpen] = useState(false)
  const [shieldDestinationPickerOpen, setShieldDestinationPickerOpen] = useState(false)
  const [shieldPickerNetwork, setShieldPickerNetwork] = useState('all')
  const shieldPickerReady = useTokenSelectorReady(shieldZecPickerOpen)
  const shieldDestinationPickerReady = useTokenSelectorReady(shieldDestinationPickerOpen)
  const [{ reviewing: shieldReviewing, busy: shieldBusy }, setShieldFormState] = useState({
    reviewing: false,
    busy: false
  })
  const handleShieldFormStateChange = useCallback(
    (next: { readonly reviewing: boolean; readonly busy: boolean }) => {
      setShieldFormState(previous =>
        previous.reviewing === next.reviewing && previous.busy === next.busy ? previous : next
      )
    },
    []
  )
  const useEntryPair = !ordinarySwapRequested || draft.revision === 0 || Boolean(resumeApprovalId)
  const requestedSourceAssetId =
    crossChainSend?.draft.sourceAssetId ?? (useEntryPair ? searchParams.get('source') : null)
  const requestedDestinationAssetId =
    crossChainSend?.draft.destinationAssetId ??
    (useEntryPair ? searchParams.get('destination') : null)
  const requestedSendDestinationChainId = crossChainSend?.draft.destinationChainId ?? null
  const requestedCrossChainRecipient = crossChainSend?.draft.recipient ?? null
  const requestedCrossChainAmount = crossChainSend?.draft.amount ?? null
  const requestedCrossChainSourceMode = searchParams.get('sourceMode')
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
  const privateBalanceTransferRequested = Boolean(
    searchParams.get('balanceTransfer') === '1' && lockedAssetFlowRequested
  )
  const balanceAction = privateBalanceTransferRequested
    ? balanceTransferLabel(privateTransferRequested ? 'withdraw' : 'deposit')
    : null
  const balanceActionLabel = privateTransferRequested
    ? t('portfolio.withdraw')
    : t('portfolio.deposit')
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const currentWallet = useWalletStore(state => state.getCurrentWallet())
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const syncReadStatus = useZcashSyncReadStatus(currentNetwork, currentWalletId, currentAccountId)
  const syncState = useAccountDataStore(state =>
    currentWalletId ? state.getWalletSyncState(currentNetwork, currentWalletId) : null
  )
  const legacyHardwareWallet = useWalletStore(state =>
    isZcashHardwareKeySource(state.getCurrentWallet()?.keySource)
  )
  const enabledSwapChains = useMemo(
    () => storageV2Account?.networks.map(network => network.chain),
    [storageV2Account]
  )
  const accountDisplayName =
    storageV2Account?.accountDisplayName ??
    (currentWalletId && currentAccount
      ? getAccountDisplayName(
          currentWalletId,
          currentAccount.id,
          currentAccount.name,
          accountDisplayNames
        )
      : undefined)
  const crossChainSendDraft = crossChainSend
    ? resolveCrossChainSendDraft({
        network: currentNetwork,
        walletId: effectiveWalletId,
        accountId: effectiveAccountId,
        draft: crossChainSend.draft
      })
    : null
  const crossChainSendScopeMatches = crossChainSendDraft !== null
  const crossChainRouteDisplay = crossChainSendRequested
    ? resolveCrossChainSendRouteAssetDisplay({
        network: currentNetwork,
        sourceAssetId: requestedSourceAssetId,
        destinationAssetId: requestedDestinationAssetId,
        destinationChainId: requestedSendDestinationChainId
      })
    : null
  const accountNetworksReady =
    !accountNetworksLoading &&
    !accountNetworksError &&
    storageV2Account?.walletId === effectiveWalletId &&
    storageV2Account?.accountId === effectiveAccountId
  const crossChainWithdrawRoute = useMemo(
    () =>
      crossChainWithdrawRequested && accountNetworksReady
        ? resolveCrossChainPrivateWithdrawRoute(
            searchParams,
            storageV2Account,
            currentNetwork === 'mainnet'
          )
        : null,
    [
      crossChainWithdrawRequested,
      accountNetworksReady,
      searchParams,
      storageV2Account,
      currentNetwork
    ]
  )
  const hasManagedZcashDestination = Boolean(
    currentAccount?.addresses.shielded &&
    currentAccount.addresses.transparent &&
    currentWalletId === storageV2Account?.walletId &&
    currentAccountId === storageV2Account.accountId &&
    storageV2Account.networks.some(network => network.chain.family === 'zcash')
  )
  const isHardwareWallet =
    storageV2Account?.walletSource.kind === 'hardware' || legacyHardwareWallet
  const isLedgerWallet =
    storageV2Account?.walletSource.kind === 'hardware' &&
    storageV2Account.walletSource.hardware.vendor === 'ledger'
  const preferredFeeTier = useSettingsStore(state => state.feeTier)
  const setFeeTier = useSettingsStore(state => state.setFeeTier)
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const walletSourcesScope =
    effectiveWalletId && effectiveAccountId
      ? `${currentNetwork}:${effectiveWalletId}:${effectiveAccountId}:${chainEndpointRuntimeKey}`
      : null
  const portfolioSnapshot = usePortfolioSnapshot(effectiveWalletId, effectiveAccountId)
  const storeBalance = useZcashBalance(currentNetwork, effectiveWalletId, effectiveAccountId)
  const publicPrivacySendRoute =
    publicPrivacySendRequested && effectiveWalletId && effectiveAccountId && requestedSourceAssetId
      ? parsePublicPrivateSwapRoute(searchParams, {
          walletId: effectiveWalletId,
          accountId: effectiveAccountId,
          network: currentNetwork,
          assetId: requestedSourceAssetId
        })
      : null
  const publicPrivacySendRouteReady =
    !publicPrivacySendRequested || (currentNetwork === 'mainnet' && publicPrivacySendRoute !== null)
  const publicPrivacySendRecipient = publicPrivacySendRoute?.recipient

  const privateExecutionSupported = Boolean(
    supportsEvmPrivateExecution(storageV2Account?.walletSource) &&
    storageV2Account?.networks.some(
      network => network.chain.family === 'evm' && network.privateExecutionAddress
    )
  )
  const confidentialShieldAvailable =
    getShieldTransferChainIds(storageV2Account, currentNetwork === 'mainnet').length > 0
  const nativeZecConfidentialAvailable = hasNativeZecConfidentialSwapRoute(
    storageV2Account,
    currentNetwork,
    __ENABLED_CHAIN_FEATURE_FLAGS__
  )
  const nativeZecShieldAvailable = resolveShieldNativeZecSwapAvailable({
    network: currentNetwork,
    portfolio: null,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
    zcashAccountEnabled: Boolean(
      storageV2Account?.networks.some(network => network.chain.family === 'zcash')
    )
  })
  const hardwareVendor =
    storageV2Account?.walletSource.kind === 'hardware'
      ? storageV2Account.walletSource.hardware.vendor
      : undefined
  const zcashKeySource =
    hardwareVendor && isZcashHardwareKeySource(hardwareVendor)
      ? hardwareVendor
      : currentWallet?.keySource
  const availableBalanceDomains: BalanceDomain[] = [
    'public',
    ...(privateExecutionSupported ? (['private'] as const) : []),
    ...(confidentialShieldAvailable || (nativeZecShieldAvailable && nativeZecConfidentialAvailable)
      ? (['shield'] as const)
      : [])
  ]
  const walletActionMode = useWalletActionExecutionMode(
    privateExecutionSupported,
    effectiveWalletId,
    effectiveAccountId
  )
  const requestedBalanceDomain = searchParams.get('balanceDomain')
  const requestedSwapMode: QuoteDepositExecutionMode | null =
    requestedBalanceDomain === 'private'
      ? 'private'
      : requestedBalanceDomain === 'public'
        ? 'main'
        : requestedCrossChainSourceMode === 'main' || requestedCrossChainSourceMode === 'private'
          ? requestedCrossChainSourceMode
          : null
  const routeSourceMode =
    !privateTransferRequested &&
    !isPrivateFunding &&
    (requestedSourceAssetId || searchParams.has('balanceDomain')) &&
    requestedSwapMode &&
    searchParams.get('sourceWalletId') === effectiveWalletId &&
    searchParams.get('sourceAccountId') === effectiveAccountId
      ? requestedSwapMode
      : null
  const requestedSourceMode =
    publicPrivacySendRequested || crossChainSendRequested
      ? 'main'
      : draft.domain
        ? draft.domain === 'private'
          ? 'private'
          : 'main'
        : (routeSourceMode ?? walletActionMode.mode)
  const sourceMode: QuoteDepositExecutionMode =
    requestedSourceMode === 'private' && !privateExecutionSupported ? 'main' : requestedSourceMode
  const committedBalanceDomain: BalanceDomain = shieldSwapSelected
    ? 'shield'
    : sourceMode === 'private'
      ? 'private'
      : 'public'
  const withdrawConfirmState = location.state as {
    activityDomain?: unknown
    feeSelection?: unknown
    gasPayer?: unknown
  } | null
  const requestedActivityDomain = withdrawConfirmState?.activityDomain
  const lockedIncognitoTransferConfirm =
    privateBalanceTransferRequested &&
    ((privateTransferRequested && !publicPrivacySendRequested) || isPrivateFunding)
  const lockedWithdrawFeeSelection = (() => {
    if (!lockedIncognitoTransferConfirm || withdrawConfirmState?.feeSelection === undefined) {
      return null
    }
    try {
      return parseEvmFeeSelection(withdrawConfirmState.feeSelection)
    } catch {
      return null
    }
  })()
  const publicPrivacySendFeeSelection = (() => {
    if (!publicPrivacySendRequested || withdrawConfirmState?.feeSelection === undefined) {
      return null
    }
    try {
      return parseEvmFeeSelection(withdrawConfirmState.feeSelection)
    } catch {
      return null
    }
  })()
  const lockedWithdrawGasPayer =
    lockedIncognitoTransferConfirm &&
    (withdrawConfirmState?.gasPayer === 'token' || withdrawConfirmState?.gasPayer === 'station')
      ? withdrawConfirmState.gasPayer
      : null
  const publicPrivacySendGasPayer =
    publicPrivacySendRequested &&
    (withdrawConfirmState?.gasPayer === 'token' || withdrawConfirmState?.gasPayer === 'station')
      ? withdrawConfirmState.gasPayer
      : null
  const transferActivityDomain =
    privateBalanceTransferRequested &&
    (requestedActivityDomain === 'public' || requestedActivityDomain === 'private')
      ? requestedActivityDomain
      : privateTransferRequested && !publicPrivacySendRequested
        ? 'private'
        : 'public'
  const activityDomain = ordinarySwapRequested ? committedBalanceDomain : transferActivityDomain
  const sourceModeReady =
    !walletActionMode.loading ||
    publicPrivacySendRequested ||
    crossChainSendRequested ||
    draft.domain !== null ||
    routeSourceMode !== null
  const swapPreferenceScope =
    accountNetworksReady && (shieldSwapSelected || sourceModeReady) ? swapAccountScope : null
  const sharedSwapPair = useMemo(
    () => resolveSharedSwapPair(savedTokenSelection, enabledSwapChains),
    [savedTokenSelection, enabledSwapChains]
  )
  const defaultShieldZecSource: ShieldSwapZecSourceKind =
    nativeZecShieldAvailable &&
    nativeZecConfidentialAvailable &&
    (!confidentialShieldAvailable || isSameSwapAsset(ZEC_ZCASH_ASSET, sharedSwapPair.tokenInId))
      ? 'native-shielded'
      : 'intents'
  const shieldZecSource: ShieldSwapZecSourceKind =
    draft.selection?.kind === 'native-zec'
      ? `native-${draft.selection.fundingSource}`
      : draft.selection?.kind === 'confidential'
        ? 'intents'
        : defaultShieldZecSource
  const confidentialShieldSwapActive = shieldSwapSelected && shieldZecSource === 'intents'
  const shieldNativeZecSwap = shieldSwapSelected && !confidentialShieldSwapActive
  const selectionSwapChains = useMemo(
    () =>
      shieldNativeZecSwap
        ? createInitialProductChainRegistry(currentNetwork).list()
        : enabledSwapChains,
    [shieldNativeZecSwap, currentNetwork, enabledSwapChains]
  )
  const useSharedSwapPair =
    ordinarySwapRequested &&
    !(isLedgerWallet && shieldNativeZecSwap) &&
    (!useEntryPair || !searchParams.has('assetId')) &&
    !requestedSourceAssetId &&
    !requestedDestinationAssetId
  const restoreSavedSwapPair = useSharedSwapPair && !shieldSwapSelected
  const displaySharedPair = useMemo(() => {
    if (!useSharedSwapPair || !swapPreferencesHydrated || !swapAccountScope) return undefined
    if (
      !shieldSwapSelected &&
      sharedSwapPair.tokenInId &&
      isSameSwapAsset(sharedSwapPair.tokenInId, sharedSwapPair.tokenOutId)
    )
      return { ...sharedSwapPair, tokenOutId: null, tokenOutSymbol: undefined }
    return sharedSwapPair
  }, [
    useSharedSwapPair,
    swapPreferencesHydrated,
    swapAccountScope,
    shieldSwapSelected,
    sharedSwapPair
  ])
  const activeSharedPair = swapPreferenceScope ? displaySharedPair : undefined
  const confidentialPair =
    draft.pair ??
    (useEntryPair && !useSharedSwapPair
      ? {
          tokenInId: searchParams.get('assetId') ?? requestedSourceAssetId,
          tokenOutId: requestedDestinationAssetId
        }
      : displaySharedPair)
  const quoteMode = useSwapPreferences(state => state.quoteMode)
  const defaultSwapChainId =
    storageV2Account?.walletSource.kind === 'private-key'
      ? (storageV2Account.networks.find(
          network =>
            network.chain.id === useSettingsStore.getState().chainEndpointSettings.activeEvmChainId
        )?.chain.id ?? storageV2Account.networks[0]?.chain.id)
      : undefined
  const privateSwapChainId = privateExecutionSupported
    ? (storageV2Account?.networks.find(
        network => network.chain.id === 'eip155:1' && network.privateExecutionAddress
      )?.chain.id ??
      storageV2Account?.networks.find(
        network => network.chain.family === 'evm' && network.privateExecutionAddress
      )?.chain.id)
    : undefined
  const swap = useSwapState(
    lockedAssetFlowRequested ||
      crossChainSendRequested ||
      !ordinarySwapRequested ||
      !swapPreferencesHydrated
      ? null
      : swapPreferenceScope,
    {
      catalogScope: walletSourcesScope,
      allowSameZecAssetPair: shieldNativeZecSwap,
      sourceAssetId: requestedSourceAssetId,
      destinationAssetId:
        crossChainWithdrawRoute?.destinationAssetId ??
        privateFundingDestinationAsset ??
        (crossChainSendScopeMatches ? requestedDestinationAssetId : null),
      destinationApiChainId:
        crossChainWithdrawRoute?.destinationApiChainId ?? privateFundingDestinationChain,
      enabledChains: selectionSwapChains,
      enabledChainsError: accountNetworksError,
      savedSourceAssetId: activeSharedPair?.tokenInId,
      savedDestinationAssetId: activeSharedPair?.tokenOutId,
      defaultSourceChainId:
        isPrivateFunding && privateFundingDestinationChain
          ? `eip155:${privateFundingDestinationChain}`
          : shieldNativeZecSwap
            ? storageV2Account?.networks.find(network => network.chain.family === 'zcash')?.chain.id
            : !crossChainSendRequested &&
                !privateTransferRequested &&
                !isPrivateFunding &&
                !publicPrivacySendRequested &&
                sourceMode === 'private' &&
                !activeSharedPair
              ? privateSwapChainId
              : defaultSwapChainId
    },
    currentNetwork,
    ordinarySwapRequested && !confidentialShieldSwapActive,
    session
  )
  const { prices: cachedAssetPrices } = swap
  const sharedSourceMatches = shieldNativeZecSwap
    ? swap.isZecSource
    : !activeSharedPair?.tokenInId ||
      Boolean(swap.tokenIn && isSameSwapAsset(swap.tokenIn.assetId, activeSharedPair.tokenInId))
  const sharedDestinationMatches =
    !activeSharedPair?.tokenOutId ||
    Boolean(swap.tokenOut && isSameSwapAsset(swap.tokenOut.assetId, activeSharedPair.tokenOutId))
  const sharedPairMatches = sharedSourceMatches && sharedDestinationMatches
  const feeSyncScope = syncState?.isSyncing ? 'syncing' : 'idle'
  const zcashSyncActionStatus =
    swap.isZecSource && syncState?.isSyncing && syncReadStatus === 'available' ? (
      <ZcashSyncProgress className="mb-2 w-fit" showLabel {...syncState} />
    ) : null
  const { addRecentRecipientAddress } = useSwapPreferences()
  const { setResult } = useTransactionResultStore()
  const { sendTransaction } = useTransaction()

  const [viewStep, setViewStep] = useState<SwapViewStep>('input')
  const [approvalRecovery, setApprovalRecovery] = useState<{
    scope: string
    requestKey: string
    amountOut: string
    router?: string
    reuseQuote: boolean
    error: string | null
    approval?: SwapApprovalProgress
  } | null>(null)
  const recoveringApproval =
    viewStep === 'input' &&
    approvalRecovery !== null &&
    approvalRecovery.scope === walletSourcesScope
  const startedRecovery = useRef<typeof approvalRecovery>(null)
  const [quoteResult, setQuoteResult] = useState<RheaSwapQuoteView | null>(null)
  const [rheaReview, setRheaReview] = useState<RheaSwapReviewView | null>(null)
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
  const [liveQuoteKey, setLiveQuoteKey] = useState<string | null>(null)
  const [quoteRefreshTick, setQuoteRefreshTick] = useState(0)
  const [amountFocusToken, setAmountFocusToken] = useState(0)
  const [quoteRetryable, setQuoteRetryable] = useState(false)
  const [crossChainFeeCoverage, setCrossChainFeeCoverage] = useState<'cover' | 'deduct'>('deduct')
  const [isPreparingReview, setIsPreparingReview] = useState(false)
  const [sendPhase, setSendPhase] = useState<'idle' | 'checking-fee' | 'funding' | 'submitting'>(
    'idle'
  )
  const isSending = sendPhase !== 'idle'
  const feeConfirmationInFlight = useRef(false)
  const [isPrivateFundingSubmitting, setIsPrivateFundingSubmitting] = useState(false)
  const [transferPreparationError, setTransferPreparationError] = useState<string | null>(null)
  const [refreshedNativeFeeScope, setRefreshedNativeFeeScope] = useState<string | null>(null)
  const [swapFeeError, setSwapFeeError] = useState<{
    quoteHandle: string
    message: string
  } | null>(null)
  const [networkFeeTier, setNetworkFeeTier] = useState<NetworkFeeTier>(() =>
    lockedWithdrawFeeSelection?.kind === 'tier'
      ? lockedWithdrawFeeSelection.tier
      : publicPrivacySendFeeSelection?.kind === 'tier'
        ? publicPrivacySendFeeSelection.tier
        : DEFAULT_NETWORK_FEE_TIER
  )
  const [customReviewFee, setCustomReviewFee] = useState<{
    scope: string
    approval: boolean
    selection: EvmFeeSelection
  } | null>(null)
  const [sourceSelectorOpen, setSourceSelectorOpen] = useState(false)
  const [useCustomRecipient, setUseCustomRecipient] = useState(crossChainSendRequested)
  const restoredRecipientAssetId = useRef<string | null>(null)
  const [zecRecipientSelection, setZecRecipientSelection] = useState<{
    scope: string | null
    address: string
  }>({ scope: walletSourcesScope, address: '' })
  const [receiveTargetsSnapshot, setReceiveTargetsSnapshot] = useState<{
    scope: string | null
    value: AdditionalReceiveTargetsView | null
  }>(() => ({
    scope: walletSourcesScope,
    value: null
  }))
  const portfolio = portfolioSnapshot.model
  const receiveTargets =
    receiveTargetsSnapshot.scope === walletSourcesScope ? receiveTargetsSnapshot.value : null
  const sendSourceAssetId =
    crossChainSendRequested && requestedSourceAssetId
      ? requestedSourceAssetId
      : swap.tokenIn
        ? getCrossChainSendWalletAssetId(swap.tokenIn)
        : null
  const sendDestinationCandidates = useMemo(
    () =>
      crossChainSendRequested && sendSourceAssetId && storageV2Account
        ? getCrossChainSendDestinationCandidates({
            sourceChainId: sendSourceAssetId.split('/')[0],
            chains: storageV2Account.networks,
            enabledChainIds: storageV2Account?.networks.map(network => network.chain.id) ?? [],
            capabilities: CROSS_CHAIN_SEND_CAPABILITIES,
            enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
          })
        : [],
    [crossChainSendRequested, sendSourceAssetId, storageV2Account]
  )
  const sendDestinationSelectionScope = JSON.stringify([
    walletSourcesScope,
    requestedSourceAssetId,
    requestedDestinationAssetId,
    requestedSendDestinationChainId
  ])
  const [sendSupportRevision, refreshSendSupport] = useState(0)
  const sendSupportCacheKey = JSON.stringify([
    crossChainSendRequested,
    walletSourcesScope,
    swap.tokenIn?.tokenListChainId,
    sendDestinationCandidates.map(item => item.descriptor.tokenListChainId)
  ])
  useEffect(() => {
    const [enabled, , sourceChainId, destinationChainIds] = JSON.parse(sendSupportCacheKey) as [
      boolean,
      string | null,
      number | null,
      number[]
    ]
    if (!enabled || sourceChainId === null) return
    let cancelled = false
    void Promise.allSettled([
      rheaSwapClient.listTokens({ direction: 'from', tokenListChainIds: [sourceChainId] }),
      ...(destinationChainIds.length > 0
        ? [
            rheaSwapClient.listTokens({
              direction: 'cross-chain-to',
              tokenListChainIds: destinationChainIds
            })
          ]
        : [])
    ]).then(() => {
      if (!cancelled) refreshSendSupport(revision => revision + 1)
    })
    return () => {
      cancelled = true
    }
  }, [sendSupportCacheKey])
  const sendDestinationSupport = useMemo(
    () =>
      new Map(
        sendDestinationCandidates.map(item => [
          item.chain.chain.id,
          readEvmSendDestinationSupport({
            sourceAssetId: sendSourceAssetId,
            sourceToken: swap.tokenIn,
            destinationChainId: item.chain.chain.id,
            capabilities: CROSS_CHAIN_SEND_CAPABILITIES
          })
        ])
      ),
    [sendDestinationCandidates, sendSourceAssetId, swap.tokenIn, sendSupportRevision]
  )
  const [sendDestinationSelection, setSendDestinationSelection] = useState<{
    scope: string
    chainId: string
  } | null>(null)
  const selectedSendDestinationChainId =
    sendDestinationSelection?.scope === sendDestinationSelectionScope
      ? sendDestinationSelection.chainId
      : (requestedSendDestinationChainId ?? requestedDestinationAssetId?.split('/')[0] ?? null)
  const selectedSendDestination = sendDestinationCandidates.find(
    item => item.chain.chain.id === selectedSendDestinationChainId
  )
  useEffect(() => {
    setCrossChainFeeCoverage('deduct')
  }, [sendSourceAssetId, selectedSendDestinationChainId])
  const sendDestinationCatalogKey = JSON.stringify([
    walletSourcesScope,
    swap.tokenIn?.assetId,
    selectedSendDestinationChainId
  ])
  const [sendDestinationCatalogRevision, setSendDestinationCatalogRevision] = useState(0)
  const [sendDestinationCatalog, setSendDestinationCatalog] = useState<{
    key: string
    revision: number
    tokens: readonly RheaSwapToken[]
    failedChainIds: readonly number[]
  } | null>(null)
  useEffect(() => {
    if (!crossChainSendRequested || !selectedSendDestination) return
    let cancelled = false
    void rheaSwapClient
      .listTokens(
        {
          direction: 'cross-chain-to',
          tokenListChainIds: [selectedSendDestination.descriptor.tokenListChainId]
        },
        { refresh: sendDestinationCatalogRevision > 0 }
      )
      .then(catalog => {
        if (!cancelled)
          setSendDestinationCatalog({
            key: sendDestinationCatalogKey,
            revision: sendDestinationCatalogRevision,
            tokens: catalog.tokens,
            failedChainIds: catalog.failedChainIds
          })
      })
      .catch(() => {
        if (!cancelled)
          setSendDestinationCatalog({
            key: sendDestinationCatalogKey,
            revision: sendDestinationCatalogRevision,
            tokens: [],
            failedChainIds: [selectedSendDestination.descriptor.tokenListChainId]
          })
      })
    return () => {
      cancelled = true
    }
  }, [crossChainSendRequested, sendDestinationCatalogKey, sendDestinationCatalogRevision])
  const privateCatalogRequested =
    privateExecutionSupported &&
    (walletActionMode.mode === 'private' ||
      searchParams.get('balanceDomain') === 'private' ||
      requestedCrossChainSourceMode === 'private')
  const [nativeIntentsCatalog, setNativeIntentsCatalog] = useState<readonly SwapToken[]>([])
  const nativeIntentsCatalogScope = shieldSwapSelected
    ? `${effectiveWalletId}:${effectiveAccountId}`
    : null
  const [settledNativeIntentsCatalogScope, setSettledNativeIntentsCatalogScope] = useState<
    string | null
  >(null)
  const nativeIntentsCatalogSettled =
    nativeIntentsCatalogScope !== null &&
    nativeIntentsCatalogScope === settledNativeIntentsCatalogScope
  useEffect(() => {
    if (nativeIntentsCatalogScope === null) {
      setSettledNativeIntentsCatalogScope(null)
      setNativeIntentsCatalog([])
      return
    }
    let active = true
    let refreshed = false
    void swapTokenCatalogClient
      .readCached()
      .then(tokens => {
        if (active && !refreshed && tokens.length > 0) setNativeIntentsCatalog(tokens)
      })
      .catch(() => {})
    void swapTokenCatalogClient
      .refresh()
      .then(tokens => {
        refreshed = true
        if (active) setNativeIntentsCatalog(tokens)
      })
      .catch(error => {
        if (active) {
          console.error(error)
        }
      })
      .finally(() => {
        if (active) setSettledNativeIntentsCatalogScope(nativeIntentsCatalogScope)
      })
    return () => {
      active = false
    }
  }, [nativeIntentsCatalogScope, effectiveWalletId, effectiveAccountId])
  const nativeIntentsManagedAssets = useMemo(
    () => resolveManagedIntentsCatalog(nativeIntentsCatalog),
    [nativeIntentsCatalog]
  )
  const nativeConfidentialDestinations = useMemo(
    () =>
      shieldNativeZecSwap
        ? listShieldFundingAssets(
            portfolio,
            nativeIntentsManagedAssets,
            nativeIntentsCatalog,
            currentNetwork,
            { zcashOnly: isLedgerWallet }
          )
        : [],
    [
      shieldNativeZecSwap,
      isLedgerWallet,
      portfolio,
      nativeIntentsManagedAssets,
      nativeIntentsCatalog,
      currentNetwork
    ]
  )
  const nativeConfidentialDestinationTokens = useMemo(() => {
    const catalog = new Map(nativeIntentsCatalog.map(token => [token.assetId, token]))
    return nativeConfidentialDestinations.flatMap(asset => {
      const token = catalog.get(asset.managed.protocolAssetId)
      const formToken = token ? confidentialDestinationFormToken(asset, token) : null
      return formToken ? [formToken] : []
    })
  }, [nativeConfidentialDestinations, nativeIntentsCatalog])
  const shieldCatalogTokens = useMemo(
    () =>
      shieldSwapSelected
        ? nativeIntentsCatalog
        : mergeTokenCatalogs(
            privateCatalogRequested ? swap.sourceTokens : swap.sourceTokens.filter(isZecToken),
            privateCatalogRequested
              ? swap.crossChainDestinationTokens
              : swap.crossChainDestinationTokens.filter(isZecToken)
          ),
    [
      shieldSwapSelected,
      nativeIntentsCatalog,
      privateCatalogRequested,
      swap.sourceTokens,
      swap.crossChainDestinationTokens
    ]
  )
  const shieldManagedAssets = useMemo(
    () =>
      privateCatalogRequested || shieldPickerReady
        ? resolveManagedIntentsCatalog(shieldCatalogTokens)
        : [],
    [privateCatalogRequested, shieldPickerReady, shieldCatalogTokens]
  )
  const managedAssetsByChainAndProtocolId = useMemo(
    () =>
      new Map(
        shieldManagedAssets.map(asset => [`${asset.chainId}:${asset.protocolAssetId}`, asset])
      ),
    [shieldManagedAssets]
  )
  const shieldDisplayBalances = useMemo(() => shieldPortfolioBalances(portfolio), [portfolio])
  const shieldDestinationPickerRows = useMemo(
    () =>
      shieldDestinationPickerReady
        ? buildShieldDestinationPickerRows({
            options: nativeConfidentialDestinations,
            prices: cachedAssetPrices,
            balances: shieldDisplayBalances,
            network: currentNetwork
          })
        : [],
    [
      shieldDestinationPickerReady,
      nativeConfidentialDestinations,
      cachedAssetPrices,
      shieldDisplayBalances,
      currentNetwork
    ]
  )
  const shieldFundingCatalogTokens = useMemo(
    () => (shieldPickerReady ? shieldCatalogTokens : shieldCatalogTokens.filter(isZecToken)),
    [shieldCatalogTokens, shieldPickerReady]
  )
  const shieldFundingOptions = useMemo(
    () =>
      listShieldFundingAssets(
        portfolio,
        shieldPickerReady ? shieldManagedAssets : [],
        shieldFundingCatalogTokens,
        currentNetwork
      ),
    [portfolio, shieldManagedAssets, shieldFundingCatalogTokens, currentNetwork, shieldPickerReady]
  )
  const shieldSourceChoices = useMemo(() => {
    const funded = shieldFundingSources(shieldFundingOptions, shieldDisplayBalances)
    const fundedIds = new Set(funded.map(asset => asset.asset.asset.id))
    return [
      ...funded,
      ...shieldFundingOptions.filter(asset => !fundedIds.has(asset.asset.asset.id))
    ]
  }, [shieldFundingOptions, shieldDisplayBalances])
  const shieldZecSourceOption = useMemo(
    () =>
      buildShieldSwapZecSourceOption({
        network: currentNetwork,
        sources: shieldSourceChoices,
        balances: shieldDisplayBalances
      }),
    [currentNetwork, shieldSourceChoices, shieldDisplayBalances]
  )
  const nativeZecAssetId = resolveRheaSwapCanonicalAssetId(ZEC_ZCASH_ASSET, currentNetwork)
  const walletZecPrice = nativeZecAssetId
    ? findAssetPrice(cachedAssetPrices, nativeZecAssetId)?.priceUsd
    : undefined
  const zcashOptions = useZcashFundingOptions(
    storeBalance,
    currentAccount?.addresses,
    zcashKeySource,
    currentNetwork,
    nativeZecShieldAvailable && !isHardwareWallet && !currentWallet?.privateKeyScope
  )
  const { sources: zecSourceRows, destinations: zecDestinationRows } = useMemo(
    () =>
      buildZcashSwapRows(
        nativeZecShieldAvailable || publicPrivacySendRequested ? zcashOptions : [],
        storeBalance,
        currentNetwork,
        walletZecPrice
      ),
    [
      nativeZecShieldAvailable,
      publicPrivacySendRequested,
      zcashOptions,
      storeBalance,
      currentNetwork,
      walletZecPrice
    ]
  )
  const shieldPickerRows = useMemo((): readonly ShieldTokenPickerItem[] => {
    return [
      ...zecSourceRows,
      ...(shieldZecSourceOption ? [{ ...shieldZecSourceOption, priceUsd: walletZecPrice }] : []),
      ...shieldSourceChoices
        .filter(asset => asset.managed.protocolAssetId !== ZEC_ZCASH_ASSET)
        .map(asset => ({
          key: asset.asset.asset.id,
          assetId: asset.asset.asset.id,
          symbol: asset.asset.metadata.symbol,
          contractAddress: asset.asset.asset.reference,
          searchTerms: [asset.asset.metadata.name],
          iconUrl: asset.asset.metadata.iconUrl,
          chainName: asset.chain.chain.displayName,
          chainId: asset.chain.chain.id,
          badgeBlockchain: resolveChainIconAlias(
            asset.chain.chain.family,
            asset.chain.chain.displayName,
            asset.chain.chain.id
          ),
          availableRaw: shieldFundingAvailableRaw(asset, shieldDisplayBalances),
          decimals: asset.asset.metadata.decimals,
          priceUsd: findAssetPrice(cachedAssetPrices, asset.asset.asset.id)?.priceUsd
        }))
    ]
  }, [
    zecSourceRows,
    shieldZecSourceOption,
    shieldSourceChoices,
    shieldDisplayBalances,
    cachedAssetPrices,
    walletZecPrice
  ])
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
  const [preparedQuoteTransfer, setPreparedQuoteTransfer] =
    useState<PreparedQuoteDepositTransfer | null>(null)
  const [stationEvmEstimate, setStationEvmEstimate] = useState<RheaEvmFeeEstimate | null>(null)
  const [rheaSigningReview, setRheaSigningReview] = useState<PendingRheaSigningReview | null>(null)
  const [submittedApproval, setSubmittedApproval] = useState<SubmittedSwapApproval | null>(null)
  const [combinedApprovalContext, setCombinedApprovalContext] = useState<{
    network: Pick<SwapApprovalProgress, 'chainId' | 'networkName'>
    quoteHandle: string
  } | null>(null)
  const combinedApprovalNetwork = combinedApprovalContext?.network
  const loggedApprovalFailures = useRef(new Set<string>())
  const [approvalError, setApprovalError] = useState<SwapApprovalError | null>(null)
  const [backgroundCombinedProgress, setBackgroundCombinedProgress] =
    useState<CombinedEvmSwapProgress | null>(null)
  const [approvalToRestore, setApprovalToRestore] = useState<{
    record: SwapApprovalContinuation
    graph: TransactionGraph
  } | null>(null)
  const restoredApprovalId = useRef<string | null>(null)
  const [pendingRheaEvmAfterApproval, setPendingRheaEvmAfterApproval] =
    useState<PendingRheaEvmAfterApproval | null>(null)
  const pendingQuoteTransfer = useRef<PreparedQuoteDepositTransfer | null>(null)
  const pendingRheaSigningQuote = useRef<Readonly<{
    kind: PendingRheaSigningReview['kind']
    quoteHandle: string
  }> | null>(null)
  const activeScopeRef = useRef<string | null | undefined>(undefined)
  const quoteRequestSequence = useRef(0)
  const preparingReview = useRef(false)
  const lastRequestedQuoteKey = useRef<string | null>(null)
  const reviewAfterQuoteRefresh = useRef<SwapQuoteRefreshTarget | null>(null)
  const prepareRequoteKey = useRef<string | null>(null)
  const initializedPrivateFundingScope = useRef<string | null>(null)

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
  const autoReviewStartedScope = useRef<string | null>(null)
  const setSourceMode = useCallback(
    (mode: QuoteDepositExecutionMode) => {
      if (mode === 'private' && !privateExecutionSupported) return
      dispatch({ type: 'domain', domain: mode === 'private' ? 'private' : 'public' })
    },
    [privateExecutionSupported, dispatch]
  )
  const destinationWalletActionMode = useWalletActionExecutionMode(
    privateExecutionSupported,
    effectiveWalletId,
    effectiveAccountId
  )

  useEffect(() => {
    if (!resumeApprovalId || !effectiveWalletId || !effectiveAccountId || crossChainSendRequested)
      return
    let cancelled = false
    restoredApprovalId.current = null
    setApprovalToRestore(null)
    void swapApprovalContinuationClient
      .get(resumeApprovalId)
      .then(async record => {
        if (
          !record ||
          record.network !== currentNetwork ||
          record.walletId !== effectiveWalletId ||
          record.accountId !== effectiveAccountId
        )
          throw new Error('Swap continuation is unavailable. Start a new Swap.')
        const graph = await new IndexedDbTransactionRepository().get(
          {
            keyDomainId: parseKeyDomainId(record.walletId),
            accountId: parseAccountId(record.accountId)
          },
          parseTransactionId(record.transactionId)
        )
        if (!graph) throw new Error('Approval transaction is unavailable')
        if (!cancelled) {
          if (record.purpose === 'public-private-send' && !publicPrivacySendRequested) {
            const route = new URL(
              buildPublicPrivateSendPath({
                assetId: record.sourceAssetId,
                recipient: record.recipientAddress,
                amount: record.amountIn,
                walletId: record.walletId,
                accountId: record.accountId,
                network: record.network
              }),
              'https://wallet.invalid'
            )
            route.searchParams.delete('review')
            route.searchParams.set('resumeApproval', record.transactionId)
            navigate(`${route.pathname}${route.search}`, { replace: true })
          }
          setApprovalToRestore({ record, graph })
        }
      })
      .catch(error => {
        if (!cancelled) {
          console.error(error)
          swap.setQuoteError(t('swap.resumeFailed'))
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    resumeApprovalId,
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    crossChainSendRequested,
    publicPrivacySendRequested,
    navigate
  ])

  useEffect(() => {
    let cancelled = false
    setReceiveTargetsSnapshot({ scope: walletSourcesScope, value: null })
    if (!effectiveWalletId || !effectiveAccountId) {
      setReceiveTargetsLoading(false)
      return () => {
        cancelled = true
      }
    }
    setReceiveTargetsLoading(true)
    void traceDebugStage(walletSourcesTraceId, 'load-receive-targets', () =>
      receiveTargetsClient.getAdditionalTargets({
        keyDomainId: effectiveWalletId,
        accountId: effectiveAccountId
      })
    )
      .then(targets => {
        if (!cancelled) setReceiveTargetsSnapshot({ scope: walletSourcesScope, value: targets })
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReceiveTargetsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [effectiveWalletId, effectiveAccountId, walletSourcesScope, walletSourcesTraceId])

  const refreshShieldPortfolio = useCallback(async () => {
    if (!walletSourcesScope) return
    setManualPortfolioRefreshScope(walletSourcesScope)
    try {
      await portfolioSnapshot.refresh(true, { forceDiscovery: true })
    } catch {
      // The portfolio keeps its cached balances and exposes failures to the active form.
    } finally {
      setManualPortfolioRefreshScope(current => (current === walletSourcesScope ? null : current))
    }
  }, [walletSourcesScope, portfolioSnapshot.refresh])

  const walletSourceQuoteTarget = useMemo(
    () =>
      !swap.isZecSource && swap.tokenIn && portfolio
        ? resolveWalletQuoteReceiveTarget(swap.tokenIn, portfolio, receiveTargets)
        : null,
    [swap.isZecSource, swap.tokenIn, portfolio, receiveTargets]
  )
  const walletOwnedSourceBase = useMemo(
    () =>
      !swap.isZecSource && swap.tokenIn && portfolio
        ? resolveWalletOwnedQuoteAsset(swap.tokenIn, portfolio, receiveTargets)
        : null,
    [swap.isZecSource, swap.tokenIn, portfolio, receiveTargets]
  )
  const sourcePrivateExecutionAddress = useMemo(
    () =>
      privateExecutionSupported && walletSourceQuoteTarget?.kind === 'evm'
        ? storageV2Account?.networks.find(
            network => network.chain.id === walletSourceQuoteTarget.chain.id
          )?.privateExecutionAddress
        : undefined,
    [privateExecutionSupported, storageV2Account, walletSourceQuoteTarget]
  )
  const mainWalletOwnedSource = useMemo(
    () =>
      walletOwnedSourceBase
        ? selectWalletOwnedQuoteAssetExecution(
            walletOwnedSourceBase,
            'main',
            undefined,
            storageV2Account?.walletSource.kind === 'private-key' ||
              storageV2Account?.walletSource.kind === 'hardware'
          )
        : null,
    [storageV2Account?.walletSource.kind, walletOwnedSourceBase]
  )
  const privateWalletOwnedSource = useMemo(
    () =>
      walletOwnedSourceBase
        ? selectWalletOwnedQuoteAssetExecution(
            walletOwnedSourceBase,
            'private',
            sourcePrivateExecutionAddress
          )
        : null,
    [sourcePrivateExecutionAddress, walletOwnedSourceBase]
  )
  const executionSourceMode: QuoteDepositExecutionMode = publicPrivacySendRequested
    ? 'main'
    : privateTransferRequested && privateExecutionSupported
      ? 'private'
      : !isPrivateFunding &&
          sourceMode === 'private' &&
          (walletOwnedSourceBase?.family === 'evm' || swap.isZecSource)
        ? 'private'
        : resolveSwapExecutionSourceMode({
            requestedMode: sourceMode,
            isPrivateFunding,
            sourceFamily: walletOwnedSourceBase?.family ?? null,
            privateSourceAvailable: Boolean(privateWalletOwnedSource)
          })
  const privateSwapRequested =
    !crossChainSendRequested &&
    !privateTransferRequested &&
    !isPrivateFunding &&
    !publicPrivacySendRequested &&
    !shieldSwapSelected &&
    sourceMode === 'private'
  const fundingSource = resolveShieldDomainZecFundingSource({
    isZecSource: swap.isZecSource,
    selectedFundingSource,
    privateSwapRequested,
    publicPrivacySendRequested,
    publicPrivacyFundingSource: publicPrivacySendRoute?.fundingSource
  })
  const requestedAddress =
    publicPrivacySendRoute?.sourceAddress ??
    (selectedFundingSource === fundingSource ? selectedSourceAddress : undefined)
  const selectedSource = zecSourceRows.find(
    row =>
      row.zcashFundingSource === fundingSource &&
      (!requestedAddress || row.option.address === requestedAddress)
  )
  const swapFundingSource = selectedSource?.zcashFundingSource
  const zcashSourceAddress = selectedSource?.option.address
  const zcashFundingBalance = selectedSource?.option ?? getFundingBalance(null, fundingSource)
  const zcashAvailableBalance = zcashFundingBalance.available
  const setDestinationMode = destinationWalletActionMode.setMode
  const privateFundingQuotePurpose = privateFundingRequestId
    ? 'confidential-funding'
    : 'public-private-move'
  const quotePurpose = crossChainWithdrawRequested
    ? 'private-cross-chain-withdraw'
    : publicPrivacySendRequested
      ? 'public-private-send'
      : privateSwapRequested && executionSourceMode === 'private'
        ? 'private-swap'
        : privateTransferRequested
          ? 'private-transfer'
          : crossChainSendRequested && executionSourceMode === 'private'
            ? 'private-cross-chain-send'
            : crossChainSendRequested
              ? 'public-cross-chain-send'
              : isPrivateFunding
                ? privateFundingQuotePurpose
                : 'wallet-swap'
  const zcashQuoteFundingSource =
    swap.isZecSource &&
    (quotePurpose === 'wallet-swap' ||
      quotePurpose === 'private-swap' ||
      quotePurpose === 'public-private-send')
      ? swapFundingSource
      : undefined
  const crossChainPrivateSourceUnavailable =
    crossChainSendRequested &&
    sourceMode === 'private' &&
    walletOwnedSourceBase?.family === 'evm' &&
    !privateWalletOwnedSource &&
    !walletSourcesLoading
  const walletOwnedSource =
    crossChainSendRequested &&
    sourceMode === 'private' &&
    walletOwnedSourceBase?.family === 'evm' &&
    !privateWalletOwnedSource
      ? null
      : executionSourceMode === 'private'
        ? privateWalletOwnedSource
        : mainWalletOwnedSource
  const gasStationSourceAddress =
    walletOwnedSource?.family === 'evm' ? walletOwnedSource.refundAddress : ''
  const gasStationChainId =
    walletOwnedSource?.family === 'evm' ? walletOwnedSource.chain.chain.id : ''
  const gasStationCatalog = useGasStationCatalog({
    chainId: gasStationChainId,
    family: walletOwnedSource?.family
  })
  const gasStationSupported = gasStationCatalog.supported
  const gas = useGasStationPayment({
    active:
      viewStep === 'review' ||
      (((ordinarySwapRequested && !confidentialShieldSwapActive) ||
        crossChainSendRequested ||
        publicPrivacySendRequested) &&
        viewStep === 'input'),
    intentKey: quoteResult?.quoteHandle ?? liveQuoteKey ?? '',
    chainId: gasStationChainId,
    preferStation:
      lockedWithdrawGasPayer === 'station' ||
      preferGasStationWhenNativeEmpty({
        family: walletOwnedSource?.family,
        assetKind: walletOwnedSource?.asset.asset.kind,
        nativeAvailableRaw: walletOwnedSource?.networkFeeAsset.balance.availableRaw
      }),
    requestedPayer: lockedWithdrawGasPayer,
    initialPayer: publicPrivacySendGasPayer
  })
  const maximumPriceUsd = swap.isZecSource
    ? walletZecPrice
    : walletOwnedSource
      ? findAssetPrice(cachedAssetPrices, walletOwnedSource.asset.asset.id)?.priceUsd
      : undefined
  const { maxSelected, selectableAmount, selectMaximum, clearMaximum } = useMaximumSelection({
    scope: walletSourcesScope ?? currentNetwork,
    priceUsd: maximumPriceUsd,
    initialSelected: searchParams.get('maximum') === '1',
    reserve: swap.isZecSource
      ? {
          family: 'zcash',
          availableRaw:
            storeBalance && zcashSourceAddress
              ? parseDisplayUnitAmount(zcashFundingBalance.available, ZEC_DECIMALS)
              : null,
          decimals: ZEC_DECIMALS
        }
      : walletOwnedSource
        ? {
            family: walletOwnedSource.family,
            availableRaw: walletOwnedSource.asset.balance.availableRaw,
            decimals: walletOwnedSource.asset.metadata.decimals,
            payFeeFromAsset: walletOwnedSource.asset.asset.kind === 'native'
          }
        : undefined,
    amount: swap.amountIn,
    onAmountChange: amount => {
      reviewAfterQuoteRefresh.current = null
      swap.updateAmountIn(amount)
    }
  })
  const walletSwapSourceTokens = useMemo(() => {
    const startedAt = performance.now()
    const tokens = listWalletSwapSourceTokens(swap.sourceTokens, portfolio, receiveTargets, {
      includeZcash: hasManagedZcashDestination
    })
    const available = isPrivateFunding
      ? filterConfidentialFundingSourceTokens(tokens, portfolio, receiveTargets)
      : tokens
    logDebugTiming(
      walletSourcesTraceId,
      `source-map catalog=${swap.sourceTokens.length} mapped=${available.length}`,
      startedAt
    )
    return available
  }, [
    isPrivateFunding,
    swap.sourceTokens,
    portfolio,
    receiveTargets,
    hasManagedZcashDestination,
    walletSourcesTraceId
  ])
  const walletSwapSourceBalances = useMemo<ReadonlyMap<string, string>>(() => {
    const startedAt = performance.now()
    const balances = buildWalletSwapSourceBalances({
      tokens: walletSwapSourceTokens,
      portfolio,
      receiveTargets,
      zcashAvailable: zcashAvailableBalance,
      evmExecutionMode: isPrivateFunding ? 'main' : executionSourceMode
    })
    logDebugTiming(walletSourcesTraceId, `source-balances mapped=${balances.size}`, startedAt)
    return balances
  }, [
    executionSourceMode,
    isPrivateFunding,
    portfolio,
    receiveTargets,
    zcashAvailableBalance,
    walletSwapSourceTokens,
    walletSourcesTraceId
  ])
  const isZecDestination = isZecToken(swap.tokenOut)
  const zecDestinationType =
    privateSwapRequested && isZecDestination ? 'shielded' : swap.addressType
  const privateExecutionAddresses = useMemo(
    () =>
      new Map(
        privateExecutionSupported
          ? (storageV2Account?.networks.flatMap(network =>
              network.privateExecutionAddress
                ? [[network.chain.id, network.privateExecutionAddress] as const]
                : []
            ) ?? [])
          : []
      ),
    [privateExecutionSupported, storageV2Account?.networks]
  )
  const supportsPrivateDestination = useCallback(
    (token: RheaSwapToken, mode: QuoteDepositExecutionMode = 'private') =>
      isPrivateSwapDestinationSupported(
        token,
        portfolio,
        receiveTargets,
        privateExecutionAddresses,
        mode,
        hasManagedZcashDestination ? currentAccount?.addresses : undefined
      ),
    [
      portfolio,
      receiveTargets,
      privateExecutionAddresses,
      hasManagedZcashDestination,
      currentAccount?.addresses
    ]
  )
  const privateSwapDestinationCatalogs = useMemo(() => {
    if (!privateSwapRequested) return { sameChain: [], crossChain: [] }
    const eligible = (tokens: readonly RheaSwapToken[]) =>
      filterSwapDestinationTokens(tokens, 'basic').filter(
        token =>
          (isZecToken(token) || /^[1-9]\d*$/.test(token.rheaChainId)) &&
          (supportsPrivateDestination(token, 'main') ||
            supportsPrivateDestination(token, 'private'))
      )
    return {
      sameChain: eligible(swap.sourceTokens),
      crossChain: [
        ...eligible(swap.crossChainDestinationTokens),
        ...(swap.tokenOut ? eligible([swap.tokenOut]) : [])
      ]
    }
  }, [
    privateSwapRequested,
    swap.sourceTokens,
    swap.crossChainDestinationTokens,
    swap.tokenOut,
    supportsPrivateDestination
  ])
  const isSelectablePrivateSource = useCallback(
    (token: RheaSwapToken) => {
      if (isZecToken(token))
        return Boolean(
          hasManagedZcashDestination &&
          currentAccount?.addresses.shielded &&
          !getFundingSourceUnavailableReason(currentWallet?.keySource, 'shielded')
        )
      if (!portfolio) return false
      const source = resolveWalletOwnedQuoteAsset(token, portfolio, receiveTargets)
      const target = resolveWalletQuoteReceiveTarget(token, portfolio, receiveTargets)
      const privateAddress =
        target?.kind === 'evm' ? privateExecutionAddresses.get(target.chain.id) : undefined
      if (
        target?.kind !== 'evm' ||
        !privateAddress ||
        !/^0x[0-9a-fA-F]{40}$/.test(privateAddress) ||
        privateAddress.toLowerCase() === target.address.toLowerCase()
      )
        return false
      if (source)
        return Boolean(selectWalletOwnedQuoteAssetExecution(source, 'private', privateAddress))
      // Selection may register this token; execution still requires its refreshed private balance.
      const managed =
        managedAssetsByChainAndProtocolId.get(`${target.chain.id}:${token.assetId}`) ??
        resolveManagedIntentsCatalogAsset([token], token.assetId)
      return managed?.management === 'evm' && managed.chainId === target.chain.id
    },
    [
      portfolio,
      receiveTargets,
      privateExecutionAddresses,
      managedAssetsByChainAndProtocolId,
      hasManagedZcashDestination,
      currentAccount?.addresses.shielded,
      currentWallet?.keySource
    ]
  )
  const privateSwapSourceTokens = useMemo(
    () => (privateSwapRequested ? swap.sourceTokens.filter(isSelectablePrivateSource) : []),
    [privateSwapRequested, swap.sourceTokens, isSelectablePrivateSource]
  )
  const privateWalletSwapSourceTokens = useMemo(
    () => (privateSwapRequested ? walletSwapSourceTokens.filter(isSelectablePrivateSource) : []),
    [privateSwapRequested, walletSwapSourceTokens, isSelectablePrivateSource]
  )
  const preferredSwapSourceAssetId = useMemo(
    () =>
      getDefaultSwapSourceAssetId(
        privateSwapRequested ? privateSwapSourceTokens : swap.sourceTokens
      ),
    [privateSwapRequested, privateSwapSourceTokens, swap.sourceTokens]
  )
  const selectedEvmAsset = useMemo(
    () =>
      swap.tokenIn ? resolveManagedIntentsCatalogAsset([swap.tokenIn], swap.tokenIn.assetId) : null,
    [swap.tokenIn]
  )
  useEffect(() => {
    if (
      !selectedEvmAsset ||
      selectedEvmAsset.management !== 'evm' ||
      !portfolio ||
      portfolio.assets.some(asset => asset.asset.id === selectedEvmAsset.assetId) ||
      !effectiveWalletId ||
      !effectiveAccountId ||
      !walletSourcesScope
    ) {
      selectedAssetRegistrationKey.current = null
      selectedAssetRegistrationAttempts.current = null
      if (selectedAssetRegistrationTimer.current !== null) {
        window.clearTimeout(selectedAssetRegistrationTimer.current)
        selectedAssetRegistrationTimer.current = null
      }
      return
    }
    const registrationKey = `${walletSourcesScope}:${selectedEvmAsset.assetId}`
    if (selectedAssetRegistrationAttempts.current?.key !== registrationKey) {
      if (selectedAssetRegistrationTimer.current !== null) {
        window.clearTimeout(selectedAssetRegistrationTimer.current)
        selectedAssetRegistrationTimer.current = null
      }
      selectedAssetRegistrationAttempts.current = { key: registrationKey, count: 0 }
    }
    if (selectedAssetRegistrationKey.current === registrationKey) return
    selectedAssetRegistrationKey.current = registrationKey
    selectedAssetRegistrationAttempts.current.count += 1
    const bundledAsset = isBundledWalletAsset(selectedEvmAsset.assetId)
    void (
      bundledAsset
        ? Promise.resolve()
        : intentsAssetManagerClient.ensureSelectedEvmAsset(selectedEvmAsset)
    )
      .then(async () => {
        if (
          selectedAssetRegistrationKey.current !== registrationKey ||
          activeScopeRef.current !== walletSourcesScope ||
          useWalletStore.getState().currentNetwork !== currentNetwork
        )
          return null
        await portfolioSnapshot.refresh(true, { chainIds: [selectedEvmAsset.chainId] })
        return portfolioSnapshot.readLatest()
      })
      .then(refreshed => {
        if (bundledAsset) return
        if (
          selectedAssetRegistrationKey.current !== registrationKey ||
          activeScopeRef.current !== walletSourcesScope ||
          useWalletStore.getState().currentNetwork !== currentNetwork
        )
          return
        if (!refreshed?.assets.some(asset => asset.asset.id === selectedEvmAsset.assetId)) {
          throw new Error('Selected token balance is temporarily unavailable')
        }
      })
      .catch(() => {
        if (
          selectedAssetRegistrationKey.current !== registrationKey ||
          activeScopeRef.current !== walletSourcesScope ||
          useWalletStore.getState().currentNetwork !== currentNetwork
        )
          return
        const attempts = selectedAssetRegistrationAttempts.current
        if (attempts?.key !== registrationKey || attempts.count >= 3) return
        selectedAssetRegistrationTimer.current = window.setTimeout(() => {
          selectedAssetRegistrationTimer.current = null
          if (
            selectedAssetRegistrationKey.current !== registrationKey ||
            activeScopeRef.current !== walletSourcesScope ||
            useWalletStore.getState().currentNetwork !== currentNetwork
          )
            return
          selectedAssetRegistrationKey.current = null
          setAssetRegistrationRetry(value => value + 1)
        }, attempts.count * 1500)
      })
  }, [
    selectedEvmAsset,
    portfolio,
    effectiveWalletId,
    effectiveAccountId,
    walletSourcesScope,
    currentNetwork,
    portfolioSnapshot.refresh,
    portfolioSnapshot.readLatest,
    assetRegistrationRetry
  ])
  const swapRefreshChainId = resolveSwapRefreshChainId(swap.tokenIn, receiveTargets)
  useEffect(() => {
    if (!swapRefreshChainId || !walletSourcesScope) return
    void portfolioSnapshot.refresh(false, { chainIds: [swapRefreshChainId] })
  }, [swapRefreshChainId, walletSourcesScope, portfolioSnapshot.refresh])
  const walletDestinationTarget = useMemo(
    () =>
      !isZecDestination && swap.tokenOut && portfolio
        ? resolveWalletQuoteReceiveTarget(swap.tokenOut, portfolio, receiveTargets)
        : null,
    [isZecDestination, swap.tokenOut, portfolio, receiveTargets]
  )
  const destinationPrivateExecutionAddress = useMemo(
    () =>
      privateExecutionSupported && walletDestinationTarget?.kind === 'evm'
        ? storageV2Account?.networks.find(
            network => network.chain.id === walletDestinationTarget.chain.id
          )?.privateExecutionAddress
        : undefined,
    [privateExecutionSupported, storageV2Account, walletDestinationTarget]
  )
  const destinationMode: QuoteDepositExecutionMode = crossChainWithdrawRequested
    ? 'main'
    : ordinarySwapRequested
      ? executionSourceMode
      : destinationPrivateExecutionAddress &&
          swap.tokenOut &&
          supportsPrivateDestination(swap.tokenOut)
        ? destinationWalletActionMode.mode
        : 'main'
  const privateFundingDestinationToken = useMemo(
    () =>
      isPrivateFunding
        ? resolveConfidentialFundingDestinationToken({
            tokens: swap.destinationTokens,
            destinationChain: privateFundingDestinationChain,
            destinationAsset: privateFundingDestinationAsset,
            portfolio,
            receiveTargets
          })
        : null,
    [
      isPrivateFunding,
      privateFundingDestinationAsset,
      privateFundingDestinationChain,
      portfolio,
      receiveTargets,
      swap.destinationTokens
    ]
  )

  const managedDestinationAddress = isZecDestination
    ? zcashOptions.find(option => option.type === zecDestinationType)?.address
    : ordinarySwapRequested && destinationMode === 'private'
      ? walletDestinationTarget?.kind === 'evm' &&
        swap.tokenOut &&
        supportsPrivateDestination(swap.tokenOut, 'private')
        ? destinationPrivateExecutionAddress
        : undefined
      : (isPrivateFunding || destinationMode === 'private') &&
          walletDestinationTarget?.kind === 'evm'
        ? destinationPrivateExecutionAddress
        : walletDestinationTarget?.address
  const requiresRecipientAddress =
    crossChainSendRequested ||
    (!isPrivateFunding &&
      !ordinarySwapRequested &&
      (isZecDestination
        ? !hasManagedZcashDestination || useCustomRecipient
        : !walletDestinationTarget || useCustomRecipient))
  const unsupportedPrivateDestination = Boolean(
    swap.tokenOut &&
    (privateSwapRequested
      ? (!isZecDestination && !/^[1-9]\d*$/.test(swap.tokenOut.rheaChainId)) ||
        !supportsPrivateDestination(swap.tokenOut, destinationMode)
      : !useCustomRecipient &&
        destinationWalletActionMode.mode === 'private' &&
        destinationPrivateExecutionAddress &&
        !supportsPrivateDestination(swap.tokenOut))
  )
  const privateDestinationSelectionRequested =
    isPrivateFunding ||
    executionSourceMode === 'private' ||
    (!useCustomRecipient && destinationMode === 'private') ||
    unsupportedPrivateDestination
  const scopedZecRecipient = resolveScopedSwapZcashRecipient(
    zecRecipientSelection,
    walletSourcesScope,
    currentNetwork,
    publicPrivacySendRequested ? 'transparent' : undefined
  )
  const recipientError =
    isZecDestination && requiresRecipientAddress ? scopedZecRecipient.error : null
  const resolvedRecipientAddress = crossChainWithdrawRequested
    ? (crossChainWithdrawRoute?.recipient ?? '')
    : requiresRecipientAddress
      ? isZecDestination
        ? scopedZecRecipient.address
        : swap.recipientAddress
      : managedDestinationAddress || ''
  const publicPrivacySendRecipientReady =
    !publicPrivacySendRequested ||
    (publicPrivacySendRoute !== null &&
      (swap.isZecSource
        ? resolvedRecipientAddress === publicPrivacySendRoute.recipient
        : resolvedRecipientAddress.toLowerCase() ===
          publicPrivacySendRoute.recipient.toLowerCase()))
  const resolvedRefundAddress = swap.isZecSource
    ? (selectedSource?.refundAddress ?? '')
    : !isPrivateFunding && executionSourceMode === 'private'
      ? walletOwnedSource?.refundAddress || ''
      : walletSourceQuoteTarget?.address || ''
  const publicPrivacySendFundingReady =
    !publicPrivacySendRequested ||
    (swap.isZecSource
      ? selectedSource !== undefined && swapFundingSource === publicPrivacySendRoute?.fundingSource
      : walletOwnedSource?.family === 'evm' &&
        walletOwnedSource.refundAddress.toLowerCase() === resolvedRefundAddress.toLowerCase())
  const reverseSavedPublicPair = restoreSavedSwapPair && sourceMode === 'main'
  const displayedSourceId = displaySharedPair?.tokenInId
  const displayedDestinationId = displaySharedPair?.tokenOutId
  const displayedSourceToken =
    sharedSourceMatches &&
    (!displayedSourceId || isSameSwapAsset(displayedSourceId, swap.tokenIn?.assetId))
      ? swap.tokenIn
      : null
  const displayedDestinationToken =
    sharedDestinationMatches &&
    (!displayedDestinationId || isSameSwapAsset(displayedDestinationId, swap.tokenOut?.assetId))
      ? swap.tokenOut
      : null
  const hasDisplayedPair = Boolean(
    swapAccountScope &&
    displayedSourceId &&
    displayedDestinationId &&
    !isSameSwapAsset(displayedSourceId, displayedDestinationId)
  )
  const reverseUnavailableReason =
    reverseSavedPublicPair || isPrivateFunding || privateTransferRequested
      ? null
      : !swap.tokenIn || !swap.tokenOut
        ? null
        : shieldNativeZecSwap
          ? !swap.isZecSource || !zcashSourceAddress
            ? t('swap.confidentialSourceRequired')
            : null
          : requiresRecipientAddress || !resolvedRefundAddress
            ? t('swap.walletSourceRequired')
            : !isZecDestination && !walletDestinationTarget
              ? t('swap.noReceiveAccount')
              : swap.isZecSource && !hasManagedZcashDestination
                ? t('swap.noZcashAccount')
                : executionSourceMode === 'private' &&
                    !swap.isZecSource &&
                    !sourcePrivateExecutionAddress
                  ? t('swap.noIncognitoSource')
                  : destinationMode === 'private' &&
                      !isZecDestination &&
                      !destinationPrivateExecutionAddress
                    ? t('swap.noIncognitoRecipient')
                    : isZecDestination &&
                        getFundingSourceUnavailableReason(
                          currentWallet?.keySource,
                          zecDestinationType
                        )
                      ? t('swap.noZcashSource')
                      : unsupportedPrivateDestination
                        ? t('swap.destinationUnsupported')
                        : !canReverseSwapPair(swap.tokenIn, swap.tokenOut, enabledSwapChains)
                          ? t('swap.reverseSourceUnavailable')
                          : null
  const canSwitchTokens =
    !swap.isSwitchingTokens &&
    (reverseSavedPublicPair
      ? hasDisplayedPair
      : Boolean(
          swap.tokenIn &&
          swap.tokenOut &&
          !isPrivateFunding &&
          !privateTransferRequested &&
          !reverseUnavailableReason
        ))
  const reverseContext = JSON.stringify([
    draft.revision,
    walletSourcesScope,
    swap.tokenIn?.assetId,
    swap.tokenOut?.assetId,
    swap.amountIn,
    executionSourceMode,
    destinationMode,
    fundingSource,
    zecDestinationType,
    resolvedRefundAddress,
    resolvedRecipientAddress,
    requiresRecipientAddress
  ])
  const activeReverseContext = useRef(reverseContext)
  activeReverseContext.current = reverseContext
  const [reverseFailure, setReverseFailure] = useState<{ context: string; message: string } | null>(
    null
  )
  const reverseError = reverseFailure?.context === reverseContext ? reverseFailure.message : null
  useEffect(() => setReverseFailure(null), [reverseContext])
  const requestedSourceToken = useMemo(() => {
    if (!requestedSourceAssetId) return null
    if (!isSwapAssetOnEnabledChain(requestedSourceAssetId, enabledSwapChains)) return null
    // Managed tokens can be selected before their balance is in the portfolio.
    // Resolve chain + contract directly instead of requiring that balance first.
    const catalogToken = swap.sourceTokens.find(
      token => getCrossChainSendWalletAssetId(token) === requestedSourceAssetId
    )
    if (catalogToken) return catalogToken
    const resolved = resolveWalletSwapSourceToken(
      requestedSourceAssetId,
      swap.sourceTokens,
      portfolio,
      receiveTargets
    )
    if (resolved) {
      return (
        swap.sourceTokens.find(
          token => token.assetId === resolved.assetId && token.blockchain === resolved.blockchain
        ) ?? null
      )
    }
    const asset = portfolio?.assets.find(candidate => candidate.asset.id === requestedSourceAssetId)
    return asset?.asset.namespace === 'erc20'
      ? toWalletEvmSwapToken({
          assetId: asset.asset.id,
          chainId: asset.asset.chainId,
          contractAddress: asset.asset.reference,
          metadata: asset.metadata
        })
      : null
  }, [requestedSourceAssetId, swap.sourceTokens, portfolio, receiveTargets, enabledSwapChains])
  const requestedDestinationToken = useMemo(
    () =>
      resolveWalletSwapSourceToken(
        requestedDestinationAssetId,
        swap.tokens,
        portfolio,
        receiveTargets
      ),
    [requestedDestinationAssetId, swap.tokens, portfolio, receiveTargets]
  )
  const lockedSourceToken = useMemo(
    () =>
      requestedSourceAssetId
        ? crossChainSendRequested
          ? requestedSourceToken
          : resolveLockedWalletSwapSourceToken({
              requestedToken: requestedSourceToken,
              sourceTokens: swap.sourceTokens,
              walletSourceTokens: walletSwapSourceTokens
            })
        : null,
    [
      crossChainSendRequested,
      requestedSourceAssetId,
      requestedSourceToken,
      swap.sourceTokens,
      walletSwapSourceTokens
    ]
  )
  const sendDestinationRows =
    sendDestinationCatalog?.key === sendDestinationCatalogKey
      ? sendDestinationCatalog.tokens
      : swap.destinationTokens
  const crossChainSendDestinations = useMemo(
    () =>
      crossChainSendRequested
        ? getSwapDestinationTokens(
            lockedSourceToken,
            swap.sourceTokens,
            sendDestinationRows
          ).filter(token =>
            isCrossChainSendDestination(lockedSourceToken, token, CROSS_CHAIN_SEND_CAPABILITIES)
          )
        : [],
    [crossChainSendRequested, lockedSourceToken, swap.sourceTokens, sendDestinationRows]
  )
  const requestedCrossChainDestinationToken = crossChainSendScopeMatches
    ? sendDestinationSelection?.scope === sendDestinationSelectionScope ||
      Boolean(requestedSendDestinationChainId)
      ? (crossChainSendDestinations.find(
          token => token.rheaChainId === selectedSendDestination?.descriptor.apiChainId
        ) ?? null)
      : requestedDestinationAssetId
        ? resolveCrossChainSendDestinationByWalletAssetId(
            lockedSourceToken,
            requestedDestinationAssetId,
            crossChainSendDestinations,
            CROSS_CHAIN_SEND_CAPABILITIES
          )
        : null
    : null
  const privateTransferDestinationToken = useMemo(
    () =>
      crossChainWithdrawRequested
        ? crossChainWithdrawRoute &&
          resolveConfidentialFundingDestinationToken({
            tokens: swap.destinationTokens,
            destinationChain: crossChainWithdrawRoute.destinationApiChainId,
            destinationAsset: crossChainWithdrawRoute.destinationAssetId,
            portfolio,
            receiveTargets
          })
        : privateTransferRequested && lockedSourceToken
          ? swap.destinationTokens.find(
              token =>
                token.assetId === lockedSourceToken.assetId &&
                token.blockchain === lockedSourceToken.blockchain &&
                isConfidentialSwapDestinationSupported(token)
            )
          : undefined,
    [
      crossChainWithdrawRequested,
      crossChainWithdrawRoute,
      portfolio,
      receiveTargets,
      privateTransferRequested,
      lockedSourceToken,
      swap.destinationTokens
    ]
  )
  const lockedSourceMatchesRequest = Boolean(
    !requestedSourceAssetId ||
    (lockedSourceToken &&
      swap.tokenIn?.assetId === lockedSourceToken.assetId &&
      swap.tokenIn.rheaChainId === lockedSourceToken.rheaChainId &&
      swap.tokenIn.rheaAddress === lockedSourceToken.rheaAddress)
  )
  const lockedDestinationMatchesRequest = Boolean(
    !lockedAssetFlowRequested ||
    (isPrivateFunding
      ? privateFundingDestinationToken &&
        swap.tokenOut?.rheaChainId === privateFundingDestinationToken.rheaChainId &&
        swap.tokenOut.rheaAddress === privateFundingDestinationToken.rheaAddress
      : crossChainWithdrawRequested
        ? privateTransferDestinationToken &&
          swap.tokenOut?.rheaChainId === privateTransferDestinationToken.rheaChainId &&
          swap.tokenOut.rheaAddress === privateTransferDestinationToken.rheaAddress
        : lockedSourceToken &&
          swap.tokenOut?.assetId === lockedSourceToken.assetId &&
          swap.tokenOut.blockchain === lockedSourceToken.blockchain)
  )
  const lockedAssetFlowReady = lockedSourceMatchesRequest && lockedDestinationMatchesRequest
  const lockedAssetSelectionPending = Boolean(
    lockedSourceToken &&
    (privateTransferRequested ? privateTransferDestinationToken : privateFundingDestinationToken) &&
    !lockedAssetFlowReady
  )
  const crossChainSendSourceReady = Boolean(
    requestedSourceAssetId &&
    lockedSourceMatchesRequest &&
    swap.tokenIn &&
    getCrossChainSendTokenGroup(swap.tokenIn) &&
    isCrossChainSendChainEnabled(swap.tokenIn, CROSS_CHAIN_SEND_CAPABILITIES)
  )
  const crossChainSendDestinationReady = Boolean(
    swap.tokenOut &&
    isCrossChainSendDestination(swap.tokenIn, swap.tokenOut, CROSS_CHAIN_SEND_CAPABILITIES)
  )
  const crossChainSendRecipientReady = isCrossChainSendRecipientValid(
    swap.tokenOut,
    resolvedRecipientAddress
  )

  useEffect(() => {
    const restoredAssetId = restoredRecipientAssetId.current
    restoredRecipientAssetId.current = null
    if (restoredAssetId !== null && restoredAssetId === swap.tokenOut?.assetId) return
    setUseCustomRecipient(privateTransferRequested || crossChainSendRequested)
  }, [privateTransferRequested, crossChainSendRequested, swap.tokenOut?.assetId])

  useEffect(() => {
    if (
      !crossChainSendRequested ||
      !requestedSourceToken ||
      swap.tokenIn?.assetId === requestedSourceToken.assetId
    ) {
      return
    }
    swap.selectTokenIn(requestedSourceToken, false)
  }, [crossChainSendRequested, requestedSourceToken, swap.selectTokenIn, swap.tokenIn?.assetId])

  useEffect(() => {
    if (swap.isZecSource) setSourceSelectorOpen(false)
  }, [swap.isZecSource])

  useEffect(() => {
    if (
      (sourceMode === 'private' || (privateTransferRequested && !publicPrivacySendRequested)) &&
      walletOwnedSourceBase?.family === 'evm' &&
      !privateWalletOwnedSource &&
      !walletSourcesLoading
    ) {
      if (!privateTransferRequested && !crossChainSendRequested) setSourceMode('main')
      clearMaximum()
      swap.updateAmountIn('')
    }
  }, [
    privateWalletOwnedSource,
    setSourceMode,
    sourceMode,
    privateTransferRequested,
    publicPrivacySendRequested,
    crossChainSendRequested,
    clearMaximum,
    swap.updateAmountIn,
    walletOwnedSourceBase?.family,
    walletSourcesLoading
  ])

  const discardPreparedQuoteTransfer = useCallback(async () => {
    const prepared = pendingQuoteTransfer.current
    const signingQuote = pendingRheaSigningQuote.current
    pendingQuoteTransfer.current = null
    pendingRheaSigningQuote.current = null
    setPreparedQuoteTransfer(null)
    setStationEvmEstimate(null)
    setPendingRheaEvmAfterApproval(null)
    setRheaSigningReview(null)
    setPrivateBalanceTransferReview(null)
    await Promise.all([
      prepared ? quoteDepositTransferClient.reject(prepared).catch(() => {}) : Promise.resolve(),
      signingQuote
        ? (signingQuote.kind === 'evm-signature'
            ? rheaSwapClient.cancelEvmSignature(signingQuote.quoteHandle)
            : signingQuote.kind === 'solana-transaction'
              ? rheaSwapClient.cancelSolanaTransaction(signingQuote.quoteHandle)
              : rheaSwapClient.cancelNearTransactionBatch(signingQuote.quoteHandle)
          ).catch(() => {})
        : Promise.resolve()
    ])
  }, [])

  useEffect(() => {
    const activeScope =
      effectiveWalletId && effectiveAccountId
        ? `${currentNetwork}:${effectiveWalletId}:${effectiveAccountId}:${chainEndpointRuntimeKey}`
        : null
    const previousScope = activeScopeRef.current
    activeScopeRef.current = activeScope
    if (previousScope === undefined || previousScope === activeScope) return

    quoteRequestSequence.current += 1
    initializedPrivateFundingScope.current = null
    prepareRequoteKey.current = null
    setApprovalRecovery(null)
    setCombinedApprovalContext(null)
    setBackgroundCombinedProgress(null)
    initializedPrivateFundingAmountScope.current = null
    initializedCrossChainSendScope.current = null
    setHydratedCrossChainSendScope(null)
    setIsPrivateFundingSubmitting(false)
    setTransferPreparationError(null)
    setSubmittedApproval(null)
    setApprovalError(null)
    resetQuoteReview()
    void discardPreparedQuoteTransfer()
    setViewStep('input')
    setQuoteResult(null)
    setLiveQuoteKey(null)
    lastRequestedQuoteKey.current = null
    reviewAfterQuoteRefresh.current = null
    autoReviewStartedScope.current = null
    clearMaximum()
    setShieldDestinationPickerOpen(false)
    swap.resetSwap()
    setZecRecipientSelection({ scope: activeScope, address: '' })
  }, [
    effectiveWalletId,
    effectiveAccountId,
    chainEndpointRuntimeKey,
    currentNetwork,

    clearMaximum,
    discardPreparedQuoteTransfer,
    resetQuoteReview,
    swap.resetSwap
  ])

  useEffect(() => {
    if (
      !shieldNativeZecSwap ||
      !swapPreferencesHydrated ||
      !swapPreferenceScope ||
      !swap.selectionReady
    )
      return
    if (!swap.isZecSource) {
      const zec = swap.getNativeZecSource()
      if (zec) swap.selectTokenIn(zec, false)
      return
    }
    if (!nativeConfidentialDestinationTokens.length) return
    const current =
      swap.tokenOut &&
      resolveNativeZecIntentsDestination(
        swap.tokenOut,
        portfolio,
        currentNetwork,
        nativeIntentsManagedAssets,
        nativeIntentsCatalog,
        nativeConfidentialDestinations
      )
    const preferredDestinationId = isLedgerWallet
      ? nativeConfidentialDestinationTokens[0]?.assetId
      : (requestedDestinationAssetId ?? activeSharedPair?.tokenOutId)
    const saved = findSavedSwapToken(nativeConfidentialDestinationTokens, preferredDestinationId)
    if (!saved && !nativeIntentsCatalogSettled) return
    const selected = preferredDestinationId
      ? saved
      : (nativeConfidentialDestinationTokens.find(token => token.assetId === current?.assetId) ??
        nativeConfidentialDestinationTokens.find(
          token => token.blockchain === 'eth' && token.isNative
        ) ??
        nativeConfidentialDestinationTokens[0])
    if (
      selected &&
      (swap.tokenOut?.assetId !== selected.assetId ||
        (swap.tokenOut.isDisplaySeed && !selected.isDisplaySeed))
    )
      swap.selectTokenOutForFlow(selected)
  }, [
    swap.getNativeZecSource,
    swap.selectTokenIn,
    shieldNativeZecSwap,
    isLedgerWallet,
    swapPreferencesHydrated,
    swapPreferenceScope,
    swap.selectionReady,
    swap.isZecSource,
    swap.tokenOut,
    swap.selectTokenOutForFlow,
    nativeConfidentialDestinationTokens,
    portfolio,
    currentNetwork,
    nativeIntentsManagedAssets,
    nativeIntentsCatalog,
    nativeConfidentialDestinations,
    nativeIntentsCatalogSettled,
    activeSharedPair?.tokenOutId,
    requestedDestinationAssetId
  ])
  const awaitingNativeDestinationRestore =
    shieldNativeZecSwap &&
    (!swapPreferencesHydrated ||
      !swap.selectionReady ||
      (!displayedDestinationToken && !nativeIntentsCatalogSettled))

  const isDestinationNetworkEnabled = useCallback(
    (token: RheaSwapToken) =>
      !ordinarySwapRequested ||
      shieldNativeZecSwap ||
      Boolean(
        enabledSwapChains?.some(
          chain => chain.id === resolveSwapRecipientChainId(token, currentNetwork)
        )
      ),
    [ordinarySwapRequested, shieldNativeZecSwap, enabledSwapChains, currentNetwork]
  )
  const availableDestinationTokens = useMemo(
    () =>
      filterSwapDestinationTokens(
        swap.destinationTokens,
        privateDestinationSelectionRequested ? 'basic' : undefined
      ).filter(isDestinationNetworkEnabled),
    [swap.destinationTokens, privateDestinationSelectionRequested, isDestinationNetworkEnabled]
  )
  const isDestinationEligible = useCallback(
    (token: RheaSwapToken, source: RheaSwapToken | null) =>
      (!ordinarySwapRequested ||
        shieldNativeZecSwap ||
        !isZecToken(token) ||
        (hasManagedZcashDestination && !isZecToken(source))) &&
      (!privateDestinationSelectionRequested || isConfidentialSwapDestinationSupported(token)) &&
      (!privateSwapRequested ||
        ((isZecToken(token) ? !isZecToken(source) : /^[1-9]\d*$/.test(token.rheaChainId)) &&
          (supportsPrivateDestination(token, 'main') ||
            supportsPrivateDestination(token, 'private')))),
    [
      ordinarySwapRequested,
      shieldNativeZecSwap,
      hasManagedZcashDestination,
      privateDestinationSelectionRequested,
      privateSwapRequested,
      supportsPrivateDestination
    ]
  )
  const pairSourceTokens = privateSwapRequested ? privateSwapSourceTokens : swap.sourceTokens
  const pairWalletSources = privateSwapRequested
    ? privateWalletSwapSourceTokens
    : walletSwapSourceTokens
  const pairSameChainDestinations = privateSwapRequested
    ? privateSwapDestinationCatalogs.sameChain
    : availableDestinationTokens
  const pairCrossChainDestinations = privateSwapRequested
    ? privateSwapDestinationCatalogs.crossChain
    : availableDestinationTokens
  const needsWalletCatalog =
    restoreSavedSwapPair &&
    (activeSharedPair?.tokenInId?.startsWith('eip155:') ||
      activeSharedPair?.tokenOutId?.startsWith('eip155:'))
  const managed = useManagedTokenCatalog({
    network: currentNetwork,
    walletId: needsWalletCatalog ? effectiveWalletId : null,
    accountId: needsWalletCatalog ? effectiveAccountId : null
  })

  useEffect(() => {
    if (
      shieldSwapSelected ||
      (ordinarySwapRequested && resumeApprovalId) ||
      !swapPreferencesHydrated ||
      !swapPreferenceScope ||
      !swap.selectionReady ||
      (lockedAssetFlowRequested && swap.areTokensLoading) ||
      (walletSourcesLoading && !ordinarySwapRequested) ||
      (walletSwapSourceTokens.length === 0 &&
        !ordinarySwapRequested &&
        (!swap.selectedSourceAssetId || lockedAssetFlowRequested))
    ) {
      return
    }
    if (isPrivateFunding) {
      const walletSourceIds = new Set(walletSwapSourceTokens.map(token => token.assetId))
      const initializationScope = [
        walletSourcesScope,
        privateFundingDestinationChain,
        privateFundingDestinationAsset,
        requestedSourceAssetId,
        privateFundingAmount
      ].join(':')
      const needsInitialization = initializedPrivateFundingScope.current !== initializationScope
      const currentSource = swap.sourceTokens.find(
        token => token.assetId === swap.tokenIn?.assetId && walletSourceIds.has(token.assetId)
      )
      const positiveBalanceSource = walletSwapSourceTokens.find(token => {
        const balance = walletSwapSourceBalances.get(token.assetId)
        return balance !== undefined && safeBig(balance).gt(0)
      })
      const sourceToken = requestedSourceAssetId
        ? lockedSourceToken
        : ((needsInitialization
            ? swap.sourceTokens.find(
                token =>
                  token.assetId === privateFundingDestinationToken?.assetId &&
                  walletSourceIds.has(token.assetId)
              )
            : currentSource) ??
          currentSource ??
          positiveBalanceSource ??
          swap.sourceTokens.find(token => token.assetId === preferredSwapSourceAssetId) ??
          swap.sourceTokens.find(token => walletSourceIds.has(token.assetId)))
      initializedPrivateFundingScope.current = initializationScope
      if (
        sourceToken &&
        (sourceToken.assetId !== swap.tokenIn?.assetId ||
          sourceToken.rheaChainId !== swap.tokenIn.rheaChainId ||
          sourceToken.rheaAddress !== swap.tokenIn.rheaAddress)
      ) {
        swap.selectTokenIn(sourceToken, false)
      } else if (requestedSourceAssetId && !sourceToken && swap.tokenIn) {
        swap.clearTokenPairForFlow()
      }
      if (needsInitialization && privateFundingAmount) {
        swap.updateAmountIn(privateFundingAmount)
      }
      if (
        privateFundingDestinationToken &&
        (swap.tokenOut?.rheaChainId !== privateFundingDestinationToken.rheaChainId ||
          swap.tokenOut.rheaAddress !== privateFundingDestinationToken.rheaAddress)
      ) {
        swap.selectTokenOutForFlow(privateFundingDestinationToken)
      } else if (
        !privateFundingDestinationToken &&
        (needsInitialization || !swap.destinationTokensLoading) &&
        swap.tokenOut
      ) {
        swap.clearTokenOutForFlow()
      }
      return
    }
    if (privateTransferRequested) {
      const sourceToken = lockedSourceToken
      const destinationToken = privateTransferDestinationToken
      const initializationScope = [
        walletSourcesScope,
        requestedSourceToken?.assetId,
        crossChainWithdrawRoute?.destinationAssetId,
        crossChainWithdrawRoute?.recipient,
        privateTransferRecipient,
        privateTransferAmount
      ].join(':')
      if (sourceToken && destinationToken) {
        if (
          swap.tokenIn?.assetId !== sourceToken.assetId ||
          swap.tokenIn.blockchain !== sourceToken.blockchain ||
          swap.tokenOut?.assetId !== destinationToken.assetId ||
          swap.tokenOut.blockchain !== destinationToken.blockchain
        ) {
          swap.setTokenPair(sourceToken, destinationToken)
        }
      } else if (!swap.areTokensLoading && swap.tokenIn) {
        swap.clearTokenPairForFlow()
      }
      if (
        initializedPrivateTransferScope.current !== initializationScope &&
        sourceToken &&
        destinationToken
      ) {
        if (publicPrivacySendRequested && isZecToken(destinationToken)) {
          if (!publicPrivacySendRouteReady || !walletSourcesScope || !publicPrivacySendRecipient) {
            return
          }
          setZecRecipientSelection({
            scope: walletSourcesScope,
            address: publicPrivacySendRecipient
          })
        }
        initializedPrivateTransferScope.current = initializationScope
        swap.setRecipientAddress(
          crossChainWithdrawRoute?.recipient ??
            publicPrivacySendRecipient ??
            privateTransferRecipient
        )
        swap.updateAmountIn(privateTransferAmount)
        setUseCustomRecipient(true)
      }
      return
    }
    if (crossChainSendRequested) {
      const sourceToken = lockedSourceToken ?? requestedSourceToken
      if (!sourceToken) {
        if (!swap.areTokensLoading && !walletSourcesLoading) {
          if (swap.tokenIn) {
            swap.clearTokenPairForFlow()
            return
          }
          if (
            crossChainDraftScope &&
            initializedCrossChainSendScope.current !== crossChainDraftScope
          ) {
            initializedCrossChainSendScope.current = crossChainDraftScope
            setHydratedCrossChainSendScope(crossChainDraftScope)
          }
        }
        return
      }
      if (
        swap.tokenIn?.assetId !== sourceToken.assetId ||
        swap.tokenIn.rheaChainId !== sourceToken.rheaChainId
      ) {
        swap.setTokenPair(sourceToken, null)
        return
      }
      if (crossChainDraftScope && initializedCrossChainSendScope.current !== crossChainDraftScope) {
        if (
          requestedCrossChainDestinationToken &&
          (swap.tokenOut?.assetId !== requestedCrossChainDestinationToken.assetId ||
            swap.tokenOut.rheaChainId !== requestedCrossChainDestinationToken.rheaChainId)
        ) {
          swap.selectTokenOutForFlow(requestedCrossChainDestinationToken)
          return
        }
        if (!requestedCrossChainDestinationToken && swap.tokenOut) {
          swap.clearTokenOutForFlow()
          return
        }
        if (
          !requestedCrossChainDestinationToken &&
          (swap.destinationTokensLoading ||
            (selectedSendDestination &&
              (sendDestinationCatalog?.key !== sendDestinationCatalogKey ||
                sendDestinationCatalog.revision !== sendDestinationCatalogRevision)))
        )
          return
        initializedCrossChainSendScope.current = crossChainDraftScope
        if (requestedCrossChainRecipient) {
          swap.setRecipientAddress(requestedCrossChainRecipient)
          setUseCustomRecipient(true)
        }
        if (requestedCrossChainAmount) {
          try {
            if (
              BigInt(parseDisplayUnitAmount(requestedCrossChainAmount, sourceToken.decimals)) > 0n
            )
              swap.updateAmountIn(requestedCrossChainAmount)
          } catch {
            // Invalid drafts remain empty so the user can enter a valid amount.
          }
        }
        setHydratedCrossChainSendScope(crossChainDraftScope)
      } else if (!swap.tokenOut && requestedCrossChainDestinationToken) {
        swap.selectTokenOutForFlow(requestedCrossChainDestinationToken)
      } else if (
        swap.tokenOut &&
        (!isCrossChainSendDestination(sourceToken, swap.tokenOut, CROSS_CHAIN_SEND_CAPABILITIES) ||
          (privateDestinationSelectionRequested &&
            !isConfidentialSwapDestinationSupported(swap.tokenOut)))
      ) {
        swap.clearTokenOutForFlow()
      }
      return
    }
    const destinationRequest = requestedDestinationToken?.assetId
    const selection = restoreSavedSwapPair ? activeSharedPair : savedTokenSelection
    const resolveWalletToken = (assetId?: string | null) =>
      managed.ready
        ? resolveSavedWalletSwapToken(assetId, portfolio, managed.rows, managed.hiddenAssetIds)
        : null
    const savedSource = resolveWalletToken(selection?.tokenInId) ?? swap.tokenIn
    const savedDestination = resolveWalletToken(selection?.tokenOutId) ?? swap.tokenOut
    const resolved = resolveSwapTokenSelection({
      tokens: pairSourceTokens,
      sameChainDestinationTokens: pairSameChainDestinations,
      crossChainDestinationTokens: pairCrossChainDestinations,
      walletSourceTokens: pairWalletSources,
      savedSelection: selection,
      preserveSavedSelection: restoreSavedSwapPair,
      savedWalletSource:
        savedSource &&
        isSwapAssetOnEnabledChain(savedSource.assetId, selectionSwapChains) &&
        (!privateSwapRequested || isSelectablePrivateSource(savedSource))
          ? savedSource
          : null,
      savedWalletDestination:
        savedDestination && isDestinationNetworkEnabled(savedDestination) ? savedDestination : null,
      requestedSourceAssetId: requestedSourceToken?.assetId,
      requestedDestinationAssetId: destinationRequest,
      selectedSourceAssetId: restoreSavedSwapPair ? null : swap.selectedSourceAssetId,
      preferredSourceAssetId: preferredSwapSourceAssetId,
      allowUnownedDefaultSource: ordinarySwapRequested,
      preferStableDestination: privateSwapRequested,
      enabledChains: selectionSwapChains
    })
    if (
      swap.areTokensLoading &&
      !destinationRequest &&
      savedTokenSelection?.tokenInId &&
      isSwapAssetOnEnabledChain(savedTokenSelection.tokenInId, enabledSwapChains) &&
      !swap.sourceTokens.some(token => token.assetId === savedTokenSelection.tokenInId)
    )
      return
    if (!resolved) {
      if (privateSwapRequested && swap.tokenIn && !isSelectablePrivateSource(swap.tokenIn)) {
        swap.clearTokenPairForFlow()
      }
      return
    }
    const { tokenIn, tokenOut: destination } = resolved
    const tokenOut =
      destination &&
      (!restoreSavedSwapPair ||
        !selection?.tokenOutId ||
        isSameSwapAsset(destination.assetId, selection.tokenOutId)) &&
      isDestinationEligible(destination, tokenIn)
        ? destination
        : null
    if (restoreSavedSwapPair && !tokenIn) {
      if (swap.tokenIn || swap.tokenOut) swap.clearTokenPairForFlow()
      return
    }
    if (
      shouldWaitForSwapDestination({
        loading: swap.destinationTokensLoading,
        savedDestinationAssetId: destinationRequest ?? selection?.tokenOutId,
        resolvedDestinationAssetId: resolved.tokenOut?.assetId
      })
    ) {
      if (
        tokenIn &&
        (swap.tokenIn?.assetId !== tokenIn.assetId ||
          (destinationRequest && swap.tokenOut?.assetId !== destinationRequest))
      ) {
        swap.setTokenPair(tokenIn, null)
      }
      return
    }
    if (!tokenIn) {
      if (privateSwapRequested && swap.tokenIn && !isSelectablePrivateSource(swap.tokenIn)) {
        swap.clearTokenPairForFlow()
        return
      }
      if (
        destinationRequest &&
        tokenOut &&
        (swap.tokenIn || swap.tokenOut?.assetId !== tokenOut.assetId)
      ) {
        swap.clearTokenPairForFlow()
        swap.selectTokenOutForFlow(tokenOut)
      }
      return
    }
    if (
      swap.tokenIn?.assetId === tokenIn.assetId &&
      swap.tokenIn?.isDisplaySeed === tokenIn.isDisplaySeed &&
      swap.tokenOut?.isDisplaySeed === tokenOut?.isDisplaySeed &&
      swap.tokenOut?.assetId === tokenOut?.assetId &&
      swap.tokenOut?.rheaAddress === tokenOut?.rheaAddress
    )
      return
    swap.setTokenPair(tokenIn, tokenOut)
  }, [
    enabledSwapChains,
    selectionSwapChains,
    preferredSwapSourceAssetId,
    shieldSwapSelected,
    resumeApprovalId,
    activeSharedPair,
    portfolio,
    managed.ready,
    managed.rows,
    managed.hiddenAssetIds,
    isDestinationNetworkEnabled,
    privateFundingDestinationToken,
    privateFundingDestinationChain,
    privateFundingDestinationAsset,
    privateFundingAmount,
    isPrivateFunding,
    crossChainSendRequested,
    lockedAssetFlowRequested,
    privateTransferRequested,
    privateTransferRecipient,
    crossChainWithdrawRoute,
    privateTransferAmount,
    publicPrivacySendRequested,
    publicPrivacySendRouteReady,
    publicPrivacySendRecipient,
    currentNetwork,
    requestedSourceAssetId,
    requestedDestinationAssetId,
    requestedCrossChainDestinationToken?.assetId,
    sendDestinationCatalog,
    sendDestinationCatalogKey,
    sendDestinationCatalogRevision,
    requestedCrossChainRecipient,
    requestedCrossChainAmount,
    crossChainSendScopeMatches,
    crossChainDraftScope,
    requestedDestinationToken?.assetId,
    requestedSourceToken?.assetId,
    lockedSourceToken,
    privateTransferDestinationToken,
    savedTokenSelection,
    swapPreferencesHydrated,
    swapPreferenceScope,
    swap.selectionReady,
    swap.areTokensLoading,
    swap.destinationTokensLoading,
    swap.sourceTokens,
    swap.destinationTokens,
    isDestinationEligible,
    privateSwapRequested,
    ordinarySwapRequested,
    restoreSavedSwapPair,
    sourceMode,
    isSelectablePrivateSource,
    pairSourceTokens,
    pairSameChainDestinations,
    pairCrossChainDestinations,
    pairWalletSources,
    swap.tokenIn?.assetId,
    swap.selectedSourceAssetId,
    swap.tokenIn?.decimals,
    swap.tokenOut?.assetId,
    swap.tokens,
    swap.setTokenPair,
    swap.selectTokenIn,
    swap.selectTokenOutForFlow,
    swap.clearTokenOutForFlow,
    swap.clearTokenPairForFlow,
    walletSourcesLoading,
    walletSourcesScope,
    walletSwapSourceBalances,
    walletSwapSourceTokens
  ])

  const privateFundingSuggestedAmount = useMemo(() => {
    if (
      !privateFundingRequestId ||
      !privateFundingSuggestedOutputRaw ||
      !swap.tokenIn ||
      !privateFundingDestinationToken
    ) {
      return null
    }

    return calculatePrivateFundingSourceAmount({
      suggestedOutputRaw: privateFundingSuggestedOutputRaw,
      source: {
        assetId: resolveRheaSwapDestinationIdentity(swap.tokenIn, portfolio).assetId,
        decimals: swap.tokenIn.decimals,
        price: Number(
          findCatalogPrice(cachedAssetPrices, swap.tokenIn, currentNetwork)?.priceUsd ?? 0
        )
      },
      destination: {
        assetId: resolveRheaSwapDestinationIdentity(privateFundingDestinationToken, portfolio)
          .assetId,
        decimals: privateFundingDestinationToken.decimals,
        price: Number(
          findCatalogPrice(cachedAssetPrices, privateFundingDestinationToken, currentNetwork)
            ?.priceUsd ?? 0
        )
      }
    })
  }, [
    cachedAssetPrices,
    currentNetwork,
    portfolio,
    privateFundingDestinationToken,
    privateFundingRequestId,
    privateFundingSuggestedOutputRaw,
    swap.tokenIn
  ])

  useEffect(() => {
    if (!privateFundingSuggestedAmount || !swap.tokenIn) return
    const amountScope = [
      walletSourcesScope,
      privateFundingRequestId,
      swap.tokenIn.rheaChainId,
      swap.tokenIn.rheaAddress,
      privateFundingSuggestedOutputRaw
    ].join(':')
    if (initializedPrivateFundingAmountScope.current === amountScope) return
    initializedPrivateFundingAmountScope.current = amountScope
    clearMaximum()
    swap.updateAmountIn(privateFundingSuggestedAmount)
  }, [
    clearMaximum,
    privateFundingRequestId,
    privateFundingSuggestedAmount,
    privateFundingSuggestedOutputRaw,
    swap.tokenIn,
    swap.updateAmountIn,
    walletSourcesScope
  ])

  useEffect(
    () => () => {
      quoteRequestSequence.current += 1
      const prepared = pendingQuoteTransfer.current
      pendingQuoteTransfer.current = null
      if (prepared) void quoteDepositTransferClient.reject(prepared).catch(() => {})
    },
    []
  )

  const walletAmountRaw = useMemo(() => {
    if (!walletOwnedSource || !swap.amountIn) return null
    try {
      return parseDisplayUnitAmount(swap.amountIn, walletOwnedSource.asset.metadata.decimals)
    } catch {
      return null
    }
  }, [walletOwnedSource, swap.amountIn])

  const reviewedZcashDepositAmount = resolveReviewedZcashDepositAmount({
    reviewing: viewStep === 'review',
    quoteHandle: quoteResult?.quoteHandle,
    review: rheaReview,
    depositAddress: swap.depositAddress
  })
  const estimateDeposit = useCallback(
    (
      tier: typeof preferredFeeTier,
      to = swap.depositAddress,
      debugRequestId?: string,
      amount = reviewedZcashDepositAmount ?? swap.amountIn
    ) => {
      if (!swapFundingSource || !zcashSourceAddress)
        throw new Error('Select a Zcash funding source.')
      return zcashWalletRuntimeClient.estimateDeposit({
        sourceAddress: zcashSourceAddress,
        fundingSource: swapFundingSource,
        amount,
        to,
        feeTier: tier,
        debugRequestId
      })
    },
    [
      swapFundingSource,
      zcashSourceAddress,
      swap.depositAddress,
      swap.amountIn,
      reviewedZcashDepositAmount
    ]
  )
  const feeEstimate = useFeeEstimate({
    type: 'send',
    to: swap.depositAddress,
    amount: reviewedZcashDepositAmount ?? swap.amountIn,
    fundingSource: swapFundingSource,
    feeTier: preferredFeeTier,
    enabled: swap.isZecSource && !!zcashSourceAddress && !!swap.depositAddress,
    estimate: estimateDeposit,
    scopeKey: JSON.stringify([feeSyncScope, zcashSourceAddress, zcashAvailableBalance])
  })
  const { feeTier } = feeEstimate
  const displayedFeeByTier = feeEstimate.feeByTier
  const displayedFeeLoadingByTier = feeEstimate.loadingByTier
  const displayedFeeLoading = feeEstimate.loading
  const standardFeeZats = previewFeeZats('standard', feeEstimate.feeByTier.standard)
  const selectedFeeZats = previewFeeZats(feeTier, feeEstimate.feeByTier[feeTier])
  const estimatedFeeZec = formatBaseUnitDecimalAmount(String(selectedFeeZats), ZEC_DECIMALS)
  const feeIsApproximate =
    swap.isZecSource &&
    !displayedFeeLoading &&
    displayedFeeByTier.standard === null &&
    displayedFeeByTier.fast === null
  const zcashAvailability = resolveZcashTransferAvailability({
    availableBalance: swap.isZecSource ? zcashFundingBalance.available : '0',
    feeAlreadyReservedZats: 0,
    selectedFeeZats,
    standardFeeZats
  })
  const walletAvailability = walletOwnedSource
    ? resolvePortfolioTransferAvailability({
        balanceRaw: walletOwnedSource.asset.balance.availableRaw,
        decimals: walletOwnedSource.asset.metadata.decimals,
        isNative: walletOwnedSource.asset.asset.kind === 'native',
        maximumRaw: null
      })
    : null
  const mainWalletSpendableBalance = mainWalletOwnedSource
    ? resolvePortfolioTransferAvailability({
        balanceRaw: mainWalletOwnedSource.asset.balance.availableRaw,
        decimals: mainWalletOwnedSource.asset.metadata.decimals,
        isNative: mainWalletOwnedSource.asset.asset.kind === 'native',
        maximumRaw: null
      }).display
    : undefined
  const privateWalletSpendableBalance = privateWalletOwnedSource
    ? resolvePortfolioTransferAvailability({
        balanceRaw: privateWalletOwnedSource.asset.balance.availableRaw,
        decimals: privateWalletOwnedSource.asset.metadata.decimals,
        isNative: privateWalletOwnedSource.asset.asset.kind === 'native',
        maximumRaw: null
      }).display
    : undefined
  const spendableBalance = swap.isZecSource
    ? zcashAvailability.amount
    : (walletAvailability?.display ?? '—')
  const selectedFee = selectDepositFee(feeEstimate, feeTier)
  const networkFee =
    selectedFee.feeZats === null
      ? estimatedFeeZec
      : formatBaseUnitDecimalAmount(String(selectedFee.feeZats), ZEC_DECIMALS)
  const zcashAmountError = swap.isZecSource
    ? getFundingAmountError(swap.amountIn, zcashFundingBalance, zcashAvailability.amount)
    : null
  const zcashAmountErrorCopy = getFundingAmountErrorCopy(zcashAmountError, t)
  const inputAmountInsufficient = swap.isZecSource
    ? zcashAmountError !== null
    : isSwapSourceAmountInsufficient({
        isZecSource: swap.isZecSource,
        amount: swap.amountIn,
        amountRaw: walletAmountRaw,
        sourceAvailableRaw: walletOwnedSource?.asset.balance.availableRaw ?? null,
        sourceSelected: !!swap.tokenIn,
        zcashAvailable: zcashAvailability.amount
      })
  const publicCrossChainCover =
    crossChainSendRequested &&
    crossChainFeeCoverage === 'cover' &&
    (crossChainDraftPending ? requestedCrossChainSourceMode : executionSourceMode) !== 'private'
  const coverAmountRaw = useMemo(() => {
    if (!publicCrossChainCover || !swap.tokenOut || !swap.amountIn) return null
    try {
      return parseDisplayUnitAmount(swap.amountIn, swap.tokenOut.decimals)
    } catch {
      return null
    }
  }, [publicCrossChainCover, swap.tokenOut, swap.amountIn])
  const hasInvalidWalletAmount =
    !!walletOwnedSource &&
    !!swap.amountIn &&
    safeBig(swap.amountIn).gt(0) &&
    (publicCrossChainCover
      ? coverAmountRaw === null || BigInt(coverAmountRaw) <= 0n
      : walletAmountRaw === null)
  const preparedFeeUnaffordable =
    gas.payer !== 'station' && isPreparedSwapFeeUnaffordable(preparedQuoteTransfer)
  const reviewBalanceSymbol =
    !inputAmountInsufficient && preparedFeeUnaffordable && preparedQuoteTransfer?.family === 'evm'
      ? preparedQuoteTransfer.source.networkFeeAsset.metadata.symbol
      : swap.tokenIn?.symbol
  const liveQuoteRequest = useMemo(() => {
    if (currentNetwork !== 'mainnet' || shieldNativeZecSwap) return null
    return buildLiveSwapQuoteRequest({
      tokenIn: swap.tokenIn,
      tokenOut: swap.tokenOut,
      amountIn: swap.amountIn,
      slippage: swap.slippage,
      quoteMode,
      refundAddress: resolvedRefundAddress,
      recipientAddress: resolvedRecipientAddress,
      zcashFundingSource: zcashQuoteFundingSource,
      ...(privateSwapRequested && destinationMode === 'private' && !isZecDestination
        ? { privateRecipientAddress: destinationPrivateExecutionAddress ?? '' }
        : {}),
      confidentiality:
        isPrivateFunding ||
        publicPrivacySendRequested ||
        publicCrossChainCover ||
        (!privateSwapRequested &&
          (executionSourceMode === 'private' ||
            (!requiresRecipientAddress && destinationMode === 'private')))
          ? 'basic'
          : undefined,
      ...(publicPrivacySwapType
        ? { swapType: publicPrivacySwapType }
        : publicCrossChainCover
          ? { swapType: 'EXACT_OUTPUT' as const }
          : {}),
      blocked:
        confidentialShieldSwapActive ||
        (ordinarySwapRequested && !sharedPairMatches) ||
        !swap.selectionReady ||
        walletActionMode.loading ||
        destinationWalletActionMode.loading ||
        (privateSwapRequested && executionSourceMode !== 'private') ||
        (crossChainSendRequested &&
          (!crossChainSendSourceReady ||
            !crossChainSendDestinationReady ||
            !crossChainSendRecipientReady ||
            crossChainPrivateSourceUnavailable)) ||
        (crossChainWithdrawRequested &&
          (!crossChainWithdrawRoute || executionSourceMode !== 'private' || !walletOwnedSource)) ||
        (lockedAssetFlowRequested && !lockedAssetFlowReady) ||
        !publicPrivacySendRouteReady ||
        !publicPrivacySendRecipientReady ||
        !publicPrivacySendFundingReady ||
        publicPrivacySwapType === null ||
        unsupportedPrivateDestination ||
        swap.tokenIn?.isDisplaySeed === true ||
        swap.tokenOut?.isDisplaySeed === true ||
        (isPrivateFunding && !privateFundingDestinationToken) ||
        recipientError !== null ||
        hasInvalidWalletAmount ||
        (swap.isZecSource
          ? !ordinarySwapRequested &&
            !publicCrossChainCover &&
            !(publicPrivacySendRequested && publicPrivacySwapType === 'EXACT_OUTPUT') &&
            zcashAmountError !== null
          : walletSourcesLoading)
    })
  }, [
    swap.tokenIn,
    swap.tokenOut,
    swap.amountIn,
    swap.slippage,
    quoteMode,
    shieldNativeZecSwap,
    confidentialShieldSwapActive,
    sharedPairMatches,
    swap.selectionReady,
    swap.isZecSource,
    resolvedRefundAddress,
    zcashQuoteFundingSource,
    resolvedRecipientAddress,
    privateSwapRequested,
    isZecDestination,
    destinationPrivateExecutionAddress,
    executionSourceMode,
    destinationMode,
    unsupportedPrivateDestination,
    requiresRecipientAddress,
    walletActionMode.loading,
    destinationWalletActionMode.loading,
    hasInvalidWalletAmount,
    ordinarySwapRequested,
    zcashAmountError,
    walletSourcesLoading,
    isPrivateFunding,
    publicPrivacySendRequested,
    publicPrivacySwapType,
    publicCrossChainCover,
    publicPrivacySendRouteReady,
    publicPrivacySendRecipientReady,
    publicPrivacySendFundingReady,
    privateFundingDestinationToken,
    lockedAssetFlowRequested,
    lockedAssetFlowReady,
    crossChainSendRequested,
    currentNetwork,
    crossChainSendSourceReady,
    crossChainSendDestinationReady,
    crossChainSendRecipientReady,
    crossChainPrivateSourceUnavailable,
    crossChainWithdrawRequested,
    crossChainWithdrawRoute,
    walletOwnedSource,
    recipientError
  ])
  const hasInsufficientFunds = publicCrossChainCover
    ? Boolean(
        liveQuoteRequest?.key === liveQuoteKey &&
        quoteResult &&
        isRheaSwapQuoteFresh(quoteResult) &&
        quoteResult.amountIn &&
        (swap.isZecSource
          ? BigInt(quoteResult.amountIn) >
            BigInt(parseDisplayUnitAmount(zcashAvailability.amount, ZEC_DECIMALS))
          : walletOwnedSource &&
            BigInt(quoteResult.amountIn) > BigInt(walletOwnedSource.asset.balance.availableRaw))
      )
    : inputAmountInsufficient
  const feeSelectionKey = JSON.stringify([
    reviewedZcashDepositAmount ?? swap.amountIn,
    swap.depositAddress,
    feeTier,
    fundingSource,
    zcashSourceAddress,
    walletSourcesScope,
    useSettingsStore.getState().rpcEndpointPreferences.zcash,
    getChainEndpointRuntimeKey(useSettingsStore.getState().chainEndpointSettings),
    liveQuoteRequest?.key,
    quoteResult?.quoteHandle
  ])
  const latestFee = useRef({ ...selectedFee, feeSelectionKey })
  latestFee.current = { ...selectedFee, feeSelectionKey }

  useEffect(() => {
    if (!approvalToRestore || restoredApprovalId.current === approvalToRestore.record.transactionId)
      return
    const { record, graph } = approvalToRestore
    if (
      record.network !== currentNetwork ||
      record.walletId !== effectiveWalletId ||
      record.accountId !== effectiveAccountId
    )
      return
    if (swap.areTokensLoading || swap.destinationTokensLoading) return
    const hasSource = swap.sourceTokens.some(token => token.assetId === record.sourceAssetId)
    const destination = swap.destinationTokens.find(
      token => token.assetId === record.destinationAssetId
    )
    if (!hasSource || !destination) {
      swap.setQuoteError(t('swap.assetsUnavailable'))
      return
    }
    const restoredZecType =
      isZecToken(destination) && ordinarySwapRequested
        ? zcashOptions.find(
            option =>
              option.address === record.recipientAddress &&
              (record.sourceMode !== 'private' || option.type === 'shielded')
          )?.type
        : undefined
    if (ordinarySwapRequested) {
      const target = isZecToken(destination)
        ? restoredZecType && record.recipientAddress
        : portfolio
          ? resolveWalletQuoteReceiveTarget(destination, portfolio, receiveTargets)
          : null
      const expectedAddress =
        typeof target === 'string'
          ? target
          : record.sourceMode === 'private' && target?.kind === 'evm'
            ? privateExecutionAddresses.get(target.chain.id)
            : target?.address
      if (
        record.customRecipient ||
        !expectedAddress ||
        record.recipientAddress.toLowerCase() !== expectedAddress.toLowerCase()
      ) {
        swap.setQuoteError(t('swap.destinationChanged'))
        return
      }
    }
    if (
      !swap.restoreSelection({
        sourceMode: record.sourceMode,
        sourceAssetId: record.sourceAssetId,
        destinationAssetId: record.destinationAssetId,
        amountIn: record.amountIn,
        recipientAddress: ordinarySwapRequested ? '' : record.recipientAddress
      })
    ) {
      swap.setQuoteError(t('swap.restoreChanged'))
      return
    }
    restoredRecipientAssetId.current = record.destinationAssetId
    if (restoredZecType) swap.setAddressType(restoredZecType)

    if (
      !ordinarySwapRequested &&
      (record.sourceMode !== 'private' || record.purpose === 'public-private-send')
    ) {
      setDestinationMode(record.destinationMode)
    }
    setUseCustomRecipient(ordinarySwapRequested ? false : record.customRecipient)
    if (isZecToken(destination) && !ordinarySwapRequested)
      setZecRecipientSelection({ scope: walletSourcesScope, address: record.recipientAddress })
    restoredApprovalId.current = record.transactionId
    setSubmittedApproval({
      graph,
      token: record.token,
      spender: record.spender,
      amountRaw: record.amountRaw,
      owner: record.owner,
      executionMode: record.sourceMode
    })
    setViewStep('approval-pending')
  }, [
    approvalToRestore,
    currentNetwork,
    zcashOptions,
    effectiveWalletId,
    effectiveAccountId,
    portfolio,
    receiveTargets,
    storageV2Account?.networks,
    ordinarySwapRequested,
    swap.areTokensLoading,
    swap.destinationTokensLoading,
    swap.sourceTokens,
    swap.destinationTokens,
    swap.restoreSelection,
    swap.setQuoteError,
    setDestinationMode,
    walletSourcesScope
  ])

  useRheaSwapQuote({
    viewStep,
    recoveringApproval,
    scopeKey: JSON.stringify([walletSourcesScope, currentNetwork, draft.revision]),
    request: liveQuoteRequest,
    purpose: quotePurpose,
    fundingSource: zcashQuoteFundingSource,
    refreshTick: quoteRefreshTick,
    currentQuote: quoteResult,
    currentKey: liveQuoteKey,
    outputDecimals: swap.tokenOut?.decimals,
    immediate: maxSelected || (isPrivateFunding && autoReviewRequested),
    sequence: quoteRequestSequence,
    lastRequestedKey: lastRequestedQuoteKey,
    reviewRefreshTarget: reviewAfterQuoteRefresh,
    autoReviewStartedScope,
    setQuote: setQuoteResult,
    setReview: setRheaReview,
    setQuoteKey: setLiveQuoteKey,
    setAmountOut: swap.setAmountOut,
    setDepositAddress: swap.setDepositAddress,
    setQuoteError: swap.setQuoteError,
    setIsQuoting: swap.setIsQuoting,
    setQuoteRetryable,
    setTransferPreparationError
  })

  const rheaReviewScope = liveQuoteRequest
    ? JSON.stringify([
        walletSourcesScope,
        currentNetwork,
        quotePurpose,
        liveQuoteRequest.scopeKey,
        executionSourceMode,
        destinationMode,
        maxSelected ? null : liveQuoteRequest.amount
      ])
    : null
  const scopedCustomFee = customReviewFee?.scope === rheaReviewScope ? customReviewFee : null
  const reviewingApproval = pendingRheaEvmAfterApproval !== null
  const appliedPublicPrivacyFee = useRef(false)
  useEffect(() => {
    if (!publicPrivacySendRequested || appliedPublicPrivacyFee.current) return
    if (!publicPrivacySendFeeSelection || publicPrivacySendFeeSelection.kind === 'tier') {
      appliedPublicPrivacyFee.current = true
      return
    }
    if (!rheaReviewScope) return
    setCustomReviewFee({
      scope: rheaReviewScope,
      approval: false,
      selection: publicPrivacySendFeeSelection
    })
    appliedPublicPrivacyFee.current = true
  }, [publicPrivacySendFeeSelection, publicPrivacySendRequested, rheaReviewScope])
  const appliedLockedTransferFee = useRef(false)
  useEffect(() => {
    if (!lockedIncognitoTransferConfirm || appliedLockedTransferFee.current) return
    if (!lockedWithdrawFeeSelection || lockedWithdrawFeeSelection.kind === 'tier') {
      appliedLockedTransferFee.current = true
      return
    }
    if (!rheaReviewScope) return
    setCustomReviewFee({
      scope: rheaReviewScope,
      approval: false,
      selection: lockedWithdrawFeeSelection
    })
    appliedLockedTransferFee.current = true
  }, [lockedIncognitoTransferConfirm, lockedWithdrawFeeSelection, rheaReviewScope])
  const reviewedEvmFeeSelection =
    scopedCustomFee?.approval === reviewingApproval ? scopedCustomFee.selection : undefined
  const reviewedFeeTier = reviewedEvmFeeSelection ? undefined : networkFeeTier
  const loadSourceFeeTierPreviews = useCallback(
    () =>
      preparedQuoteTransfer?.family === 'evm'
        ? loadQuoteDepositEvmFeePreviews(
            preparedQuoteTransfer,
            executionSourceMode,
            reviewedFeeTier,
            gasStationSupported
          )
        : Promise.resolve({}),
    [preparedQuoteTransfer, executionSourceMode, reviewedFeeTier, gasStationSupported]
  )
  const formNetworkFee = useSwapFormNetworkFee({
    purpose:
      (ordinarySwapRequested || crossChainSendRequested) &&
      !confidentialShieldSwapActive &&
      viewStep === 'input' &&
      !recoveringApproval &&
      !isPreparingReview
        ? quotePurpose
        : null,
    quote: quoteResult,
    quoteKey: liveQuoteRequest?.key ?? null,
    liveQuoteKey,
    swapType: liveQuoteRequest?.request.swapType ?? 'EXACT_INPUT',
    requestedAmount: liveQuoteRequest?.amount,
    tokenIn: swap.tokenIn,
    tokenOut: swap.tokenOut,
    portfolio,
    walletOwnedSource,
    isZecSource: swap.isZecSource,
    executionMode: executionSourceMode,
    feeTier: networkFeeTier,
    customFee: scopedCustomFee,
    stationPaysGas: gasStationSupported,
    gasStationCatalogLoading: gasStationCatalog.loading,
    isHardwareWallet,
    isLedgerWallet,
    confidentiality: liveQuoteRequest?.request.confidentiality,
    setDepositAddress: swap.setDepositAddress
  })
  const swapStationFee = useGasStationFormFeeBalance({
    enabled:
      (ordinarySwapRequested || crossChainSendRequested) &&
      gasStationSupported &&
      walletOwnedSource?.family === 'evm' &&
      formNetworkFee.evm !== null,
    walletId: effectiveWalletId,
    networkMode: currentNetwork,
    chainId: gasStationChainId,
    feeAmountRaw: formNetworkFee.evm?.amountRaw ?? null,
    feeLoading: formNetworkFee.loading,
    l1FeeWei: formNetworkFee.evm?.feeEstimate.l1FeeWei
  })
  const swapGasBalanceNotice =
    (ordinarySwapRequested || crossChainSendRequested) &&
    walletOwnedSource?.family === 'evm' &&
    formNetworkFee.evm &&
    !formNetworkFee.loading &&
    formNetworkFee.review?.quoteHandle === quoteResult?.quoteHandle
      ? resolveGasPayerBalanceNotice({
          payer: gasStationSupported ? gas.payer : 'token',
          nativeSymbol: formatSymbol(walletOwnedSource.networkFeeAsset.metadata.symbol),
          nativeAvailableRaw: walletOwnedSource.networkFeeAsset.balance.availableRaw,
          feeRaw: formNetworkFee.evm.amountRaw,
          l1FeeWei: formNetworkFee.evm.feeEstimate.l1FeeWei,
          stationAvailable: swapStationFee.available,
          stationFreezeUsd: swapStationFee.freezeUsd
        })
      : null
  const applyFormEvmFeeSelection = (selection: EvmFeeSelection) => {
    const approval = formNetworkFee.evm?.afterApproval != null
    if (selection.kind === 'tier') {
      setCustomReviewFee(null)
      setNetworkFeeTier(selection.tier)
      return
    }
    if (!rheaReviewScope) return
    setCustomReviewFee({ scope: rheaReviewScope, approval, selection })
  }

  const nativeIntentsRequest = useMemo(() => {
    if (
      !shieldNativeZecSwap ||
      awaitingNativeDestinationRestore ||
      !sharedPairMatches ||
      !swap.selectionReady ||
      !swap.isZecSource ||
      !swap.tokenOut ||
      swap.tokenIn?.isDisplaySeed === true ||
      swap.tokenOut.isDisplaySeed === true ||
      !swap.amountIn ||
      !effectiveWalletId ||
      !effectiveAccountId ||
      !walletSourcesScope ||
      !swapFundingSource ||
      !resolvedRefundAddress ||
      currentNetwork !== 'mainnet'
    )
      return null
    try {
      const amountZats = parseDisplayUnitAmount(swap.amountIn, ZEC_DECIMALS)
      if (BigInt(amountZats) <= 0n) return null
      const destination = resolveNativeZecIntentsDestination(
        swap.tokenOut,
        portfolio,
        currentNetwork,
        nativeIntentsManagedAssets,
        nativeIntentsCatalog,
        nativeConfidentialDestinations
      )
      if (!destination) return null
      const slippageBps = Math.round(swap.slippage * 100)
      const input = {
        network: currentNetwork,
        walletId: effectiveWalletId,
        accountId: effectiveAccountId,
        amountZats,
        destination,
        refundAddress: resolvedRefundAddress,
        slippageBps,
        recipientType: 'CONFIDENTIAL_INTENTS' as const,
        userAction: 'swap' as const,
        fundingSource: swapFundingSource,
        sourceAddress: selectedSource?.quoteSourceAddress
      } as const
      return {
        scope: JSON.stringify([walletSourcesScope, input]),
        key: JSON.stringify([walletSourcesScope, draft.revision, input, quoteRefreshTick]),
        input
      }
    } catch {
      return null
    }
  }, [
    draft.revision,
    shieldNativeZecSwap,
    sharedPairMatches,
    swap.selectionReady,
    swap.isZecSource,
    swap.tokenOut,
    swap.tokenIn?.isDisplaySeed,
    swap.amountIn,
    swap.slippage,
    effectiveWalletId,
    effectiveAccountId,
    walletSourcesScope,
    resolvedRefundAddress,
    currentNetwork,
    portfolio,
    nativeIntentsManagedAssets,
    nativeIntentsCatalog,
    nativeConfidentialDestinations,
    awaitingNativeDestinationRestore,
    swapFundingSource,
    selectedSource?.quoteSourceAddress,
    quoteRefreshTick
  ])
  const handleNativeIntentsQuoteExpiry = useCallback(() => {
    setTransferPreparationError(null)
    setQuoteRefreshTick(value => value + 1)
  }, [])
  const {
    quote: nativeIntentsQuote,
    ready: nativeIntentsQuoteReady,
    requestKey: nativeIntentsRequestKey,
    requestRef: nativeIntentsRequestRef,
    submittingQuoteId: nativeIntentsSubmittingQuoteId
  } = useNativeZecSwapQuote({
    active: shieldNativeZecSwap && swap.isZecSource,
    request: nativeIntentsRequest,
    outputDecimals: swap.tokenOut?.decimals,
    effectiveWalletId,
    effectiveAccountId,
    quoteRequestSequence,
    setAmountOut: swap.setAmountOut,
    setDepositAddress: swap.setDepositAddress,
    setQuoteError: swap.setQuoteError,
    setIsQuoting: swap.setIsQuoting,
    setQuoteRetryable,
    isSending: isSending || viewStep === 'review',
    onExpire: handleNativeIntentsQuoteExpiry
  })

  const reviewLiveQuote = useCallback(
    async (
      feeTierOverride?: NetworkFeeTier,
      forceQuote = false,
      evmFeeEdit?: { approval: boolean; selection: EvmFeeSelection }
    ) => {
      if (shieldNativeZecSwap && swap.isZecSource) {
        if (hasInsufficientFunds || preparingReview.current) return
        if (
          !nativeIntentsQuoteReady ||
          !nativeIntentsQuote ||
          !nativeIntentsRequestKey ||
          !nativeIntentsRequest
        ) {
          setViewStep('input')
          setQuoteRefreshTick(value => value + 1)
          return
        }
        const review = nativeIntentsQuote.review
        const key = nativeIntentsRequestKey
        preparingReview.current = true
        setIsPreparingReview(true)
        try {
          const current = await retrySwapRead(
            () => getNativeZecIntentsSwap(review.quoteId),
            () => nativeIntentsRequestRef.current?.key === key
          )
          if (nativeIntentsRequestRef.current?.key !== key) return
          if (
            current.quoteId !== review.quoteId ||
            current.expiresAt <= Date.now() + 5_000 ||
            current.walletId !== effectiveWalletId ||
            current.accountId !== effectiveAccountId ||
            current.depositAddress !== review.depositAddress ||
            current.amountZats !== review.amountZats ||
            !sameNativeZecDestination(current.destination, review.destination) ||
            !sameNativeZecQuoteBinding(current.quoteBinding, review.quoteBinding)
          )
            throw new Error('Intents Swap quote changed. Review again.')
          beginQuoteReview(nativeIntentsRequest.scope, nativeZecQuoteTerms(review))
          setViewStep('review')
        } catch (error) {
          if (nativeIntentsRequestRef.current?.key !== key) return
          const failure = getRheaSwapQuoteFailure(error)
          swap.setQuoteError(failure.message)
          setQuoteRetryable(failure.retryable)
          setViewStep('input')
        } finally {
          preparingReview.current = false
          setIsPreparingReview(false)
        }
        return
      }
      if (hasInsufficientFunds || preparingReview.current) return
      let resultToReview = quoteResult
      const previousQuote = viewStep === 'review' || recoveringApproval ? quoteResult : null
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
            sourceAmount: quotedDebitRaw(
              liveQuoteRequest.request.swapType,
              liveQuoteRequest.amount,
              resultToReview.amountIn
            ),
            ...(carriedPreview ?? rheaQuoteTerms(resultToReview))
          },
          carriedPreview ? undefined : resultToReview.quoteHandle
        )
      }
      const refreshReviewQuote =
        (recoveringApproval && forceQuote) ||
        (viewStep === 'review' &&
          liveQuoteKey === requestKey &&
          (feeTierOverride !== undefined || evmFeeEdit !== undefined || forceQuote))
      if (
        !liveQuoteRequest ||
        !rheaReviewScope ||
        !requestKey ||
        !tokenIn ||
        !tokenOut ||
        ((!resultToReview ||
          liveQuoteKey !== requestKey ||
          !isRheaSwapQuoteFresh(resultToReview)) &&
          !refreshReviewQuote)
      ) {
        if (viewStep === 'review') {
          if (!liveQuoteRequest || !tokenIn || !tokenOut) {
            setTransferPreparationError(t('swap.inputsChanged'))
            return
          }
          // Preserve the reviewed layout while the bound replacement quote is requested.
          reviewAfterQuoteRefresh.current = createSwapQuoteRefreshTarget(liveQuoteRequest)
          setTransferPreparationError(null)
        } else {
          reviewAfterQuoteRefresh.current = createSwapQuoteRefreshTarget(liveQuoteRequest)
          setQuoteResult(null)
          swap.setAmountOut('')
          setViewStep('input')
        }
        setLiveQuoteKey(null)
        swap.setDepositAddress('')
        setQuoteRefreshTick(current => current + 1)
        return
      }

      preparingReview.current = true
      setIsPreparingReview(true)
      setTransferPreparationError(null)
      setSwapFeeError(null)
      if (feeTierOverride) setNetworkFeeTier(feeTierOverride)
      const requestSequence = ++quoteRequestSequence.current
      const requestId = createDebugRequestId('swap-prepare')
      let failedStage = 'discard-previous-preparation'
      const measure = <T,>(stage: string, operation: () => Promise<T>): Promise<T> => {
        failedStage = stage
        return traceDebugStage(requestId, stage, operation)
      }
      const measureRead = <T,>(stage: string, read: () => Promise<T>): Promise<T> =>
        measure(
          stage,
          recoveringApproval
            ? read
            : () => retrySwapRead(read, () => requestSequence === quoteRequestSequence.current)
        )
      try {
        await measure('discard-previous-preparation', discardPreparedQuoteTransfer)
        if (requestSequence !== quoteRequestSequence.current) return
        if (forceQuote || !resultToReview || !isRheaSwapQuoteFresh(resultToReview)) {
          resultToReview = await measureRead('refresh-review-quote', () =>
            rheaSwapClient.quote(liveQuoteRequest.request, quotePurpose, zcashQuoteFundingSource)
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
          {
            ...rheaQuoteTerms(result),
            sourceAmount: quotedDebitRaw(
              liveQuoteRequest.request.swapType,
              liveQuoteRequest.amount,
              result.amountIn
            )
          },
          result.quoteHandle
        )
        if (
          isPrivateFunding &&
          privateFundingMinimumRaw &&
          /^\d+$/.test(privateFundingMinimumRaw) &&
          BigInt(result.minAmountOut) < BigInt(privateFundingMinimumRaw)
        ) {
          const message = `Increase the amount to receive enough ${tokenOut.symbol}`
          swap.setQuoteError(message)
          if (lockedAssetFlowRequested || feeTierOverride) setTransferPreparationError(message)
          return
        }
        const review =
          formNetworkFee.review?.quoteHandle === result.quoteHandle
            ? formNetworkFee.review
            : await measure('rhea-prepare', () => rheaSwapClient.prepare(result.quoteHandle))
        if (requestSequence !== quoteRequestSequence.current) {
          if (newlyQuoted) await rheaSwapClient.discard(result.quoteHandle).catch(() => {})
          return
        }
        assertSwapReviewMatchesRequest(review, {
          quote: result,
          swapType: liveQuoteRequest.request.swapType ?? 'EXACT_INPUT',
          requestedAmount: liveQuoteRequest.amount
        })
        if (
          isPrivateFunding &&
          privateFundingMinimumRaw &&
          /^\d+$/.test(privateFundingMinimumRaw) &&
          BigInt(review.minAmountOut) < BigInt(privateFundingMinimumRaw)
        ) {
          const message = `Increase the amount to receive enough ${tokenOut.symbol}`
          swap.setQuoteError(message)
          if (lockedAssetFlowRequested || feeTierOverride) setTransferPreparationError(message)
          return
        }
        let preparedBalanceTransferReview: PrivateBalanceTransferReview | null = null
        let preparationNotice: string | null = null
        if (swap.isZecSource) {
          if (
            review.execution.kind !== 'zcash-transfer' ||
            !review.execution.target ||
            review.execution.amountRaw !== review.amountIn
          ) {
            throw new Error('Zcash transaction amount differs from the quote. Get a new quote.')
          }

          const transferTarget = review.execution.target
          const preparedDepositAmount = formatBaseUnitDecimalAmount(review.amountIn, ZEC_DECIMALS)
          const preparedFeeEstimate = await measure('zcash-estimate-fee', () =>
            estimateDeposit(feeTier, transferTarget, requestId, preparedDepositAmount)
          )
          if (requestSequence !== quoteRequestSequence.current) return
          const preparedFeeZats = Number(preparedFeeEstimate.feeZats)
          if (
            !/^\d+$/.test(preparedFeeEstimate.feeZats) ||
            !Number.isSafeInteger(preparedFeeZats) ||
            preparedFeeZats <= 0
          )
            throw new Error('Invalid network fee estimate')
          if (
            safeBig(preparedDepositAmount)
              .plus(formatBaseUnitDecimalAmount(preparedFeeEstimate.feeZats, ZEC_DECIMALS))
              .gt(zcashFundingBalance.available)
          ) {
            throw new InsufficientBalanceError('ZEC')
          }
        } else {
          if (!walletOwnedSource) throw new Error('The selected source asset is unavailable')
          const binding = createRheaSwapBinding({
            source: walletOwnedSource,
            portfolio,
            purpose: quotePurpose,
            tokenIn,
            tokenOut,
            quote: result,
            review,
            confidentiality: liveQuoteRequest.request.confidentiality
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
          if (
            walletOwnedSource.family === 'bitcoin' &&
            review.execution.kind === 'bitcoin-transfer'
          ) {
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
            (review.execution.kind === 'evm-transaction' ||
              review.execution.kind === 'evm-signature')
          ) {
            const evmReviewInput = {
              source: walletOwnedSource,
              execution: review.execution.kind,
              binding,
              executionMode: executionSourceMode,
              isHardwareWallet,
              isLedgerWallet,
              allowCombinedApproval: ordinarySwapRequested || crossChainSendRequested,
              feeTier:
                lockedWithdrawFeeSelection?.kind === 'tier'
                  ? lockedWithdrawFeeSelection.tier
                  : publicPrivacySendFeeSelection?.kind === 'tier' &&
                      feeTierOverride === undefined &&
                      !evmFeeEdit
                    ? publicPrivacySendFeeSelection.tier
                    : (feeTierOverride ?? networkFeeTier),
              feeEdit: evmFeeEdit,
              customFee:
                lockedWithdrawFeeSelection && lockedWithdrawFeeSelection.kind !== 'tier'
                  ? { approval: reviewingApproval, selection: lockedWithdrawFeeSelection }
                  : publicPrivacySendFeeSelection &&
                      publicPrivacySendFeeSelection.kind !== 'tier' &&
                      !evmFeeEdit
                    ? {
                        approval: reviewingApproval,
                        selection: publicPrivacySendFeeSelection
                      }
                    : scopedCustomFee,
              debugRequestId: requestId,
              isCurrent: () => requestSequence === quoteRequestSequence.current,
              measure,
              measureRead
            }
            const stationPath =
              (lockedWithdrawGasPayer ?? gas.payer) === 'station' &&
              supportsGasStation(
                {
                  chainId: walletOwnedSource.chain.chain.id,
                  family: walletOwnedSource.family
                },
                currentGasStationChains()
              ) &&
              review.execution.kind === 'evm-transaction'
            const applyEstimate = async (stationPaysGas: boolean) => {
              const estimated = await estimateRheaEvmReview({
                ...evmReviewInput,
                stationPaysGas
              })
              if (estimated.kind === 'cancelled') return 'cancelled' as const
              if (estimated.kind === 'blocked') {
                preparationNotice = estimated.notice
                return 'blocked' as const
              }
              if (estimated.kind === 'signature-required') return 'signature-required' as const
              setStationEvmEstimate(estimated.estimate)
              pendingEvmAfterApproval = estimated.estimate.afterApproval
              return 'estimated' as const
            }
            if (stationPath) {
              const estimated = await applyEstimate(true)
              if (estimated === 'cancelled') return
            } else {
              try {
                const evmReview = await prepareRheaEvmReview(evmReviewInput)
                if (evmReview.kind === 'cancelled') return
                if (evmReview.kind === 'blocked') {
                  if (
                    evmReview.reason === 'insufficient-funds' &&
                    review.execution.kind === 'evm-transaction' &&
                    supportsGasStation(
                      {
                        chainId: walletOwnedSource.chain.chain.id,
                        family: walletOwnedSource.family
                      },
                      currentGasStationChains()
                    )
                  ) {
                    gas.setPayer('station')
                    const estimated = await applyEstimate(true)
                    if (estimated === 'cancelled') return
                  } else {
                    preparationNotice = evmReview.notice
                  }
                } else if (evmReview.kind === 'prepared') {
                  prepared = evmReview.transfer
                  pendingEvmAfterApproval = evmReview.afterApproval
                  setStationEvmEstimate(null)
                } else {
                  if (requestSequence !== quoteRequestSequence.current) return
                  const signatureReview = await measure('rhea-prepare-evm-signature', () =>
                    rheaSwapClient.prepareEvmSignature(
                      result.quoteHandle,
                      binding,
                      executionSourceMode
                    )
                  )
                  if (requestSequence !== quoteRequestSequence.current) {
                    await rheaSwapClient.cancelEvmSignature(result.quoteHandle).catch(() => {})
                    return
                  }
                  pendingRheaSigningQuote.current = {
                    kind: 'evm-signature',
                    quoteHandle: result.quoteHandle
                  }
                  setRheaSigningReview({ kind: 'evm-signature', review: signatureReview })
                }
              } catch (error) {
                if (
                  review.execution.kind === 'evm-transaction' &&
                  supportsGasStation(
                    {
                      chainId: walletOwnedSource.chain.chain.id,
                      family: walletOwnedSource.family
                    },
                    currentGasStationChains()
                  ) &&
                  error instanceof EvmWalletClientError &&
                  error.code === 'insufficient-funds'
                ) {
                  const estimated = await applyEstimate(true)
                  if (estimated === 'cancelled') return
                } else {
                  throw error
                }
              }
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
            setRheaSigningReview({ kind: 'solana-transaction', review: solanaReview })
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
            setRheaSigningReview({ kind: 'near-transaction-batch', review: nearReview })
          } else {
            throw new Error('The source wallet does not support this swap route.')
          }
          if (requestSequence !== quoteRequestSequence.current) {
            if (prepared) await quoteDepositTransferClient.reject(prepared).catch(() => {})
            return
          }
          if (prepared) {
            pendingQuoteTransfer.current = prepared
            setPreparedQuoteTransfer(prepared)
            setPendingRheaEvmAfterApproval(pendingEvmAfterApproval)
            if (
              prepared.family === 'evm' &&
              evmFeeEdit?.approval === Boolean(pendingEvmAfterApproval)
            ) {
              const { approval, selection } = evmFeeEdit
              if (selection.kind === 'tier') {
                setCustomReviewFee(null)
                setNetworkFeeTier(selection.tier)
              } else {
                setCustomReviewFee({ scope: rheaReviewScope, approval, selection })
              }
            }
          } else if (pendingEvmAfterApproval) {
            setPendingRheaEvmAfterApproval(pendingEvmAfterApproval)
            if (evmFeeEdit?.approval === true) {
              const { approval, selection } = evmFeeEdit
              if (selection.kind === 'tier') {
                setCustomReviewFee(null)
                setNetworkFeeTier(selection.tier)
              } else {
                setCustomReviewFee({ scope: rheaReviewScope, approval, selection })
              }
            }
          }
        }
        if (recoveringApproval && preparationNotice) throw new Error(preparationNotice)
        if (!isRheaSwapQuoteFresh(result)) throw new Error('Swap quote expired. Refresh it.')
        if (newlyQuoted) {
          setQuoteResult(result)
          setLiveQuoteKey(requestKey)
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
        setRheaReview(review)
        setTransferPreparationError(preparationNotice)
        prepareRequoteKey.current = null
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
        setViewStep('review')
      } catch (error) {
        if (requestSequence === quoteRequestSequence.current) {
          if (newlyQuoted && resultToReview)
            await rheaSwapClient.discard(resultToReview.quoteHandle).catch(() => {})
          await discardPreparedQuoteTransfer()
          if (requestSequence !== quoteRequestSequence.current) return
          const quoteFailure =
            ordinarySwapRequested &&
            (failedStage === 'refresh-review-quote' || failedStage === 'rhea-prepare')
              ? getRheaSwapQuoteFailure(error)
              : null
          if (recoveringApproval) {
            const message = quoteFailure?.message ?? getRheaSwapErrorMessage(error)
            setApprovalRecovery(current => current && { ...current, error: message })
            return
          }
          const requoteMessage = getSwapPrepareRequoteMessage(failedStage, error)
          if (requoteMessage && requestKey) {
            const retry = prepareRequoteKey.current !== requestKey
            prepareRequoteKey.current = requestKey
            reviewAfterQuoteRefresh.current = retry
              ? createSwapQuoteRefreshTarget(liveQuoteRequest)
              : null
            if (viewStep !== 'review') {
              setViewStep('input')
              setQuoteResult(null)
              setRheaReview(null)
              swap.setAmountOut('')
            }
            setLiveQuoteKey(null)
            swap.setDepositAddress('')
            if (retry) setQuoteRefreshTick(current => current + 1)
            else {
              if (viewStep === 'review') setTransferPreparationError(requoteMessage)
              else swap.setQuoteError(requoteMessage)
              setQuoteRetryable(true)
            }
            return
          }
          if (isPrivateFunding) {
            setIsPrivateFundingSubmitting(false)
          }
          const message = quoteFailure?.message ?? getRheaSwapErrorMessage(error)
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
            setTransferPreparationError(message)
          else {
            setQuoteResult(null)
            setLiveQuoteKey(null)
            swap.setAmountOut('')
            swap.setQuoteError(message)
            setQuoteRetryable(quoteFailure?.retryable ?? classifyError(error).retryable)
          }
        }
        if (feeTierOverride || evmFeeEdit) throw new Error(getRheaSwapErrorMessage(error))
      } finally {
        preparingReview.current = false
        setIsPreparingReview(false)
      }
    },
    [
      shieldNativeZecSwap,
      nativeIntentsQuoteReady,
      nativeIntentsQuote,
      nativeIntentsRequestKey,
      nativeIntentsRequest,
      rheaReviewScope,
      beginQuoteReview,
      stageQuoteReview,
      publicPrivacySendRequested,
      location.pathname,
      location.search,
      quoteResult,
      liveQuoteRequest,
      liveQuoteKey,
      viewStep,
      recoveringApproval,
      hasInsufficientFunds,
      maxSelected,
      swap,
      walletOwnedSource,
      portfolio,
      resolvedRecipientAddress,
      requiresRecipientAddress,
      estimateDeposit,
      feeTier,
      zcashQuoteFundingSource,
      networkFeeTier,
      scopedCustomFee,
      executionSourceMode,
      isHardwareWallet,
      isLedgerWallet,
      ordinarySwapRequested,
      addRecentRecipientAddress,
      discardPreparedQuoteTransfer,
      isPrivateFunding,
      crossChainSendRequested,
      quotePurpose,
      mainWalletOwnedSource,
      walletDestinationTarget,
      privateFundingRequestId,
      privateFundingMinimumRaw,
      effectiveWalletId,
      effectiveAccountId,
      lockedAssetFlowRequested,
      zcashFundingBalance.available,
      gas.payer,
      gas.setPayer,
      formNetworkFee.review,
      lockedWithdrawFeeSelection,
      lockedWithdrawGasPayer
    ]
  )

  useEffect(() => {
    if (
      viewStep !== 'input' ||
      !gasStationSupported ||
      gas.payer === 'station' ||
      walletOwnedSource?.networkFeeAsset.balance.availableRaw !== '0'
    ) {
      return
    }
    gas.setPayer('station')
  }, [
    gas.payer,
    gas.setPayer,
    gasStationSupported,
    viewStep,
    walletOwnedSource?.networkFeeAsset.balance.availableRaw
  ])

  const previousGasPayer = useRef(gas.payer)
  useEffect(() => {
    if (previousGasPayer.current === gas.payer) return
    previousGasPayer.current = gas.payer
    if (viewStep !== 'review' || !gasStationSupported) return
    void reviewLiveQuote()
  }, [gasStationSupported, gas.payer, reviewLiveQuote, viewStep])

  useEffect(() => {
    if (
      !autoReviewRequested ||
      viewStep !== 'input' ||
      !lockedAssetFlowReady ||
      !publicPrivacySendRouteReady ||
      !publicPrivacySendRecipientReady ||
      !publicPrivacySendFundingReady ||
      hasInsufficientFunds ||
      (lockedWithdrawGasPayer !== null && gas.payer !== lockedWithdrawGasPayer) ||
      (publicPrivacySendGasPayer !== null && gas.payer !== publicPrivacySendGasPayer) ||
      (publicPrivacySendFeeSelection !== null &&
        publicPrivacySendFeeSelection.kind !== 'tier' &&
        JSON.stringify(scopedCustomFee?.selection) !==
          JSON.stringify(publicPrivacySendFeeSelection)) ||
      (lockedWithdrawFeeSelection !== null &&
        lockedWithdrawFeeSelection.kind !== 'tier' &&
        JSON.stringify(scopedCustomFee?.selection) !== JSON.stringify(lockedWithdrawFeeSelection))
    ) {
      return
    }
    const scope = [
      walletSourcesScope,
      isPrivateFunding ? 'fund' : privateTransferRequested ? 'transfer' : 'swap',
      swap.tokenIn?.assetId,
      swap.tokenOut?.assetId,
      swap.amountIn,
      resolvedRecipientAddress
    ].join(':')
    if (autoReviewStartedScope.current === scope) return

    if (isPrivateFunding || privateTransferRequested) {
      if (
        swap.isQuoting ||
        !quoteResult ||
        !liveQuoteRequest ||
        liveQuoteKey !== liveQuoteRequest.key ||
        !isRheaSwapQuoteFresh(quoteResult)
      ) {
        return
      }
    } else {
      return
    }

    autoReviewStartedScope.current = scope
    void reviewLiveQuote()
  }, [
    autoReviewRequested,
    hasInsufficientFunds,
    isPrivateFunding,
    isPrivateFundingSubmitting,
    liveQuoteKey,
    liveQuoteRequest,
    lockedAssetFlowReady,
    publicPrivacySendRouteReady,
    publicPrivacySendRecipientReady,
    publicPrivacySendFundingReady,
    mainWalletOwnedSource,
    privateTransferRequested,
    quoteResult,
    resolvedRecipientAddress,
    reviewLiveQuote,
    swap.amountIn,
    swap.isQuoting,
    swap.tokenIn?.assetId,
    swap.tokenOut?.assetId,
    viewStep,
    walletDestinationTarget,
    walletSourcesScope,
    gas.payer,
    lockedWithdrawGasPayer,
    publicPrivacySendGasPayer,
    publicPrivacySendFeeSelection,
    lockedWithdrawFeeSelection,
    scopedCustomFee
  ])

  useResumeRheaSwapReview({
    target: reviewAfterQuoteRefresh,
    request: liveQuoteRequest,
    quoteKey: liveQuoteKey,
    quote: quoteResult,
    isQuoting: swap.isQuoting,
    onReview: reviewLiveQuote
  })

  const { resultReturnPath } = resolveSwapResultReturnPaths({
    sourceAssetId: requestedSourceAssetId ?? swap.tokenIn?.assetId,
    originPath: crossChainSend?.originPath ?? searchParams.get('originPath'),
    crossChainScopeMatches: crossChainSendScopeMatches,
    crossChainSend: crossChainSendRequested,
    publicPrivacySend: publicPrivacySendRequested,
    privateBalanceTransfer: privateBalanceTransferRequested,
    privateTransfer: privateTransferRequested,
    privateFundingRequestId,
    walletId: effectiveWalletId,
    accountId: effectiveAccountId,
    sourceMode,
    shieldSelected: shieldSwapSelected,
    shieldSource: shieldZecSource
  })
  const sourceNetworkFee =
    getPreparedSwapNetworkFee(preparedQuoteTransfer) ??
    (stationEvmEstimate && walletOwnedSource?.family === 'evm'
      ? {
          amount: formatBaseUnitAmount(
            stationEvmEstimate.feeEstimate.maximumFeeWei,
            walletOwnedSource.networkFeeAsset.metadata.decimals
          ),
          symbol: walletOwnedSource.networkFeeAsset.metadata.symbol
        }
      : null)
  const sourceAddress = swap.isZecSource ? zcashSourceAddress : walletOwnedSource?.refundAddress
  const internalDestination = nativeIntentsQuote?.review.recipientType === 'CONFIDENTIAL_INTENTS'
  const reviewDetails =
    ordinarySwapRequested && effectiveWalletId && effectiveAccountId
      ? {
          accountKey: buildAccountKey(currentNetwork, effectiveWalletId, effectiveAccountId),
          senderAddress: sourceAddress,
          recipient: internalDestination ? undefined : quoteResult?.recipient,
          privateRecipient: !requiresRecipientAddress && destinationMode === 'private',
          fee: swap.isZecSource
            ? { value: networkFee, symbol: 'ZEC' }
            : sourceNetworkFee
              ? {
                  value: sourceNetworkFee.amount,
                  symbol: sourceNetworkFee.symbol,
                  label: preparedQuoteTransfer?.family === 'evm' ? 'Max network fee' : 'Network fee'
                }
              : undefined
        }
      : undefined
  const swapResultRouter =
    quoteResult?.router ??
    (internalDestination
      ? 'NEAR Confidential Intents'
      : nativeIntentsQuote
        ? 'Near Intents'
        : undefined)

  const replaceSwapRoute =
    ordinarySwapRequested ||
    crossChainSendRequested ||
    publicPrivacySendRequested ||
    (privateBalanceTransferRequested && !privateFundingRequestId)
  const navigateToSwapResult = useCallback(
    (
      txHash?: string,
      originChain?: string,
      activityTransactionId?: string,
      signedOrder?: boolean,
      zcashTransaction?: { accountKey: string; transactionId?: string },
      approvalProgress?: SwapApprovalProgress
    ) => {
      setIsPrivateFundingSubmitting(false)
      setResult(
        {
          type: 'swap',
          activityDomain,
          depositAddress: swap.depositAddress,
          status: null,
          tokenInSymbol: swap.tokenIn?.symbol || '',
          tokenOutSymbol: swap.tokenOut?.symbol || '',
          amountIn: swap.amountIn,
          amountOut: swap.amountOut,
          destinationAsset: swap.tokenOut?.assetId,
          destinationChain: swap.tokenOut?.blockchain,
          originChain:
            originChain ||
            swap.tokenIn?.blockchain ||
            getChainFromAssetId(swap.tokenIn?.assetId || ''),
          originTxHash: txHash,
          activityTransactionId,
          reviewDetails,
          approvalProgress,
          ...(zcashTransaction
            ? {
                zcashAccountKey: zcashTransaction.accountKey,
                zcashTransactionId: zcashTransaction.transactionId,
                fee: networkFee
              }
            : {}),
          signedOrder,
          sourceExecutionMode: executionSourceMode,
          rheaQuoteHandle: quoteResult?.quoteHandle,
          ...(nativeIntentsQuote && swap.isZecSource
            ? {
                nativeIntentsQuoteHandle: nativeIntentsQuote.review.quoteId,
                nativeIntentsInternalDestination: internalDestination
              }
            : {}),
          router: swapResultRouter,
          ...(crossChainSendRequested
            ? { actionName: 'Cross-chain Send' }
            : privateTransferRequested || isPrivateFunding
              ? { actionName: balanceAction ?? 'Transfer' }
              : {}),
          ...(privateFundingRequestId
            ? { approvalRequestIdAfterFunding: privateFundingRequestId }
            : {})
        },
        resultReturnPath
      )
      navigate('/transaction-result', { replace: replaceSwapRoute })
    },
    [
      activityDomain,
      networkFee,
      swap,
      quoteResult?.quoteHandle,
      swapResultRouter,
      reviewDetails,
      internalDestination,
      nativeIntentsQuote,
      swap.isZecSource,
      navigate,
      setResult,
      privateTransferRequested,
      isPrivateFunding,
      replaceSwapRoute,
      crossChainSendRequested,
      privateFundingRequestId,
      resultReturnPath,
      executionSourceMode
    ]
  )

  const refreshExpiredReview = useCallback(async () => {
    if (gas.frozen) return
    if (viewStep === 'review') {
      await reviewLiveQuote()
      return
    }
    const sequence = ++quoteRequestSequence.current
    const scope = activeScopeRef.current
    const refreshTarget = createSwapQuoteRefreshTarget(liveQuoteRequest)
    setIsPrivateFundingSubmitting(false)
    await discardPreparedQuoteTransfer()
    if (sequence !== quoteRequestSequence.current || scope !== activeScopeRef.current) return
    reviewAfterQuoteRefresh.current = refreshTarget
    autoReviewStartedScope.current = null
    setViewStep('input')
    setQuoteResult(null)
    setRheaReview(null)
    setLiveQuoteKey(null)
    swap.setDepositAddress('')
    setQuoteRefreshTick(current => current + 1)
  }, [
    discardPreparedQuoteTransfer,
    gas.frozen,
    liveQuoteRequest,
    reviewLiveQuote,
    swap.setDepositAddress,
    viewStep
  ])

  const nativeReviewScope = nativeIntentsRequest?.scope ?? null
  const nativeReview = nativeIntentsQuoteReady ? nativeIntentsQuote?.review : undefined
  useEffect(() => {
    if (viewStep !== 'review' || !nativeReviewScope || !nativeReview) return
    stageQuoteReview(nativeReviewScope, {
      id: nativeReview.quoteId,
      terms: nativeZecQuoteTerms(nativeReview),
      expiresAt: nativeReview.expiresAt
    })
  }, [viewStep, nativeReviewScope, nativeReview, stageQuoteReview])

  const rheaReviewId = rheaReview
    ? JSON.stringify([rheaReview.quoteHandle, rheaReview.executionId])
    : null
  const rheaReviewMatchesRequest = Boolean(
    quoteResult &&
    rheaReview &&
    quoteResult.quoteHandle === rheaReview.quoteHandle &&
    liveQuoteKey &&
    liveQuoteKey === liveQuoteRequest?.key
  )
  const rheaQuoteAccepted =
    rheaReviewMatchesRequest && isQuoteReviewAccepted(rheaReviewScope, rheaReviewId)
  const rheaReviewStatus = describeQuoteReview(rheaReviewScope, rheaReviewId)
  const nativeReviewStatus = describeQuoteReview(nativeReviewScope, nativeReview?.quoteId ?? null)
  const acceptRheaQuote = () => {
    if (
      isPreparingReview ||
      isSending ||
      reviewAfterQuoteRefresh.current ||
      transferPreparationError
    )
      return
    if (!rheaReviewMatchesRequest || !acceptQuoteReview(rheaReviewScope, rheaReviewId)) {
      void refreshExpiredReview()
    }
  }
  const reviewExpired = useQuoteReviewTimer({
    expiresAt:
      quoteResult && isRheaSwapQuoteFresh(quoteResult)
        ? getRheaSwapQuoteDeadline(quoteResult)
        : quoteResult
          ? 0
          : null,
    active:
      viewStep === 'review' &&
      !shieldNativeZecSwap &&
      !isPreparingReview &&
      !isSending &&
      !gas.frozen,
    refresh:
      rheaQuoteAccepted &&
      !transferPreparationError &&
      !privateBalanceTransferRequested &&
      !publicPrivacySendRequested
        ? () => void reviewLiveQuote(undefined, true)
        : undefined,
    autoRefreshMs: 60_000
  })
  useQuoteReviewTimer({
    expiresAt: nativeIntentsQuote?.review.expiresAt ?? null,
    active: viewStep === 'review' && shieldNativeZecSwap && !isSending,
    refresh:
      nativeReview && isQuoteReviewAccepted(nativeReviewScope, nativeReview.quoteId)
        ? handleNativeIntentsQuoteExpiry
        : undefined,
    autoRefreshMs: Number.POSITIVE_INFINITY
  })

  const handleConfirmSwap = useCallback(async () => {
    if (shieldNativeZecSwap && swap.isZecSource) {
      if (
        viewStep !== 'review' ||
        !nativeIntentsQuoteReady ||
        !nativeIntentsQuote ||
        !nativeIntentsRequestKey ||
        !isQuoteReviewAccepted(nativeReviewScope, nativeIntentsQuote.review.quoteId) ||
        !effectiveWalletId ||
        !effectiveAccountId ||
        !zcashSourceAddress ||
        !swapFundingSource ||
        !swap.tokenOut ||
        hasInsufficientFunds ||
        isSending ||
        feeConfirmationInFlight.current
      )
        return
      const review = nativeIntentsQuote.review
      if (!selectedFee.ready) {
        feeEstimate.retry()
        return
      }
      feeConfirmationInFlight.current = true
      setSendPhase('checking-fee')
      setRefreshedNativeFeeScope(null)
      setTransferPreparationError(null)
      const sequence = quoteRequestSequence.current
      const isCurrentReview = () => {
        const active = useWalletStore.getState()
        return (
          sequence === quoteRequestSequence.current &&
          nativeIntentsRequestRef.current?.key === nativeIntentsRequestKey &&
          active.currentNetwork === currentNetwork &&
          active.currentWalletId === effectiveWalletId &&
          active.currentAccountId === effectiveAccountId
        )
      }
      const refreshFee = () => {
        setRefreshedNativeFeeScope(nativeReviewScope)
        feeEstimate.retry()
      }
      try {
        const feeKey = feeSelectionKey
        const current = await getNativeZecIntentsSwap(review.quoteId)
        if (!isCurrentReview()) return
        if (
          current.quoteId !== review.quoteId ||
          current.walletId !== effectiveWalletId ||
          current.accountId !== effectiveAccountId ||
          current.amountZats !== review.amountZats ||
          current.depositAddress !== review.depositAddress ||
          current.refundAddress !== review.refundAddress ||
          !sameNativeZecDestination(current.destination, review.destination) ||
          !sameNativeZecQuoteBinding(current.quoteBinding, review.quoteBinding) ||
          current.expiresAt <= Date.now() + 5_000
        )
          throw new Error('Intents Swap quote changed. Review again.')
        const estimate = await estimateDeposit(feeTier, review.depositAddress)
        if (!isCurrentReview() || latestFee.current.feeSelectionKey !== feeKey) return
        if (review.expiresAt <= Date.now() + 5_000) {
          handleNativeIntentsQuoteExpiry()
          return
        }
        const payment = resolveReviewedPayment(selectedFee, latestFee.current, estimate)
        if (!payment) {
          refreshFee()
          return
        }
        setSendPhase('submitting')
        const monitorParams = {
          depositAddress: review.depositAddress,
          tokenInSymbol: 'ZEC',
          tokenOutSymbol: swap.tokenOut.symbol,
          amountOut: formatBaseUnitDecimalAmount(review.expectedOutputRaw, swap.tokenOut.decimals),
          actionName: 'Swap',
          originChain: 'zcash',
          destinationChain: swap.tokenOut.blockchain
        }
        if (isHardwareWallet) {
          const { feeQuoteId, marginalFeeZats } = payment
          if (!feeQuoteId || !marginalFeeZats) {
            refreshFee()
            return
          }
          nativeIntentsSubmittingQuoteId.current = review.quoteId
          const request = {
            kind: 'swap' as const,
            walletId: effectiveWalletId,
            accountId: effectiveAccountId,
            to: review.depositAddress,
            amount: review.amountZec,
            displayTo: review.destination.recipient,
            quoteBinding: review.quoteBinding,
            monitorParams,
            fundingSource: swapFundingSource,
            marginalFeeZats,
            feeQuoteId,
            feeTier
          }
          if (!isSidePanelSurface(window.location.search)) {
            await openHardwareSignTab(request)
            window.close()
            return
          }
          const outcome = await openHardwareSignAndWait(request)
          if (outcome.status === 'success') {
            navigateToSwapResult(outcome.txHash, 'zcash', outcome.transactionId, false, {
              accountKey: outcome.accountKey,
              transactionId: outcome.transactionId
            })
          } else if (outcome.status === 'timeout') {
            setTransferPreparationError(t('send.hardwareTimeout'))
          }
          return
        }
        nativeIntentsSubmittingQuoteId.current = review.quoteId
        const result = await sendTransaction({
          to: review.depositAddress,
          amount: review.amountZec,
          from: zcashSourceAddress,
          fromType: swapFundingSource,
          txType: 'swap',
          displayTo: review.destination.recipient,
          quoteBinding: review.quoteBinding,
          monitorParams,
          ...payment,
          fee: networkFee,
          expectedAccountKey: buildAccountKey(currentNetwork, effectiveWalletId, effectiveAccountId)
        })
        if (!isCurrentReview()) return
        if (result.step === 'sync-required') {
          handleNativeIntentsQuoteExpiry()
          return
        }
        if (result.step === 'success' || result.step === 'pending' || result.txHash) {
          navigateToSwapResult(
            result.txHash,
            'zcash',
            result.transactionId,
            false,
            result.accountKey
              ? { accountKey: result.accountKey, transactionId: result.transactionId }
              : undefined
          )
          return
        }
        if (result.failureCode === ZCASH_FEE_QUOTE_EXPIRED) {
          refreshFee()
          handleNativeIntentsQuoteExpiry()
          return
        }
        if (result.error) console.error(result.error)
        setResult(
          {
            type: 'zcash',
            step: 'failed',
            amount: review.amountZec,
            customTitle: 'Swap not completed',
            error: result.error
          },
          resultReturnPath
        )
        navigate('/transaction-result', { replace: ordinarySwapRequested })
      } catch (error) {
        if (!isCurrentReview()) return
        if (error instanceof ZcashSyncRequiredError) {
          zcashWalletRuntimeClient.requestSync()
          feeEstimate.retry()
          return
        }
        console.error(error)
        if (error instanceof ZcashFeeQuoteExpiredError) refreshFee()
        else setTransferPreparationError(getSwapSubmissionErrorMessage(error))
      } finally {
        setSendPhase('idle')
        feeConfirmationInFlight.current = false
      }
      return
    }
    if (
      viewStep === 'review' &&
      (isPreparingReview ||
        isSending ||
        Boolean(transferPreparationError) ||
        !rheaReviewMatchesRequest ||
        !isQuoteReviewAccepted(rheaReviewScope, rheaReviewId))
    ) {
      if (quoteResult && !isRheaSwapQuoteFresh(quoteResult)) await refreshExpiredReview()
      return
    }
    if (
      privateBalanceTransferRequested &&
      (!privateBalanceTransferReview ||
        privateBalanceTransferReview.quoteHandle !== quoteResult?.quoteHandle ||
        privateBalanceTransferReview.executionId !== rheaReview?.executionId)
    ) {
      await refreshExpiredReview()
      return
    }
    const stationEstimateReady =
      Boolean(stationEvmEstimate) &&
      !preparedQuoteTransfer &&
      walletOwnedSource?.family === 'evm' &&
      rheaReview?.execution.kind === 'evm-transaction'
    const reviewAction = resolveSwapReviewAction({
      isZecSource: swap.isZecSource,
      hasDepositAddress: Boolean(swap.depositAddress),
      hasSigningReview: Boolean(rheaSigningReview),
      hasPreparedTransfer: Boolean(preparedQuoteTransfer),
      stationEstimateReady
    })
    if (reviewAction === 'unavailable') {
      await refreshExpiredReview()
      return
    }
    if (hasInsufficientFunds || preparedFeeUnaffordable) return
    if (!quoteResult || !isRheaSwapQuoteFresh(quoteResult)) {
      await refreshExpiredReview()
      return
    }
    const signingExpiresAt =
      rheaSigningReview?.review.expiresAt ??
      (preparedQuoteTransfer?.family === 'evm'
        ? preparedQuoteTransfer.review.review.expiresAt
        : null)
    if (signingExpiresAt !== null && signingExpiresAt <= Date.now()) {
      await refreshExpiredReview()
      return
    }
    if (reviewAction === 'wallet-signing' && rheaSigningReview) {
      const signingReview = rheaSigningReview.review
      setSendPhase('submitting')
      try {
        const signedOrder = await (rheaSigningReview.kind === 'evm-signature'
          ? rheaSwapClient.confirmEvmSignature(
              signingReview.quoteHandle,
              signingReview.payloadFingerprint
            )
          : rheaSigningReview.kind === 'solana-transaction'
            ? rheaSwapClient.confirmSolanaTransaction(
                signingReview.quoteHandle,
                signingReview.payloadFingerprint
              )
            : rheaSwapClient.confirmNearTransactionBatch(
                signingReview.quoteHandle,
                signingReview.payloadFingerprint
              ))
        pendingRheaSigningQuote.current = null
        setRheaSigningReview(null)
        navigateToSwapResult(
          undefined,
          undefined,
          signedOrder.graph.root.id,
          rheaSigningReview.kind === 'evm-signature'
        )
      } catch (error) {
        if (isPrivateFunding) {
          setIsPrivateFundingSubmitting(false)
        }
        console.error(error)
        setTransferPreparationError(getSwapSubmissionErrorMessage(error))
      } finally {
        setSendPhase('idle')
      }
      return
    }
    if (!quoteResult || !isRheaSwapQuoteFresh(quoteResult)) {
      await refreshExpiredReview()
      return
    }
    if (reviewAction === 'zcash-transfer') {
      if (!swapFundingSource || !zcashSourceAddress) return
      if (
        rheaReview?.execution.kind !== 'zcash-transfer' ||
        rheaReview.execution.target !== swap.depositAddress ||
        rheaReview.quoteHandle !== quoteResult.quoteHandle ||
        !reviewedZcashDepositAmount
      ) {
        await refreshExpiredReview()
        return
      }
      if (!selectedFee.ready) {
        feeEstimate.retry()
        return
      }
      if (feeConfirmationInFlight.current) return
      feeConfirmationInFlight.current = true
      setSendPhase('checking-fee')
      try {
        let payment
        const reviewedKey = feeSelectionKey
        const reviewSequence = quoteRequestSequence.current
        try {
          const updatedEstimate = await estimateDeposit(feeTier)
          payment = resolveReviewedPayment(selectedFee, latestFee.current, updatedEstimate)
          if (
            reviewSequence !== quoteRequestSequence.current ||
            latestFee.current.feeSelectionKey !== reviewedKey ||
            !payment
          ) {
            feeEstimate.retry()
            return
          }
        } catch (error) {
          if (reviewSequence !== quoteRequestSequence.current) return
          if (error instanceof ZcashSyncRequiredError) zcashWalletRuntimeClient.requestSync()
          else console.error(error)
          feeEstimate.retry()
          return
        }
        const quoteBinding =
          quoteResult && rheaReview
            ? {
                provider: 'rhea-cross-chain-dex' as const,
                ...(ordinarySwapRequested ? {} : { userAction: 'transfer' as const }),
                quoteHandle: quoteResult.quoteHandle,
                executionId: rheaReview.executionId,
                router: rheaReview.router,
                isCrossChain: rheaReview.isCrossChain,
                destinationChain: swap.tokenOut?.blockchain,
                depositAddress: swap.depositAddress,
                originAsset: swap.tokenIn?.assetId,
                destinationAsset: swap.tokenOut?.assetId,
                expectedAmountOut: rheaReview.estimatedOut,
                minAmountOut: rheaReview.minAmountOut,
                recipient: quoteResult.recipient,
                deadline: getRheaSwapQuoteDeadline(quoteResult)
              }
            : undefined

        if (!isRheaSwapQuoteFresh(quoteResult)) {
          await refreshExpiredReview()
          return
        }

        setSendPhase('submitting')
        // Hardware wallets sign the deposit transfer via QR in a dedicated tab
        if (isHardwareWallet) {
          const { feeQuoteId, marginalFeeZats } = payment
          if (!feeQuoteId || !marginalFeeZats) return
          const { currentWalletId } = useWalletStore.getState()
          if (!currentWalletId || !currentAccount) return
          const request = {
            kind: 'swap' as const,
            walletId: currentWalletId,
            accountId: currentAccount.id,
            to: swap.depositAddress,
            amount: reviewedZcashDepositAmount,
            displayTo: quoteResult.recipient,
            quoteBinding,
            fundingSource: swapFundingSource,
            marginalFeeZats,
            feeQuoteId,
            feeTier
          }
          if (!isSidePanelSurface(window.location.search)) {
            await openHardwareSignTab(request)
            window.close()
            return
          }

          try {
            const result = await openHardwareSignAndWait(request)
            if (result.status === 'success') {
              navigateToSwapResult(result.txHash, 'zcash', result.transactionId, false, {
                accountKey: result.accountKey,
                transactionId: result.transactionId
              })
            } else if (result.status === 'timeout') {
              setTransferPreparationError(t('send.hardwareTimeout'))
            }
          } catch (error) {
            console.error(error)
            setTransferPreparationError(getSwapSubmissionErrorMessage(error))
          }
          return
        }

        let result: Awaited<ReturnType<typeof sendTransaction>>
        try {
          result = await sendTransaction({
            to: swap.depositAddress,
            amount: reviewedZcashDepositAmount,
            from: zcashSourceAddress,
            fromType: swapFundingSource,
            txType: 'swap',
            displayTo: quoteResult.recipient,
            quoteBinding,
            ...payment,
            fee: networkFee
          })
        } catch (cause) {
          console.error(cause)
          result = { step: 'failed', error: getSwapSubmissionErrorMessage(cause) }
        }

        const currentReview = reviewSequence === quoteRequestSequence.current
        if (result.step === 'success') {
          if (currentReview) {
            navigateToSwapResult(
              result.txHash,
              'zcash',
              result.transactionId,
              false,
              result.accountKey
                ? { accountKey: result.accountKey, transactionId: result.transactionId }
                : undefined
            )
          }
          if (
            result.txHash &&
            result.transactionId &&
            result.accountKey &&
            quoteResult &&
            rheaReview &&
            effectiveWalletId &&
            effectiveAccountId
          ) {
            try {
              await rheaSwapClient.recordTransactionSubmission(
                quoteResult.quoteHandle,
                result.txHash
              )
              const outcomes = await Promise.allSettled([
                rheaSwapClient.startMonitoring({
                  quoteHandle: quoteResult.quoteHandle,
                  accountKey: result.accountKey,
                  walletId: effectiveWalletId,
                  accountId: effectiveAccountId,
                  transactionId: result.transactionId,
                  isCrossChain: rheaReview.isCrossChain,
                  destinationAsset: swap.tokenOut
                    ? resolveRheaSwapDestinationIdentity(swap.tokenOut, portfolio).assetId
                    : undefined,
                  destinationChain: swap.tokenOut?.blockchain
                }),
                rheaSwapClient.reportSubmission(quoteResult.quoteHandle)
              ])
              const errors = new Set(
                outcomes.flatMap(outcome => (outcome.status === 'rejected' ? [outcome.reason] : []))
              )
              for (const error of errors) console.error(error)
            } catch (error) {
              console.error(error)
            }
          }
        } else if (currentReview) {
          if (result.step === 'sync-required' || result.failureCode === ZCASH_FEE_QUOTE_EXPIRED) {
            await reviewLiveQuote(undefined, true)
            return
          }
          setResult(
            {
              type: 'zcash',
              step: result.step,
              amount: swap.amountIn,
              ...(result.step === 'pending'
                ? {
                    accountKey: result.accountKey,
                    transactionId: result.transactionId,
                    timestamp: result.timestamp
                  }
                : { customTitle: 'Swap not completed' }),
              error: result.error
            },
            resultReturnPath
          )
          navigate('/transaction-result', { replace: replaceSwapRoute })
        }
      } finally {
        setSendPhase('idle')
        feeConfirmationInFlight.current = false
      }
    } else if (
      reviewAction === 'wallet-transfer' &&
      (preparedQuoteTransfer || stationEstimateReady)
    ) {
      if (feeConfirmationInFlight.current) return
      feeConfirmationInFlight.current = true
      let preparedTransfer = preparedQuoteTransfer
      let pendingApproval = pendingRheaEvmAfterApproval
      if (!preparedTransfer && stationEstimateReady && stationEvmEstimate && walletOwnedSource) {
        const feeKey = `${quoteResult.quoteHandle}:${JSON.stringify(stationEvmEstimate.feeSelection)}:${stationEvmEstimate.maximumNetworkFee}`
        setSendPhase(
          (lockedWithdrawGasPayer ?? gas.payer) === 'station' ? 'funding' : 'checking-fee'
        )
        setTransferPreparationError(null)
        const funded = await gas.confirm({
          feeKey,
          draft: {
            intentKey: quoteResult.quoteHandle,
            sourceAddress: gasStationSourceAddress,
            nativeBalance: walletOwnedSource.networkFeeAsset.balance.availableRaw,
            nativePrincipal:
              walletOwnedSource.asset.asset.kind === 'native' ? (rheaReview?.amountIn ?? '0') : '0',
            maximumNetworkFee: stationEvmEstimate.maximumNetworkFee,
            l1FeeWei: stationEvmEstimate.feeEstimate.l1FeeWei,
            scope: JSON.stringify([
              currentNetwork,
              effectiveWalletId,
              effectiveAccountId,
              walletOwnedSource.chain.chain.id,
              gasStationSourceAddress
            ]),
            chainId: walletOwnedSource.chain.chain.id,
            feeKey
          },
          describeError: cause => getSwapSubmissionErrorMessage(cause),
          expiresAt: getRheaSwapQuoteDeadline(quoteResult),
          continuation: (() => {
            const tokenIn = swap.tokenIn
            const tokenOut = swap.tokenOut
            if (!tokenIn || !tokenOut || !rheaReview) {
              throw new Error('Swap review does not match the requested transfer.')
            }
            const binding = createRheaSwapBinding({
              source: walletOwnedSource,
              portfolio,
              purpose: quotePurpose,
              tokenIn,
              tokenOut,
              quote: quoteResult,
              review: rheaReview,
              confidentiality: liveQuoteRequest?.request.confidentiality
            })
            return {
              kind: 'swap' as const,
              quoteHandle: quoteResult.quoteHandle,
              binding,
              executionMode: executionSourceMode,
              feeSelection: stationEvmEstimate.feeSelection,
              allowCombinedApproval: ordinarySwapRequested || crossChainSendRequested,
              isHardwareWallet,
              isLedgerWallet,
              sourceChainId: walletOwnedSource.chain.chain.id,
              sourceAssetId: walletOwnedSource.asset.asset.id,
              sourceAddress: walletOwnedSource.refundAddress,
              sourceAssetKind: walletOwnedSource.asset.asset.kind === 'native' ? 'native' : 'token',
              nativeBalanceRaw: walletOwnedSource.networkFeeAsset.balance.availableRaw,
              amountIn: swap.amountIn,
              destinationAssetId: binding.destination.assetId,
              recipientAddress: resolvedRecipientAddress ?? quoteResult.recipient,
              destinationMode,
              customRecipient: requiresRecipientAddress,
              ...(liveQuoteRequest?.key ? { quoteRequestKey: liveQuoteRequest.key } : {}),
              ...(publicPrivacySendRequested ? { purpose: 'public-private-send' as const } : {})
            }
          })(),
          activity: {
            kind: 'swap',
            senderAddress: walletOwnedSource.refundAddress,
            recipientAddress: resolvedRecipientAddress ?? quoteResult.recipient,
            recipientChainId: swap.tokenOut
              ? resolveRheaSwapDestinationIdentity(swap.tokenOut, portfolio).chainId
              : walletOwnedSource.chain.chain.id,
            assetId: walletOwnedSource.asset.asset.id,
            amountRaw: rheaReview?.amountIn ?? '0',
            feeAssetId: walletOwnedSource.networkFeeAsset.asset.id,
            feeLimitRaw: stationEvmEstimate.maximumNetworkFee
          },
          continue: async task => {
            setStationEvmEstimate(null)
            if (task?.result?.kind === 'awaiting-signature') {
              window.close()
              return
            }
            if (task?.result?.kind !== 'swap') return
            if (task.result.combined) {
              const progress = (await swapApprovalContinuationClient
                .getCombined(task.result.transactionId)
                .catch(() => null)) ?? {
                status: 'approving' as const,
                approvalId: task.result.transactionId
              }
              setPendingRheaEvmAfterApproval(null)
              setBackgroundCombinedProgress(progress)
              setCombinedApprovalContext({
                network: {
                  chainId: walletOwnedSource.chain.chain.id,
                  networkName: walletOwnedSource.chain.chain.displayName
                },
                quoteHandle: quoteResult.quoteHandle
              })
              setViewStep('approval-pending')
              return
            }
            if (task.result.approvalPending) {
              if (!pendingApproval || !effectiveWalletId || !effectiveAccountId) {
                throw new Error('Swap approval context changed. Review the Swap again.')
              }
              const graph = await new IndexedDbTransactionRepository().get(
                {
                  keyDomainId: parseKeyDomainId(effectiveWalletId),
                  accountId: parseAccountId(effectiveAccountId)
                },
                parseTransactionId(task.result.transactionId)
              )
              if (!graph) throw new Error('Swap approval is unavailable. Review the Swap again.')
              setSubmittedApproval({
                graph,
                owner: walletOwnedSource.refundAddress,
                executionMode: executionSourceMode,
                ...pendingApproval.approval
              })
              setApprovalError(null)
              setPendingRheaEvmAfterApproval(null)
              setViewStep('approval-pending')
              return
            }
            navigateToSwapResult(task.result.transactionHash, undefined, task.result.transactionId)
          }
        })
        if (funded.error) {
          setTransferPreparationError(funded.error)
          feeConfirmationInFlight.current = false
          setSendPhase('idle')
          return
        }
        feeConfirmationInFlight.current = false
        setSendPhase('idle')
        return
      }
      if (!preparedTransfer) {
        feeConfirmationInFlight.current = false
        setSendPhase('idle')
        return
      }
      setSendPhase('submitting')
      try {
        const reviewedCombined = pendingApproval?.combined
        if (
          (ordinarySwapRequested || crossChainSendRequested) &&
          reviewedCombined &&
          preparedTransfer.family === 'evm'
        ) {
          const { graph, review } = preparedTransfer.review
          const input = {
            approvalId: graph.root.id,
            approvalFingerprint: review.payloadFingerprint.digestHex,
            binding: reviewedCombined.binding,
            executionMode: executionSourceMode,
            feeBudgetWei: (
              reviewedCombined.limit.approvalFeeWei + reviewedCombined.limit.swapFeeWei
            ).toString(),
            feeSelection: reviewedCombined.feeSelection
          }
          const progress = await swapApprovalContinuationClient
            .startCombined(input)
            .catch(async error => {
              const existing = await swapApprovalContinuationClient
                .getCombined(input.approvalId)
                .catch(() => null)
              if (!existing) throw error
              return existing
            })
          pendingQuoteTransfer.current = null
          setPreparedQuoteTransfer(null)
          setPendingRheaEvmAfterApproval(null)
          setBackgroundCombinedProgress(progress)
          setCombinedApprovalContext({
            network: {
              chainId: preparedTransfer.source.chain.chain.id,
              networkName: preparedTransfer.source.chain.chain.displayName
            },
            quoteHandle: reviewedCombined.binding.quoteHandle
          })
          setViewStep('approval-pending')
          return
        }
        const submission = await quoteDepositTransferClient.approve(preparedTransfer)
        pendingQuoteTransfer.current = null
        setPreparedQuoteTransfer(null)
        if (submission.value.status === 'external-signature-required') {
          const approvalTransactionId = submission.value.transactionId
          try {
            if (pendingApproval) {
              if (
                submission.family !== 'evm' ||
                !effectiveWalletId ||
                !effectiveAccountId ||
                !swap.tokenIn ||
                !swap.tokenOut ||
                !resolvedRecipientAddress ||
                !quoteResult ||
                !liveQuoteRequest
              )
                throw new Error('Swap approval context changed. Review the Swap again.')
              await swapApprovalContinuationClient.save({
                transactionId: approvalTransactionId,
                network: currentNetwork,
                walletId: effectiveWalletId,
                accountId: effectiveAccountId,
                chainId: preparedTransfer.source.chain.chain.id,
                token: pendingApproval.approval.token,
                spender: pendingApproval.approval.spender,
                owner: preparedTransfer.source.refundAddress,
                amountRaw: pendingApproval.approval.amountRaw,
                sourceAssetId: swap.tokenIn.assetId,
                destinationAssetId: swap.tokenOut.assetId,
                amountIn: swap.amountIn,
                recipientAddress: resolvedRecipientAddress,
                sourceMode: executionSourceMode,
                destinationMode,
                customRecipient: requiresRecipientAddress,
                quoteHandle: quoteResult.quoteHandle,
                quoteRequestKey: liveQuoteRequest.key,
                ...(publicPrivacySendRequested ? { purpose: 'public-private-send' as const } : {})
              })
            }
            await openMultichainHardwareSignTab(
              approvalTransactionId,
              submission.family === 'bitcoin' ? 'bitcoin' : 'evm'
            )
          } catch (handoffError) {
            if (pendingApproval) {
              await swapApprovalContinuationClient.clear(approvalTransactionId).catch(() => {})
            }
            await quoteDepositTransferClient.reject(preparedTransfer)
            throw handoffError
          }
          if (
            isLedgerWallet &&
            submission.family === 'evm' &&
            pendingApproval &&
            isSidePanelSurface(window.location.search)
          ) {
            setSubmittedApproval({
              graph: submission.value.graph,
              owner: preparedTransfer.source.refundAddress,
              executionMode: executionSourceMode,
              awaitingHardwareSignature: true,
              ...pendingApproval.approval
            })
            setApprovalError(null)
            setPendingRheaEvmAfterApproval(null)
            setViewStep('approval-pending')
          } else {
            window.close()
          }
          return
        }
        if (pendingApproval) {
          if (submission.value.status !== 'broadcast') {
            setIsPrivateFundingSubmitting(false)
            setPendingRheaEvmAfterApproval(null)
            setViewStep('input')
            setQuoteResult(null)
            setRheaReview(null)
            setLiveQuoteKey(null)
            swap.setQuoteError(t('swap.approvalUnsent'))
            return
          }
          setSubmittedApproval({
            graph: submission.value.graph,
            owner: preparedTransfer.source.refundAddress,
            executionMode: executionSourceMode,
            ...pendingApproval.approval
          })
          setApprovalError(null)
          setPendingRheaEvmAfterApproval(null)
          setViewStep('approval-pending')
          return
        }
        const origin = submission.value.graph.segments.find(segment => segment.role === 'origin')
        navigateToSwapResult(
          origin?.evidence?.transactionHash,
          undefined,
          submission.value.graph.root.id
        )
        return true
      } catch (error) {
        if (isPrivateFunding) {
          setIsPrivateFundingSubmitting(false)
        }
        if (
          preparedTransfer.family === 'evm' &&
          error instanceof EvmWalletClientError &&
          error.code === 'expired'
        ) {
          await refreshExpiredReview()
          return
        }
        console.error(error)
        setTransferPreparationError(getSwapSubmissionErrorMessage(error))
      } finally {
        feeConfirmationInFlight.current = false
        setSendPhase('idle')
      }
    }
  }, [
    shieldNativeZecSwap,
    nativeIntentsQuoteReady,
    nativeIntentsQuote,
    nativeIntentsRequestKey,
    selectedFee,
    estimateDeposit,
    feeEstimate.retry,
    feeSelectionKey,
    networkFee,
    swap.depositAddress,
    swap.isZecSource,
    swap.amountIn,
    swap.addressType,
    swap.tokenIn,
    swap.tokenOut,
    zcashSourceAddress,
    isHardwareWallet,
    isLedgerWallet,
    feeTier,
    swapFundingSource,
    navigateToSwapResult,
    setResult,
    sendTransaction,
    preparedQuoteTransfer,
    preparedFeeUnaffordable,
    hasInsufficientFunds,
    quoteResult,
    rheaReview,
    stationEvmEstimate,
    walletOwnedSource,
    gas,
    scopedCustomFee,
    networkFeeTier,
    executionSourceMode,
    portfolio,
    liveQuoteRequest,
    rheaReviewMatchesRequest,
    rheaReviewScope,
    rheaReviewId,
    nativeReviewScope,
    handleNativeIntentsQuoteExpiry,
    isQuoteReviewAccepted,
    isPreparingReview,
    isSending,
    liveQuoteKey,
    liveQuoteRequest,
    quotePurpose,
    ordinarySwapRequested,
    crossChainSendRequested,
    publicPrivacySendRequested,
    transferPreparationError,
    viewStep,
    privateBalanceTransferRequested,
    privateBalanceTransferReview,
    effectiveWalletId,
    effectiveAccountId,
    replaceSwapRoute,
    reviewLiveQuote,
    resolvedRecipientAddress,
    discardPreparedQuoteTransfer,
    refreshExpiredReview,
    pendingRheaEvmAfterApproval,
    networkFeeTier,
    rheaSigningReview,
    executionSourceMode,
    destinationMode,
    requiresRecipientAddress,
    currentNetwork,
    isPrivateFunding,
    privateFundingRequestId,
    resultReturnPath,
    lockedAssetFlowRequested,
    navigate
  ])

  const backgroundApprovalId = backgroundCombinedProgress?.approvalId
  const backgroundApprovalPending =
    backgroundCombinedProgress?.status === 'approving' ||
    backgroundCombinedProgress?.status === 'submitting'
  useEffect(() => {
    if (!backgroundApprovalId || !backgroundApprovalPending) return
    let active = true
    let timer: number | undefined
    const read = async () => {
      const progress = await swapApprovalContinuationClient
        .getCombined(backgroundApprovalId)
        .catch(error => {
          if (active) console.error(error)
          return null
        })
      if (!active) return
      if (progress) setBackgroundCombinedProgress(progress)
      if (!progress || progress.status === 'approving' || progress.status === 'submitting') {
        timer = window.setTimeout(read, 1_000)
      }
    }
    void read()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [backgroundApprovalId, backgroundApprovalPending])

  useEffect(() => {
    if (backgroundCombinedProgress?.status !== 'approval-failed') return
    const { approvalId, message } = backgroundCombinedProgress
    if (!message || loggedApprovalFailures.current.has(approvalId)) return
    loggedApprovalFailures.current.add(approvalId)
    console.error(message)
  }, [backgroundCombinedProgress])

  const combinedReviewReason =
    backgroundCombinedProgress?.status === 'review-required'
      ? backgroundCombinedProgress.reason
      : undefined
  const resumeCombinedReview =
    viewStep === 'approval-pending' &&
    combinedReviewReason !== undefined &&
    !!liveQuoteRequest &&
    !!walletSourcesScope &&
    !walletSourcesLoading &&
    !isPreparingReview &&
    !isSending
  const resumeApprovalReview = useCallback(
    (reuseQuote: boolean, approval?: SwapApprovalProgress) => {
      if (!walletSourcesScope || !liveQuoteRequest) return
      setApprovalRecovery({
        scope: walletSourcesScope,
        requestKey: liveQuoteRequest.key,
        amountOut: swap.amountOut,
        router: swapResultRouter,
        reuseQuote,
        error: null,
        approval
      })
      setSubmittedApproval(null)
      setBackgroundCombinedProgress(null)
      setCombinedApprovalContext(null)
      setTransferPreparationError(null)
      swap.setQuoteError(null)
      reviewAfterQuoteRefresh.current = null
      setViewStep('input')
    },
    [walletSourcesScope, liveQuoteRequest, swap.amountOut, swap.setQuoteError, swapResultRouter]
  )

  useEffect(() => {
    if (
      !recoveringApproval ||
      approvalRecovery.error ||
      startedRecovery.current === approvalRecovery ||
      walletSourcesLoading ||
      preparingReview.current
    )
      return
    if (liveQuoteRequest?.key !== approvalRecovery.requestKey || hasInsufficientFunds) {
      const message =
        hasInsufficientFunds && swap.tokenIn
          ? insufficientBalanceLabel(t, swap.tokenIn.symbol)
          : t('swap.inputsChanged')
      setApprovalRecovery({ ...approvalRecovery, error: message })
      return
    }
    startedRecovery.current = approvalRecovery
    const reuse =
      approvalRecovery.reuseQuote &&
      liveQuoteKey === liveQuoteRequest.key &&
      quoteResult &&
      isRheaSwapQuoteFresh(quoteResult)
    void reviewLiveQuote(undefined, !reuse)
  }, [
    recoveringApproval,
    approvalRecovery,
    liveQuoteRequest,
    hasInsufficientFunds,
    walletSourcesLoading,
    swap.tokenIn,
    isPreparingReview,
    liveQuoteKey,
    quoteResult,
    reviewLiveQuote
  ])

  const resumeCombinedApproval = useCallback(() => {
    if (!combinedApprovalNetwork || backgroundCombinedProgress?.status !== 'review-required') return
    resumeApprovalReview(
      Boolean(
        combinedReviewReason === 'fee-cap-exceeded' &&
        quoteResult &&
        liveQuoteKey === liveQuoteRequest?.key &&
        isRheaSwapQuoteFresh(quoteResult)
      ),
      {
        ...combinedApprovalNetwork,
        transactionHash: backgroundCombinedProgress.approvalHash,
        status: backgroundCombinedProgress.approvalHash ? 'confirmed' : 'confirming'
      }
    )
  }, [
    combinedApprovalNetwork,
    backgroundCombinedProgress,
    combinedReviewReason,
    quoteResult,
    liveQuoteKey,
    liveQuoteRequest,
    resumeApprovalReview
  ])

  useEffect(() => {
    if (resumeCombinedReview) resumeCombinedApproval()
  }, [resumeCombinedReview, resumeCombinedApproval])

  useEffect(() => {
    if (backgroundCombinedProgress?.status !== 'broadcast' || !combinedApprovalNetwork) return
    navigateToSwapResult(
      backgroundCombinedProgress.swapHash,
      undefined,
      backgroundCombinedProgress.swapId,
      false,
      undefined,
      {
        ...combinedApprovalNetwork,
        status: 'confirmed',
        transactionHash: backgroundCombinedProgress.approvalHash
      }
    )
    setBackgroundCombinedProgress(null)
    setCombinedApprovalContext(null)
  }, [backgroundCombinedProgress, combinedApprovalNetwork, navigateToSwapResult])

  const handleContinueAfterApproval = useSwapApprovalContinuation({
    phase: viewStep,
    approval: submittedApproval,
    continuation: approvalToRestore?.record,
    walletId: effectiveWalletId,
    accountId: effectiveAccountId,
    intent: {
      sourceAssetId: swap.tokenIn?.assetId,
      destinationAssetId: swap.tokenOut?.assetId,
      amountIn: swap.amountIn,
      recipientAddress: resolvedRecipientAddress,
      sourceMode: executionSourceMode,
      destinationMode
    },
    requestKey: liveQuoteRequest?.key,
    quote: quoteResult,
    quoteKey: liveQuoteKey,
    preparing: preparingReview,
    sequence: quoteRequestSequence,
    onPreparing: setIsPreparingReview,
    onError: setApprovalError,
    onReady: ({ restoredQuote, reuseApprovedQuote }) => {
      if (!liveQuoteRequest) return
      if (restoredQuote && swap.tokenOut) {
        setQuoteResult(restoredQuote)
        setLiveQuoteKey(liveQuoteRequest.key)
        swap.setAmountOut(
          formatBaseUnitDecimalAmount(restoredQuote.estimatedOut, swap.tokenOut.decimals)
        )
      }
      const origin = submittedApproval?.graph.segments.find(segment => segment.role === 'origin')
      resumeApprovalReview(
        reuseApprovedQuote,
        origin?.target.kind === 'onchain'
          ? {
              chainId: origin.target.chainId,
              networkName: walletOwnedSource?.chain.chain.displayName ?? origin.target.chainId,
              transactionHash: origin.evidence?.transactionHash,
              status: 'confirmed'
            }
          : undefined
      )
    }
  })

  useEffect(() => {
    if (viewStep === 'review') setApprovalRecovery(null)
  }, [viewStep])

  const invalidateDraft = useCallback(() => {
    quoteRequestSequence.current += 1
    reviewAfterQuoteRefresh.current = null
    void discardPreparedQuoteTransfer()
    setQuoteResult(null)
    setRheaReview(null)
    setLiveQuoteKey(null)
    lastRequestedQuoteKey.current = null
    swap.resetSwap()
    swap.setIsQuoting(false)
    clearMaximum()
  }, [discardPreparedQuoteTransfer, swap.resetSwap, swap.setIsQuoting, clearMaximum])

  const handleSwitchTokens = useCallback(() => {
    if (!canSwitchTokens) return
    const context = reverseContext
    setReverseFailure(null)
    const reverseSelection = () => {
      invalidateDraft()
      if (isZecDestination)
        dispatch({
          type: 'funding',
          selection: { kind: 'wallet', fundingSource: zecDestinationType }
        })
      if (swap.isZecSource && ordinarySwapRequested) swap.setAddressType(fundingSource)
    }
    if (reverseSavedPublicPair && swapAccountScope && displayedSourceId && displayedDestinationId) {
      reverseSelection()
      if (displayedSourceToken && displayedDestinationToken) {
        swap.selectTokenPair(displayedDestinationToken, displayedSourceToken)
      }
      dispatch({
        type: 'pair',
        from: {
          assetId: displayedDestinationId,
          symbol: displayedDestinationToken?.symbol ?? displaySharedPair?.tokenOutSymbol ?? ''
        },
        to: {
          assetId: displayedSourceId,
          symbol: displayedSourceToken?.symbol ?? displaySharedPair?.tokenInSymbol ?? ''
        }
      })
      if (
        getSwapCatalogChainForAsset(displayedSourceId)?.apiChainId !==
        getSwapCatalogChainForAsset(displayedDestinationId)?.apiChainId
      ) {
        swap.retryTokenCatalog()
      }
      return
    }
    if (shieldNativeZecSwap && swap.tokenIn && swap.tokenOut) {
      invalidateDraft()
      dispatch({
        type: 'reverse',
        from: swap.tokenIn,
        to: swap.tokenOut,
        selection: { kind: 'confidential', destination: fundingSource }
      })
      return
    }
    const reversedSourceMode = destinationMode
    const reversedDestinationMode = executionSourceMode
    void swap
      .switchTokens({
        isCancelled: () => activeReverseContext.current !== context,
        onReversed: () => {
          reverseSelection()
          if (!isZecDestination) setSourceMode(reversedSourceMode)
          if (!swap.isZecSource) destinationWalletActionMode.setMode(reversedDestinationMode)
        }
      })
      .catch(error => {
        if (activeReverseContext.current === context) {
          setReverseFailure({ context, message: getRheaSwapErrorMessage(error) })
        }
      })
  }, [
    canSwitchTokens,
    invalidateDraft,
    dispatch,
    swap.tokenIn,
    shieldNativeZecSwap,
    swap.tokenOut,
    destinationMode,
    executionSourceMode,
    fundingSource,
    isZecDestination,
    ordinarySwapRequested,
    reverseContext,
    destinationWalletActionMode.setMode,
    setSourceMode,
    zecDestinationType,
    swap.isZecSource,
    swap.switchTokens,
    swap.setAddressType,
    reverseSavedPublicPair,
    swapAccountScope,
    displayedSourceId,
    displayedDestinationId,
    displayedSourceToken,
    displayedDestinationToken,
    displaySharedPair?.tokenInSymbol,
    displaySharedPair?.tokenOutSymbol,
    swap.selectTokenPair,
    swap.retryTokenCatalog
  ])

  const selectNativeZecSource = useCallback(
    (source: FundingSource, destination?: RheaSwapToken, address?: string) => {
      if (!shieldSwapSelected && sourceMode === 'private' && source !== 'shielded') return
      const zec = swap.getNativeZecSource()
      if (!zec) return
      const target =
        destination ??
        (!shieldSwapSelected && isZecToken(swap.tokenOut) ? swap.tokenIn : swap.tokenOut)
      invalidateDraft()
      swap.selectTokenPair(zec, target)
      dispatch({
        type: 'pair',
        from: zec,
        to: target,
        selection: {
          kind: shieldSwapSelected ? 'native-zec' : 'wallet',
          fundingSource: source,
          address
        }
      })
    },
    [
      shieldSwapSelected,
      sourceMode,
      swap.getNativeZecSource,
      swap.selectTokenPair,
      swap.tokenIn,
      swap.tokenOut,
      invalidateDraft,
      dispatch
    ]
  )

  const handleSelectToken = useCallback(
    async (type: 'in' | 'out') => {
      if (type === 'out' && shieldNativeZecSwap && swap.isZecSource) {
        setShieldDestinationPickerOpen(true)
        return
      }
      if (type === 'in' && shieldNativeZecSwap) {
        setShieldPickerNetwork(
          swap.isZecSource
            ? getZcashTokenPickerChain(currentNetwork).chainId
            : swap.tokenIn
              ? (resolveSwapRecipientChainId(swap.tokenIn, currentNetwork) ?? 'all')
              : 'all'
        )
        setShieldZecPickerOpen(true)
        return
      }
      if (crossChainSendRequested && type === 'in') return
      const selectorConfidentiality = privateDestinationSelectionRequested ? 'basic' : undefined
      const allowPairSwitch = !crossChainSendRequested && canSwitchTokens
      const selectorBalanceMode = resolveSwapSelectorBalanceMode({
        purpose: type,
        sourceMode: executionSourceMode,
        destinationMode: isPrivateFunding ? 'private' : destinationMode,
        isPrivateFunding,
        externalRecipient: requiresRecipientAddress
      })
      const selectorZcashFundingSource =
        type === 'in' ? fundingSource : privateSwapRequested ? 'shielded' : zecDestinationType
      const filterDestinations = (tokens: readonly RheaSwapToken[]) =>
        filterSelectableSwapDestinationTokens({
          tokens,
          confidentiality: selectorConfidentiality,
          crossChainSendRequested,
          sourceToken: swap.tokenIn,
          capabilities: CROSS_CHAIN_SEND_CAPABILITIES
        }).filter(
          token =>
            (!ordinarySwapRequested ||
              shieldNativeZecSwap ||
              storageV2Account?.networks.some(
                network => network.chain.id === resolveSwapRecipientChainId(token, currentNetwork)
              )) &&
            (!privateSwapRequested ||
              ((isZecToken(token) ? !swap.isZecSource : /^[1-9]\d*$/.test(token.rheaChainId)) &&
                supportsPrivateDestination(token, 'private')))
        )
      const filterSources = (tokens: readonly RheaSwapToken[]) =>
        tokens.filter(
          token =>
            (!ordinarySwapRequested ||
              !isZecToken(token) ||
              (zecSourceRows.length === 0 && hasManagedZcashDestination)) &&
            (!privateSwapRequested || isSelectablePrivateSource(token))
        )
      await openModal({
        position: crossChainSendRequested ? 'bottom' : 'fullscreen',
        showCloseButton: false,
        scroll: 'body',
        fixedHeight: crossChainSendRequested,
        className: 'gap-0 p-0',
        body: resolve => (
          <TokenSelectorContent
            title={crossChainSendRequested ? t('common.selectNetwork') : t('common.selectToken')}
            onBack={() => resolve(undefined)}
          >
            <SwapTokenSelector
              scopeNetwork={currentNetwork}
              spotPriceNetwork={ordinarySwapRequested ? currentNetwork : undefined}
              onScopeInvalidated={() => resolve(undefined)}
              openingWalletPointer={{ walletId: currentWalletId, accountId: currentAccountId }}
              filterLocalTokens={type === 'out' ? filterDestinations : filterSources}
              availableNetworks={getSwapDisplayChains(selectionSwapChains).map(chain => ({
                id: chain.blockchain,
                label: formatChainName(chain.blockchain),
                iconChain: chain.blockchain
              }))}
              zcashFundingSource={selectorZcashFundingSource}
              accountScope={effectiveAccount}
              extraItems={
                ordinarySwapRequested && type === 'in'
                  ? sortShieldSwapPickerRows(
                      zecSourceRows.filter(
                        row => !privateSwapRequested || row.zcashFundingSource === 'shielded'
                      )
                    ).map(
                      (row): TokenSelectorExtraItem => ({
                        ...shieldTokenSelectionItem(row, balancesHidden),
                        blockchain: 'zec',
                        searchTerms: row.searchTerms,
                        selected: swap.isZecSource && row === selectedSource,
                        onSelect: () => {
                          resolve(undefined)
                          selectNativeZecSource(
                            row.zcashFundingSource,
                            undefined,
                            row.option.address
                          )
                        }
                      })
                    )
                  : undefined
              }
              resolveItems={
                ordinarySwapRequested && type === 'out'
                  ? catalogTokens => {
                      const zec = catalogTokens.find(isZecToken)
                      if (!zec) return { tokens: catalogTokens, extraItems: [] }
                      const rows =
                        !swap.isZecSource && hasManagedZcashDestination
                          ? zecDestinationRows.filter(
                              row => !privateSwapRequested || row.zcashFundingSource === 'shielded'
                            )
                          : []
                      return {
                        tokens: rows.length
                          ? catalogTokens.filter(token => !isZecToken(token))
                          : catalogTokens,
                        extraItems: sortShieldSwapPickerRows(rows).map(
                          (row): TokenSelectorExtraItem => ({
                            ...shieldTokenSelectionItem(row, balancesHidden),
                            blockchain: 'zec',
                            searchTerms: row.searchTerms,
                            selected:
                              isZecDestination && zecDestinationType === row.zcashFundingSource,
                            onSelect: () => {
                              resolve(undefined)
                              swap.setAddressType(row.zcashFundingSource)
                              swap.selectTokenOut(zec)
                            }
                          })
                        )
                      }
                    }
                  : undefined
              }
              unavailableNetworks={
                shieldNativeZecSwap ? [] : getUnavailableSwapNetworks(enabledSwapChains)
              }
              initialTokens={
                type === 'in'
                  ? filterSources(swap.sourceTokens)
                  : filterDestinations(swap.destinationTokens)
              }
              catalogDirection={type === 'in' ? 'from' : 'cross-chain-to'}
              loadTokens={(filter, onTokens, isCancelled) =>
                swap.loadSelectorTokens(
                  type === 'in' ? 'from' : 'cross-chain-to',
                  tokens =>
                    onTokens(type === 'out' ? filterDestinations(tokens) : filterSources(tokens)),
                  isCancelled,
                  getSwapDisplayChains(selectionSwapChains)
                    .filter(
                      chain => filter.network === 'all' || chain.blockchain === filter.network
                    )
                    .map(chain => chain.tokenListChainId)
                )
              }
              balanceScope={
                walletSourcesScope &&
                effectiveWalletId &&
                effectiveAccountId &&
                selectorBalanceMode !== null
                  ? {
                      scopeKey: walletSourcesScope,
                      walletId: effectiveWalletId,
                      accountId: effectiveAccountId,
                      receiveTargets,
                      zcashAvailable:
                        type === 'in'
                          ? zcashAvailableBalance
                          : getFundingBalance(storeBalance, selectorZcashFundingSource).available,
                      evmExecutionMode: selectorBalanceMode
                    }
                  : undefined
              }
              excludeAssetId={
                allowPairSwitch
                  ? undefined
                  : type === 'in'
                    ? swap.tokenOut?.assetId
                    : swap.tokenIn?.assetId
              }
              emptyMessage={type === 'in' ? t('swap.noSource') : t('swap.noDestination')}
              selectedToken={(type === 'in' ? swap.tokenIn : swap.tokenOut) || undefined}
              onSelect={token => {
                if (
                  type === 'out' &&
                  privateDestinationSelectionRequested &&
                  !isConfidentialSwapDestinationSupported(token)
                )
                  return
                resolve(undefined)
                const oppositeToken = type === 'in' ? swap.tokenOut : swap.tokenIn
                if (
                  allowPairSwitch &&
                  oppositeToken &&
                  findSwapTokenInCatalog([oppositeToken], token)
                ) {
                  handleSwitchTokens()
                  return
                }
                reviewAfterQuoteRefresh.current = null
                clearMaximum()
                if (type === 'in') {
                  swap.selectTokenIn(token)
                } else if (
                  !crossChainSendRequested ||
                  isCrossChainSendDestination(swap.tokenIn, token, CROSS_CHAIN_SEND_CAPABILITIES)
                ) {
                  swap.selectTokenOut(token)
                }
              }}
            />
          </TokenSelectorContent>
        )
      })
    },
    [
      t,
      swap,
      canSwitchTokens,
      clearMaximum,
      handleSwitchTokens,
      effectiveWalletId,
      effectiveAccountId,
      currentWalletId,
      currentAccountId,
      currentNetwork,
      portfolio,
      receiveTargets,
      storeBalance,
      zcashAvailableBalance,
      isPrivateFunding,
      executionSourceMode,
      destinationMode,
      requiresRecipientAddress,
      crossChainSendRequested,
      privateDestinationSelectionRequested,
      privateSwapRequested,
      ordinarySwapRequested,
      hasManagedZcashDestination,
      supportsPrivateDestination,
      isSelectablePrivateSource,
      enabledSwapChains,
      selectionSwapChains,
      zecSourceRows,
      zecDestinationRows,
      selectedSource,
      isZecDestination,
      zecDestinationType,
      balancesHidden,
      shieldNativeZecSwap,
      shieldSwapSelected,
      fundingSource,
      selectNativeZecSource
    ]
  )

  const handleRecipientAddressChange = useCallback(
    (value: string) => {
      if (ordinarySwapRequested) return
      const address = value.trim()
      reviewAfterQuoteRefresh.current = null
      const managed = resolveManagedSwapRecipient({
        address,
        zcashAddresses:
          isZecDestination && hasManagedZcashDestination ? currentAccount?.addresses : undefined,
        walletAddress: !isZecDestination ? walletDestinationTarget?.address : undefined,
        privateAddress: !isZecDestination ? destinationPrivateExecutionAddress : undefined,
        isEvm: walletDestinationTarget?.kind === 'evm'
      })
      setUseCustomRecipient(crossChainSendRequested || privateTransferRequested || managed === null)
      if (isFundingSource(managed)) {
        swap.setAddressType(managed)
      } else if (managed === 'main' || managed === 'private') {
        setDestinationMode(managed)
      }
      if (isZecDestination) {
        setZecRecipientSelection({ scope: walletSourcesScope, address })
      } else {
        swap.setRecipientAddress(address)
      }
    },
    [
      currentAccount,
      crossChainSendRequested,
      destinationPrivateExecutionAddress,
      hasManagedZcashDestination,
      isZecDestination,
      ordinarySwapRequested,
      privateTransferRequested,
      setDestinationMode,
      swap,
      walletDestinationTarget,
      walletSourcesScope
    ]
  )

  const recipientChainId = resolveSwapRecipientChainId(swap.tokenOut, currentNetwork)
  const recipientNetworkSupported = Boolean(
    recipientChainId &&
    getInitialProductChainDefinitions(currentNetwork).some(chain => chain.id === recipientChainId)
  )
  const recipientContext = JSON.stringify([walletSourcesScope, swap.tokenOut?.assetId])
  const activeRecipientContext = useRef(recipientContext)
  activeRecipientContext.current = recipientContext
  const handleSelectRecipient = useCallback(async () => {
    if (!walletSourcesScope || !recipientChainId || ordinarySwapRequested || privateSwapRequested)
      return
    const context = recipientContext
    await openModal({
      title: t('send.selectRecipient'),
      showCloseButton: true,
      scroll: 'body',
      fixedHeight: true,
      body: (_resolve, close) => (
        <RecipientSelector
          chainId={recipientChainId}
          includeCurrentAccount
          includeUnavailableAccounts
          recipientExecutionMode={crossChainSendRequested ? executionSourceMode : undefined}
          onSelect={address => {
            if (
              activeRecipientContext.current !== context ||
              (isZecDestination && !isZcashPaymentAddress(address, currentNetwork))
            )
              return
            handleRecipientAddressChange(address)
            close()
          }}
        />
      )
    })
  }, [
    t,
    crossChainSendRequested,
    executionSourceMode,
    currentNetwork,
    handleRecipientAddressChange,
    isZecDestination,
    recipientChainId,
    ordinarySwapRequested,
    recipientContext,
    privateSwapRequested,
    walletSourcesScope
  ])

  const retryInputQuote = () => {
    reviewAfterQuoteRefresh.current =
      prepareRequoteKey.current === liveQuoteRequest?.key
        ? createSwapQuoteRefreshTarget(liveQuoteRequest)
        : null
    swap.setQuoteError(null)
    swap.setIsQuoting(true)
    setQuoteRefreshTick(current => current + 1)
  }

  const invalidateQuoteForSettings = () => {
    reviewAfterQuoteRefresh.current = null
    quoteRequestSequence.current += 1
    setQuoteResult(null)
    setRheaReview(null)
    setLiveQuoteKey(null)
    swap.setAmountOut('')
    swap.setDepositAddress('')
  }

  const handleSelectProviderRoute = async (routeIndex: number) => {
    if (
      !ordinarySwapRequested ||
      !quoteResult ||
      !swap.tokenOut ||
      !liveQuoteRequest ||
      liveQuoteKey !== liveQuoteRequest.key ||
      !isRheaSwapQuoteFresh(quoteResult)
    )
      return
    const tokenOut = swap.tokenOut
    const sequence = ++quoteRequestSequence.current
    swap.setIsQuoting(true)
    swap.setQuoteError(null)
    try {
      const selected = await rheaSwapClient.selectRoute(quoteResult.quoteHandle, routeIndex)
      if (sequence !== quoteRequestSequence.current) {
        void rheaSwapClient.discard(selected.quoteHandle).catch(() => {})
        return
      }
      setQuoteResult(selected)
      swap.setAmountOut(formatBaseUnitDecimalAmount(selected.estimatedOut, tokenOut.decimals))
    } catch (error) {
      if (sequence === quoteRequestSequence.current) {
        setQuoteResult(null)
        setLiveQuoteKey(null)
        swap.setAmountOut('')
        const quoteFailure = getRheaSwapQuoteFailure(error)
        setQuoteRetryable(quoteFailure.retryable)
        swap.setQuoteError(quoteFailure.message)
      }
    } finally {
      if (sequence === quoteRequestSequence.current) swap.setIsQuoting(false)
    }
  }

  const handleRefreshProviderRoutes = () => {
    quoteRequestSequence.current += 1
    reviewAfterQuoteRefresh.current = null
    lastRequestedQuoteKey.current = null
    setQuoteResult(null)
    setLiveQuoteKey(null)
    swap.setAmountOut('')
    swap.setDepositAddress('')
    setQuoteRefreshTick(current => current + 1)
  }

  const handleReturnToInput = useCallback(() => {
    if (feeConfirmationInFlight.current && gas.fundingPhase === null) return
    gas.dismiss()
    setRefreshedNativeFeeScope(null)
    setCombinedApprovalContext(null)
    setBackgroundCombinedProgress(null)
    setCustomReviewFee(null)
    quoteRequestSequence.current += 1
    resetQuoteReview()
    reviewAfterQuoteRefresh.current = null
    setApprovalRecovery(null)
    setIsPrivateFundingSubmitting(false)
    void discardPreparedQuoteTransfer()
    if (privateBalanceTransferRequested) {
      goBack()
      return
    }
    setViewStep('input')
  }, [discardPreparedQuoteTransfer, gas, goBack, privateBalanceTransferRequested, resetQuoteReview])

  const handleEditAfterApprovalFailure = () => {
    if (
      backgroundCombinedProgress?.status !== 'approval-failed' ||
      !combinedApprovalContext ||
      feeConfirmationInFlight.current
    )
      return
    void rheaSwapClient.discard(combinedApprovalContext.quoteHandle).catch(console.error)
    handleReturnToInput()
    setRheaReview(null)
    setTransferPreparationError(null)
    setSwapFeeError(null)
    prepareRequoteKey.current = null
    handleRefreshProviderRoutes()
  }

  const returnFromPublicPrivacySend = () => {
    quoteRequestSequence.current += 1
    reviewAfterQuoteRefresh.current = null
    void discardPreparedQuoteTransfer()
    if (!publicPrivacySendRoute || !requestedSourceAssetId) {
      navigate('/send', { replace: true })
      return
    }
    const query = new URLSearchParams({
      assetId: requestedSourceAssetId,
      sourceMode: 'main',
      recipient: publicPrivacySendRoute.recipient,
      amount: swap.amountIn || publicPrivacySendRoute.amount,
      sendPrivately: '1',
      sourceWalletId: effectiveWalletId ?? '',
      sourceAccountId: effectiveAccountId ?? '',
      sourceNetwork: currentNetwork
    })
    if (maxSelected) query.set('maximum', '1')
    if (publicPrivacySwapType) query.set('swapType', publicPrivacySwapType)
    if (swap.isZecSource) {
      query.set('provider', 'zcash-shield')
      query.set('from', fundingSource)
      query.set('fundingSource', fundingSource)
      if (publicPrivacySendRoute.sourceAddress)
        query.set('sourceAddress', publicPrivacySendRoute.sourceAddress)
    }
    navigate(`/send?${query.toString()}`, { replace: true })
  }

  const handleSourceModeChange = (mode: QuoteDepositExecutionMode) => {
    if (
      mode === sourceMode ||
      (mode === 'private' && !ordinarySwapRequested && !privateWalletOwnedSource)
    )
      return
    invalidateDraft()
    setSourceMode(mode)
  }

  const [balanceDomainPending, startBalanceDomainTransition] = useTransition()
  const lastRequestedBalanceDomain = useRef(committedBalanceDomain)
  useEffect(() => {
    if (!balanceDomainPending) lastRequestedBalanceDomain.current = committedBalanceDomain
  }, [balanceDomainPending, committedBalanceDomain])
  const applyBalanceDomainChange = (domain: BalanceDomain) => {
    setAmountFocusToken(value => value + 1)
    invalidateDraft()
    dispatch({ type: 'domain', domain })
  }
  const handleBalanceDomainChange = (domain: BalanceDomain) => {
    if (
      !ordinarySwapRequested ||
      viewStep !== 'input' ||
      !availableBalanceDomains.includes(domain) ||
      lastRequestedBalanceDomain.current === domain ||
      balanceDomainPending ||
      shieldBusy ||
      shieldReviewing ||
      isPreparingReview ||
      isSending ||
      recoveringApproval
    )
      return
    lastRequestedBalanceDomain.current = domain
    startBalanceDomainTransition(() => {
      applyBalanceDomainChange(domain)
    })
  }

  const sourceAccountAction =
    viewStep === 'input' && swap.isZecSource && !ordinarySwapRequested ? (
      <button
        type="button"
        aria-label={t('swap.selectFunding')}
        aria-haspopup="dialog"
        className="flex min-w-0 items-center gap-1.5 text-xs text-muted hover:text-foreground"
        onClick={() => {
          if (!currentAccount) return
          const scope = getActiveAccountScopeKey()
          void openModal<FundingSource>({
            title: t('swap.fundingSource'),
            className: fundingSourceSheetClassName,
            body: resolve => (
              <FundingSourceSelector
                options={zcashOptions}
                selectedType={fundingSource}
                onSelect={source => {
                  if (scope !== getActiveAccountScopeKey()) return
                  if (
                    getFundingSourceUnavailableReason(
                      useWalletStore.getState().getCurrentWallet()?.keySource,
                      source
                    )
                  )
                    return
                  if (source !== fundingSource) {
                    invalidateDraft()
                    dispatch({
                      type: 'funding',
                      selection: { kind: 'wallet', fundingSource: source }
                    })
                  }
                  resolve(source)
                }}
              />
            )
          })
        }}
      >
        <span className="truncate" title={zcashSourceAddress}>
          {formatSortAddress(zcashSourceAddress ?? '')}
        </span>
        <ZcashFundingBadge address={zcashSourceAddress} source={fundingSource} />
        <Icon icon="lucide:chevron-down" width={12} className="shrink-0" />
      </button>
    ) : viewStep === 'input' &&
      !isPrivateFunding &&
      !privateTransferRequested &&
      walletSourceQuoteTarget?.kind === 'evm' ? (
      <AccountAddressSelectorButton
        mode={sourceMode}
        showModeBadge
        className="text-xs text-muted"
        address={
          sourceMode === 'private' ? sourcePrivateExecutionAddress : walletSourceQuoteTarget.address
        }
        ariaLabel={t('swap.chooseSource', { mode: sourceMode })}
        disabled={walletActionMode.loading}
        onClick={() => setSourceSelectorOpen(true)}
      />
    ) : undefined

  const getHeaderProps = () => {
    switch (viewStep) {
      case 'review':
        return {
          showBack: true,
          onBack: publicPrivacySendRequested ? returnFromPublicPrivacySend : handleReturnToInput
        }
      default:
        return {
          showBack: true,
          ...(publicPrivacySendRequested
            ? { onBack: returnFromPublicPrivacySend }
            : crossChainSend
              ? { onBack: crossChainSend.onBack }
              : {})
        }
    }
  }

  const managedApproval = combinedApprovalNetwork && backgroundCombinedProgress
  const automaticApproval =
    ordinarySwapRequested &&
    viewStep === 'approval-pending' &&
    !submittedApproval?.awaitingHardwareSignature
      ? submittedApproval
      : null
  const showSwapSubmission =
    ordinarySwapRequested && viewStep === 'review' && sendPhase === 'submitting'
  const showSwapProgress = Boolean(
    (managedApproval || automaticApproval || showSwapSubmission || recoveringApproval) &&
    swap.tokenIn &&
    swap.tokenOut
  )

  // Render content based on view step
  const renderContent = () => {
    if (showSwapProgress && swap.tokenIn && swap.tokenOut) {
      const recoveryError = recoveringApproval && approvalRecovery.error
      const approvalOrigin = automaticApproval?.graph.segments.find(
        segment => segment.role === 'origin'
      )
      const reviewedApprovalChain =
        showSwapSubmission && pendingRheaEvmAfterApproval && preparedQuoteTransfer?.family === 'evm'
          ? preparedQuoteTransfer.source.chain.chain
          : null
      const approvalChain = automaticApproval
        ? walletOwnedSource?.chain.chain
        : reviewedApprovalChain
      const approvalNetwork =
        combinedApprovalNetwork ??
        (approvalChain && {
          chainId: approvalChain.id,
          networkName: approvalChain.displayName
        })
      const broadcast = managedApproval?.status === 'broadcast' ? managedApproval : null
      const automaticApprovalIssue = automaticApproval && approvalError
      const approvalFailed =
        automaticApprovalIssue?.approvalFailed || managedApproval?.status === 'approval-failed'
      const approvalConfirmed =
        automaticApprovalIssue || (managedApproval && managedApproval.status !== 'approving')
      let beforeSubmission: ComponentProps<typeof SwapStatusDisplay>['beforeSubmission'] = broadcast
        ? undefined
        : { kind: 'submitting' }
      if (automaticApprovalIssue) {
        const { message: error, approvalFailed } = automaticApprovalIssue
        beforeSubmission = approvalFailed
          ? { kind: 'approval-failed', error, onEdit: handleReturnToInput }
          : {
              kind: 'retry',
              error,
              onEdit: handleReturnToInput,
              disabled: isPreparingReview || !liveQuoteRequest || walletSourcesLoading,
              onRetry: () => void handleContinueAfterApproval()
            }
      } else if (recoveryError) {
        beforeSubmission = {
          kind: 'retry',
          error: recoveryError,
          onEdit: handleReturnToInput,
          disabled:
            !liveQuoteRequest ||
            liveQuoteRequest.key !== approvalRecovery?.requestKey ||
            hasInsufficientFunds ||
            isPreparingReview ||
            swap.isQuoting,
          onRetry: () => {
            setApprovalRecovery(
              current => current && { ...current, reuseQuote: false, error: null }
            )
          }
        }
      } else if (managedApproval?.status === 'approval-failed') {
        beforeSubmission = {
          kind: 'approval-failed',
          error: managedApproval.message,
          onEdit: handleEditAfterApprovalFailure
        }
      } else if (managedApproval?.status === 'review-required' && !combinedReviewReason) {
        beforeSubmission = {
          kind: 'review-required',
          error: managedApproval.message,
          continueDisabled: isPreparingReview || !liveQuoteRequest || walletSourcesLoading,
          onContinue: resumeCombinedApproval
        }
      }
      return (
        <SwapStatusDisplay
          network={currentNetwork}
          status={null}
          actionName={crossChainSendRequested ? 'Cross-chain Send' : 'Swap'}
          tokenInSymbol={swap.tokenIn.symbol}
          tokenOutSymbol={swap.tokenOut.symbol}
          amountIn={swap.amountIn}
          amountOut={recoveringApproval ? approvalRecovery.amountOut : swap.amountOut}
          originChain={swap.tokenIn.blockchain || getChainFromAssetId(swap.tokenIn.assetId)}
          destinationChain={swap.tokenOut.blockchain}
          originTxHash={broadcast?.swapHash}
          router={recoveringApproval ? approvalRecovery.router : swapResultRouter}
          internalDestination={internalDestination}
          reviewDetails={reviewDetails}
          signedOrder={rheaSigningReview?.kind === 'evm-signature'}
          approvalProgress={
            recoveringApproval
              ? approvalRecovery?.approval
              : approvalNetwork
                ? {
                    ...approvalNetwork,
                    transactionHash:
                      managedApproval?.approvalHash ?? approvalOrigin?.evidence?.transactionHash,
                    status: approvalFailed
                      ? 'failed'
                      : approvalConfirmed
                        ? 'confirmed'
                        : 'confirming'
                  }
                : undefined
          }
          beforeSubmission={beforeSubmission}
          onClose={backgroundApprovalPending ? goBack : handleReturnToInput}
          onViewActivity={() => navigate(homeActivityPath(activityDomain, broadcast?.swapId))}
        />
      )
    }
    if (viewStep === 'approval-pending' && submittedApproval && swap.tokenIn) {
      return (
        <SwapApprovalSubmittedView
          approval={submittedApproval}
          token={swap.tokenIn}
          networkName={walletOwnedSource?.chain.chain.displayName}
          network={currentNetwork}
          isSend={crossChainSendRequested}
          error={approvalError?.message ?? null}
          loading={isPreparingReview}
          disabled={isPreparingReview || !liveQuoteRequest || walletSourcesLoading}
          awaitingHardwareSignature={submittedApproval.awaitingHardwareSignature === true}
          onContinue={() => void handleContinueAfterApproval()}
          onOpenActivity={() =>
            navigate(homeActivityPath(activityDomain, submittedApproval.graph.root.id))
          }
        />
      )
    }
    if (viewStep === 'approval-pending' && swap.tokenIn && swap.tokenOut) {
      return (
        <SwapStatusDisplay
          network={currentNetwork}
          status={null}
          actionName={crossChainSendRequested ? 'Cross-chain Send' : 'Swap'}
          tokenInSymbol={swap.tokenIn.symbol}
          tokenOutSymbol={swap.tokenOut.symbol}
          amountIn={swap.amountIn}
          amountOut={swap.amountOut}
          originChain={swap.tokenIn.blockchain || getChainFromAssetId(swap.tokenIn.assetId)}
          destinationChain={swap.tokenOut.blockchain}
          router={swapResultRouter}
          internalDestination={internalDestination}
          reviewDetails={reviewDetails}
          signedOrder={rheaSigningReview?.kind === 'evm-signature'}
          approvalProgress={
            walletOwnedSource?.family === 'evm'
              ? {
                  chainId: walletOwnedSource.chain.chain.id,
                  networkName: walletOwnedSource.chain.chain.displayName,
                  status: 'confirming'
                }
              : undefined
          }
          beforeSubmission={{ kind: 'submitting' }}
          onClose={handleReturnToInput}
          onViewActivity={() => navigate(homeActivityPath(activityDomain))}
        />
      )
    }
    if (
      viewStep === 'review' &&
      shieldNativeZecSwap &&
      swap.isZecSource &&
      swap.tokenIn &&
      swap.tokenOut
    ) {
      const review = nativeReview
      return (
        <SwapReviewView
          tokenIn={swap.tokenIn}
          tokenOut={swap.tokenOut}
          amountIn={swap.amountIn}
          amountOut={
            review
              ? formatBaseUnitDecimalAmount(review.expectedOutputRaw, swap.tokenOut.decimals)
              : ''
          }
          minAmountOut={review?.minimumOutputRaw ?? ''}
          recipient=""
          recipientLabel={t('swap.domainAccount', { domain: 'NEAR Confidential' })}
          sourceAccount={{
            address: zcashSourceAddress,
            badge: swapFundingSource
          }}
          destinationAccount={{
            badge: 'Confidential'
          }}
          destinationDetails={{ network: 'NEAR Confidential', chainIcon: 'near' }}
          fromFiat={swap.fromFiat}
          toFiat={swap.toFiat}
          rate={swap.rate}
          priceImpact={calculateSwapPriceImpact({
            amountIn: swap.amountIn,
            amountOut: swap.amountOut,
            tokenInPrice: swap.tokenInPrice,
            tokenOutPrice: swap.tokenOutPrice
          })}
          slippage={swap.slippage}
          provider="near-confidential"
          appFee={
            review?.appFeeBps
              ? { sourceAmountRaw: review.amountZats, bps: review.appFeeBps }
              : undefined
          }
          preparationError={
            transferPreparationError ?? (!review && !swap.isQuoting ? swap.quoteError : null)
          }
          onRetryPreparation={handleNativeIntentsQuoteExpiry}
          actionStatus={
            refreshedNativeFeeScope &&
            refreshedNativeFeeScope === nativeReviewScope &&
            review &&
            selectedFee.ready &&
            !transferPreparationError && (
              <TransactionNotice message={t('swap.refreshedFee')} tone="muted" className="mb-2" />
            )
          }
          feeUnavailable={!selectedFee.ready}
          feeError={feeEstimate.error}
          onRetryFee={feeEstimate.retry}
          fundingSource={fundingSource}
          sourceNetworkFee={{ amount: networkFee, symbol: 'ZEC' }}
          insufficient={hasInsufficientFunds}
          onRefreshQuote={handleNativeIntentsQuoteExpiry}
          quoteExpired={!review && !swap.isQuoting}
          quoteRefreshing={swap.isQuoting}
          quoteAcceptanceLabel={quoteAcceptanceLabelFor(t, nativeReviewStatus)}
          quoteChanges={
            <QuoteReviewChanges changes={nativeReviewStatus.changes} output={swap.tokenOut} />
          }
          confirmDisabled={
            !review ||
            (!nativeReviewStatus.acceptLabel &&
              !isQuoteReviewAccepted(nativeReviewScope, review.quoteId))
          }
          onAcceptNewPrice={() => {
            if (review && !isSending && !swap.isQuoting)
              acceptQuoteReview(nativeReviewScope, review.quoteId)
          }}
          isLoading={isSending}
          submitting={sendPhase === 'submitting'}
          onCancel={handleReturnToInput}
          onConfirm={() => void handleConfirmSwap()}
        />
      )
    }
    const reviewedQuote = quoteResult
    if (viewStep === 'review' && reviewedQuote && rheaReview && swap.tokenIn && swap.tokenOut) {
      const reviewedAmountIn = formatBaseUnitDecimalAmount(
        rheaReview.amountIn,
        swap.tokenIn.decimals
      )
      const reviewedAmountOut = formatBaseUnitDecimalAmount(
        rheaReview.estimatedOut,
        swap.tokenOut.decimals
      )
      const fromFiat = formatSwapReviewFiat(reviewedAmountIn, swap.tokenInPrice)
      const toFiat = formatSwapReviewFiat(reviewedAmountOut, swap.tokenOutPrice)
      const combinedLimit = pendingRheaEvmAfterApproval?.combined?.limit
      const combinedFeeAsset =
        preparedQuoteTransfer?.family === 'evm'
          ? preparedQuoteTransfer.source.networkFeeAsset
          : walletOwnedSource?.family === 'evm'
            ? walletOwnedSource.networkFeeAsset
            : null
      const combinedNetworkFee =
        combinedLimit && combinedFeeAsset
          ? {
              amount: formatBaseUnitAmount(
                (combinedLimit.approvalFeeWei + combinedLimit.swapFeeWei).toString(),
                combinedFeeAsset.metadata.decimals
              ),
              symbol: combinedFeeAsset.metadata.symbol
            }
          : undefined
      const stationSubmission = gasStationSubmissionCopy(gas.fundingPhase, gas.fundingStatus)
      const reviewSubmitting = sendPhase === 'submitting' || sendPhase === 'funding'
      const refreshingMaximumReview = reviewAfterQuoteRefresh.current !== null
      const minAmountOut = rheaReview.minAmountOut
      const priceImpact = calculateSwapPriceImpact({
        amountIn: swap.amountIn,
        amountOut: swap.amountOut,
        tokenInPrice: swap.tokenInPrice,
        tokenOutPrice: swap.tokenOutPrice
      })
      const quoteChanges = (
        <QuoteReviewChanges
          changes={rheaReviewStatus.changes}
          output={swap.tokenOut}
          source={swap.tokenIn}
        />
      )
      const quoteAcceptanceLabel =
        rheaReviewMatchesRequest &&
        !reviewExpired &&
        !isPreparingReview &&
        !refreshingMaximumReview &&
        !transferPreparationError
          ? quoteAcceptanceLabelFor(t, rheaReviewStatus)
          : undefined
      const refreshReview = () => void reviewLiveQuote(undefined, true)
      const retryPreparation = () => void reviewLiveQuote(networkFeeTier).catch(() => {})
      const summary = preparedQuoteTransfer?.review.review.summary
      const evmFeeFields =
        summary?.schema === 'evm.transaction.v1'
          ? summary.fields
          : stationEvmEstimate
            ? {
                gasLimit: stationEvmEstimate.feeEstimate.gasLimit,
                maxFeePerGasWei: stationEvmEstimate.feeEstimate.maxFeePerGasWei,
                maxPriorityFeePerGasWei: stationEvmEstimate.feeEstimate.maxPriorityFeePerGasWei,
                gasPriceWei: stationEvmEstimate.feeEstimate.gasPriceWei ?? null,
                transactionType: stationEvmEstimate.feeEstimate.transactionType
              }
            : undefined
      const gasStationFee = gasStationSupported && walletOwnedSource?.family === 'evm'
      const swapFeeSelection = reviewedEvmFeeSelection ??
        stationEvmEstimate?.feeSelection ?? { kind: 'tier' as const, tier: networkFeeTier }
      const swapFeeDetails =
        stationEvmEstimate?.feeEstimate ??
        (evmFeeFields
          ? {
              gasLimit: evmFeeFields.gasLimit,
              maxFeePerGasWei: evmFeeFields.maxFeePerGasWei ?? null,
              maxPriorityFeePerGasWei: evmFeeFields.maxPriorityFeePerGasWei ?? null,
              gasPriceWei: evmFeeFields.gasPriceWei,
              transactionType: evmFeeFields.transactionType === 'legacy' ? 'legacy' : 'eip1559'
            }
          : null)
      const sourceFeePicker =
        sourceNetworkFee &&
        (preparedQuoteTransfer?.family === 'evm' ||
          preparedQuoteTransfer?.family === 'bitcoin' ||
          Boolean(stationEvmEstimate)) ? (
          gasStationFee ? (
            <GasStationFeeDisplay
              amount={sourceNetworkFee.amount}
              symbol={sourceNetworkFee.symbol}
              feeSelection={swapFeeSelection}
              details={swapFeeDetails}
              loading={isSending || isPreparingReview || refreshingMaximumReview}
              onTierChange={reviewLiveQuote}
              onSelectionChange={selection =>
                reviewLiveQuote(undefined, false, { approval: reviewingApproval, selection })
              }
              loadTierPreviews={
                preparedQuoteTransfer?.family === 'evm' ? loadSourceFeeTierPreviews : undefined
              }
            />
          ) : (
            <NetworkFeeTierPicker
              chainFamily={preparedQuoteTransfer?.family === 'bitcoin' ? 'bitcoin' : 'evm'}
              tier={networkFeeTier}
              selection={evmFeeFields ? reviewedEvmFeeSelection : undefined}
              feeModel={evmFeeFields?.transactionType === 'legacy' ? 'legacy' : 'eip1559'}
              amount={sourceNetworkFee.amount}
              symbol={sourceNetworkFee.symbol}
              onTierChange={reviewLiveQuote}
              loadTierPreviews={
                preparedQuoteTransfer?.family === 'evm' ? loadSourceFeeTierPreviews : undefined
              }
              onSelectionChange={
                evmFeeFields
                  ? selection =>
                      reviewLiveQuote(undefined, false, { approval: reviewingApproval, selection })
                  : undefined
              }
              customDefaults={
                evmFeeFields && {
                  gasLimit: evmFeeFields.gasLimit,
                  maxFeePerGasWei: evmFeeFields.maxFeePerGasWei ?? null,
                  maxPriorityFeePerGasWei: evmFeeFields.maxPriorityFeePerGasWei ?? null,
                  gasPriceWei: evmFeeFields.gasPriceWei
                }
              }
              disabled={isSending || isPreparingReview || refreshingMaximumReview}
            />
          )
        ) : undefined
      const sourceFeeControl =
        sourceFeePicker && gasStationFee && walletOwnedSource ? (
          <GasStationFeeControl
            preview={createGasStationPreview({
              walletId: effectiveWalletId,
              accountId: effectiveAccountId,
              networkMode: currentNetwork,
              chainId: walletOwnedSource.chain.chain.id,
              feeSelection: swapFeeSelection,
              feePreview: {
                amountRaw:
                  stationEvmEstimate?.maximumNetworkFee ??
                  (summary?.schema === 'evm.transaction.v1' ? summary.fields.maximumFeeWei : null),
                loading: isPreparingReview,
                details: swapFeeDetails
              },
              nativeDecimals: walletOwnedSource.networkFeeAsset.metadata.decimals,
              nativeSymbol: walletOwnedSource.networkFeeAsset.metadata.symbol,
              payer: gas.payer,
              onPayerChange: gas.setPayer,
              onSelectSpeed: tier => void reviewLiveQuote(tier),
              onFeeSelectionChange: selection =>
                reviewLiveQuote(undefined, false, { approval: reviewingApproval, selection })
            })}
          >
            {sourceFeePicker}
          </GasStationFeeControl>
        ) : (
          sourceFeePicker
        )

      if (privateBalanceTransferRequested && walletOwnedSource) {
        const sourceToken = swap.tokenIn
        const transferReview =
          privateBalanceTransferReview?.quoteHandle === rheaReview.quoteHandle &&
          privateBalanceTransferReview.executionId === rheaReview.executionId
            ? privateBalanceTransferReview
            : null
        const reviewRows = [
          {
            label: t('swap.from'),
            showDuringSubmission: true,
            content: (
              <TransactionReviewParty
                accountName={accountDisplayName}
                domain={isPrivateFunding ? 'public' : 'private'}
                address={walletOwnedSource.refundAddress}
                chain={walletOwnedSource.chain.chain}
              />
            )
          },
          {
            label: t('swap.to'),
            showDuringSubmission: true,
            content: (
              <TransactionReviewParty
                accountName={accountDisplayName}
                domain={isPrivateFunding ? 'private' : 'public'}
                address={transferReview?.recipient}
                chain={walletDestinationTarget?.chain ?? walletOwnedSource.chain.chain}
              />
            )
          },
          {
            label:
              publicPrivacySendRequested && publicPrivacySwapType === 'EXACT_OUTPUT'
                ? t('send.youPayAtMost')
                : t('send.youReceive'),
            content:
              publicPrivacySendRequested && publicPrivacySwapType === 'EXACT_OUTPUT' ? (
                <AmountDisplay
                  value={formatBaseUnitDecimalAmount(rheaReview.amountIn, sourceToken.decimals)}
                  symbol={formatSymbol(sourceToken.symbol)}
                />
              ) : (
                <AmountDisplay
                  value={transferReview?.amountOut}
                  symbol={formatSymbol(swap.tokenOut.symbol)}
                />
              )
          },
          ...(rheaReview.appFeeBps
            ? [
                {
                  label: t('send.fee'),
                  content: (
                    <QuoteFeeAmount
                      sourceAmountRaw={rheaReview.amountIn}
                      decimals={sourceToken.decimals}
                      symbol={sourceToken.symbol}
                      bps={rheaReview.appFeeBps}
                      fallbackAmount={getCrossChainSendRouteCost({
                        source: sourceToken,
                        destination: swap.tokenOut,
                        amountInRaw: rheaReview.amountIn,
                        estimatedOutRaw: rheaReview.estimatedOut
                      })}
                    />
                  )
                }
              ]
            : []),
          ...(sourceNetworkFee
            ? [
                {
                  label: t('send.networkFee'),
                  content: lockedIncognitoTransferConfirm ? (
                    <AmountDisplay
                      value={sourceNetworkFee.amount}
                      symbol={sourceNetworkFee.symbol}
                      profile="fee"
                    />
                  ) : (
                    (sourceFeeControl ?? (
                      <AmountDisplay
                        value={sourceNetworkFee.amount}
                        symbol={sourceNetworkFee.symbol}
                        profile="fee"
                      />
                    ))
                  )
                }
              ]
            : []),
          ...(pendingRheaEvmAfterApproval
            ? [
                {
                  label: t('swap.approval'),
                  content: (
                    <AmountDisplay
                      value={formatBaseUnitDecimalAmount(
                        pendingRheaEvmAfterApproval.approval.amountRaw,
                        swap.tokenIn.decimals
                      )}
                      symbol={formatSymbol(swap.tokenIn.symbol)}
                    />
                  )
                }
              ]
            : [])
        ]

        return (
          <TransactionReviewView
            title={t('swap.reviewAction', {
              action: publicPrivacySendRequested
                ? t('common.send')
                : balanceAction
                  ? balanceActionLabel
                  : t('activity.transfer')
            })}
            showTitle={false}
            variant="figma"
            asset={{
              assetId: swap.tokenIn.assetId,
              symbol: formatSymbol(swap.tokenIn.symbol),
              icon: swap.tokenIn.icon ?? swap.tokenIn.coingeckoIcon ?? undefined,
              blockchain: swap.tokenIn.blockchain,
              nativeChain:
                swap.tokenIn.contractAddress == null ? swap.tokenIn.blockchain : undefined
            }}
            amount={transferReview?.amountIn ?? '—'}
            amountPrefix={publicPrivacySendRequested ? '-' : ''}
            network={walletOwnedSource.chain.chain.displayName}
            rows={reviewRows}
            quoteChanges={quoteChanges}
            error={
              transferPreparationError ? (
                <TransactionNotice message={transferPreparationError} className="mt-3" />
              ) : reviewExpired && !isPreparingReview && !refreshingMaximumReview ? (
                <TransactionNotice message={t('swap.quoteExpired')} tone="muted" />
              ) : !transferReview && !isPreparingReview ? (
                <TransactionNotice
                  className="mt-3"
                  tone="warning"
                  message={t('swap.unavailableReview')}
                />
              ) : hasInsufficientFunds || preparedFeeUnaffordable ? (
                <TransactionNotice
                  className="mt-3"
                  tone="warning"
                  message={insufficientBalanceLabel(t, reviewBalanceSymbol)}
                />
              ) : undefined
            }
            {...localizedQuoteAction(t, {
              confirmLabel: balanceAction
                ? t('swap.confirmAction', { action: balanceActionLabel })
                : t('common.confirm'),
              onConfirm: handleConfirmSwap,
              confirmDisabled:
                !transferReview ||
                (!quoteAcceptanceLabel && !rheaQuoteAccepted) ||
                hasInsufficientFunds ||
                preparedFeeUnaffordable,
              refresh: transferPreparationError
                ? { onClick: retryPreparation, retry: true }
                : reviewExpired
                  ? { onClick: refreshReview }
                  : undefined,
              accept: quoteAcceptanceLabel
                ? { label: quoteAcceptanceLabel, onClick: acceptRheaQuote }
                : undefined
            })}
            confirming={isSending || isPreparingReview || refreshingMaximumReview}
            submitting={reviewSubmitting}
            submissionTitle={stationSubmission?.submissionTitle}
            submissionDescription={stationSubmission?.submissionDescription}
            cancelDisabled={false}
            onCancel={
              publicPrivacySendRequested ? returnFromPublicPrivacySend : handleReturnToInput
            }
          />
        )
      }

      if (crossChainSendRequested) {
        const reviewMatchesQuote = rheaReview.quoteHandle === reviewedQuote.quoteHandle
        const reviewedQuoteReady =
          reviewMatchesQuote &&
          rheaReviewMatchesRequest &&
          !isPreparingReview &&
          !refreshingMaximumReview &&
          !reviewExpired &&
          (rheaQuoteAccepted || Boolean(quoteAcceptanceLabel))
        const routeCost = reviewedQuoteReady
          ? getCrossChainSendRouteCost({
              source: swap.tokenIn,
              destination: swap.tokenOut,
              amountInRaw: rheaReview.amountIn,
              estimatedOutRaw: rheaReview.estimatedOut
            })
          : null
        const executionTarget = resolveSwapSourceExecutionTarget({
          review: rheaReview,
          prepared: preparedQuoteTransfer,
          tokenIn: swap.tokenIn,
          approvalPending: Boolean(pendingRheaEvmAfterApproval)
        })
        return (
          <CrossChainSendReviewView
            source={swap.tokenIn}
            destination={swap.tokenOut}
            sourceNetwork={walletOwnedSource?.chain.chain.displayName}
            sourceAddress={walletOwnedSource?.refundAddress}
            sourceAccountName={walletOwnedSource ? accountDisplayName : undefined}
            sourceDomain={
              walletOwnedSource
                ? executionSourceMode === 'private'
                  ? 'private'
                  : 'public'
                : undefined
            }
            review={rheaReview}
            routeCost={routeCost}
            sourceNetworkFee={sourceNetworkFee}
            combinedNetworkFee={combinedNetworkFee}
            sourceFeeControl={sourceFeeControl}
            executionTarget={executionTarget}
            approval={pendingRheaEvmAfterApproval?.approval}
            isPreparingReview={isPreparingReview || refreshingMaximumReview}
            isSending={isSending}
            submitting={reviewSubmitting}
            submissionTitle={stationSubmission?.submissionTitle}
            submissionDescription={stationSubmission?.submissionDescription}
            cancelDisabled={false}
            reviewedQuoteReady={reviewedQuoteReady}
            quoteExpired={reviewExpired}
            quoteAcceptanceLabel={quoteAcceptanceLabel}
            quoteChanges={quoteChanges}
            transferPreparationError={transferPreparationError}
            insufficientFunds={hasInsufficientFunds || preparedFeeUnaffordable}
            insufficientSymbol={reviewBalanceSymbol}
            onRefresh={refreshReview}
            onAccept={acceptRheaQuote}
            onRetryPreparation={retryPreparation}
            onCancel={handleReturnToInput}
            onConfirm={handleConfirmSwap}
          />
        )
      }

      return (
        <SwapReviewView
          sourceAccount={{
            name: accountDisplayName,
            address: sourceAddress,
            badge: swap.isZecSource
              ? fundingSource
              : executionSourceMode === 'private'
                ? 'Incognito'
                : 'Public'
          }}
          destinationAccount={{
            name: requiresRecipientAddress ? undefined : accountDisplayName,
            address: reviewedQuote.recipient,
            badge: requiresRecipientAddress
              ? isZecDestination && isZcashPaymentAddress(reviewedQuote.recipient, currentNetwork)
                ? detectAddressType(reviewedQuote.recipient)
                : undefined
              : isZecDestination
                ? zecDestinationType
                : destinationMode === 'private'
                  ? 'Incognito'
                  : 'Public'
          }}
          rate={swap.rate}
          provider={rheaReview.router}
          routerName={rheaReview.routerName}
          quoteRefreshing={isPreparingReview || refreshingMaximumReview}
          quoteAcceptanceLabel={quoteAcceptanceLabel}
          quoteChanges={quoteChanges}
          confirmDisabled={!quoteAcceptanceLabel && !rheaQuoteAccepted}
          onAcceptNewPrice={acceptRheaQuote}
          onRefreshQuote={refreshReview}
          quoteExpired={reviewExpired}
          sendMethod={publicPrivacySendRequested ? 'NEAR Confidential' : undefined}
          onCancel={publicPrivacySendRequested ? returnFromPublicPrivacySend : handleReturnToInput}
          destinationDetails={
            (crossChainSendRequested || privateTransferRequested) && swap.tokenOut
              ? {
                  network: formatChainName(swap.tokenOut.blockchain)
                }
              : undefined
          }
          recipient={reviewedQuote.recipient}
          tokenIn={swap.tokenIn}
          tokenOut={swap.tokenOut}
          amountIn={reviewedAmountIn}
          amountOut={reviewedAmountOut}
          appFee={
            rheaReview.appFeeBps
              ? { sourceAmountRaw: rheaReview.amountIn, bps: rheaReview.appFeeBps }
              : undefined
          }
          minAmountOut={minAmountOut}
          priceImpact={priceImpact}
          fromFiat={fromFiat}
          toFiat={toFiat}
          slippage={swap.slippage}
          onConfirm={handleConfirmSwap}
          isLoading={isSending || isPreparingReview || refreshingMaximumReview}
          submitting={reviewSubmitting}
          submissionTitle={stationSubmission?.submissionTitle}
          submissionDescription={stationSubmission?.submissionDescription}
          preparationError={transferPreparationError}
          onRetryPreparation={retryPreparation}
          confirmLabel={
            crossChainSendRequested
              ? t('send.confirmSend')
              : balanceAction
                ? t('swap.confirmAction', { action: balanceActionLabel })
                : isPrivateFunding || privateTransferRequested
                  ? t('common.confirm')
                  : undefined
          }
          feeUnavailable={swap.isZecSource && !selectedFee.ready}
          feeError={swap.isZecSource && feeEstimate.error}
          onRetryFee={() => {
            feeEstimate.retry()
          }}
          fundingSource={swap.isZecSource ? fundingSource : undefined}
          sourceNetworkFee={
            swap.isZecSource ? { amount: networkFee, symbol: 'ZEC' } : sourceNetworkFee
          }
          combinedNetworkFee={combinedNetworkFee}
          sourceFeeControl={
            ordinarySwapRequested && !publicPrivacySendRequested ? undefined : sourceFeeControl
          }
          sourceTransferDetails={
            walletOwnedSource
              ? {
                  network: walletOwnedSource.chain.chain.displayName,
                  chainIcon: resolveChainIconAlias(
                    walletOwnedSource.chain.chain.family,
                    walletOwnedSource.chain.chain.displayName,
                    walletOwnedSource.chain.chain.id
                  ),
                  sender: walletOwnedSource.refundAddress,
                  executionTarget: resolveSwapSourceExecutionTarget({
                    review: rheaReview,
                    prepared: preparedQuoteTransfer,
                    tokenIn: swap.tokenIn,
                    approvalPending: Boolean(pendingRheaEvmAfterApproval)
                  })
                }
              : undefined
          }
          approvalDetails={
            pendingRheaEvmAfterApproval
              ? {
                  spender: pendingRheaEvmAfterApproval.approval.spender,
                  amount: formatBaseUnitAmount(
                    pendingRheaEvmAfterApproval.approval.amountRaw,
                    swap.tokenIn.decimals
                  ),
                  symbol: swap.tokenIn.symbol
                }
              : undefined
          }
          hasSigningReview={Boolean(rheaSigningReview)}
          signingActionLabel={
            balanceAction
              ? t('swap.confirmAction', { action: balanceActionLabel })
              : crossChainSendRequested
                ? rheaSigningReview?.kind === 'solana-transaction' ||
                  rheaSigningReview?.kind === 'near-transaction-batch'
                  ? t('swap.signSubmitSend')
                  : t('swap.signSendOrder')
                : rheaSigningReview?.kind === 'solana-transaction' ||
                    rheaSigningReview?.kind === 'near-transaction-batch'
                  ? t('swap.signSubmit')
                  : t('swap.signOrder')
          }
          insufficient={hasInsufficientFunds || preparedFeeUnaffordable}
          insufficientSymbol={reviewBalanceSymbol}
          actionStatus={zcashSyncActionStatus}
        />
      )
    }

    const inputFormFee =
      (ordinarySwapRequested || crossChainSendRequested) && !confidentialShieldSwapActive
    const ordinaryFormFeePending =
      inputFormFee &&
      Boolean(quoteResult) &&
      (formNetworkFee.loading ||
        Boolean(formNetworkFee.error) ||
        (formNetworkFee.required && !formNetworkFee.ready) ||
        (swap.isZecSource && (!swap.depositAddress || !selectedFee.ready)))
    const canGetQuote = shieldNativeZecSwap
      ? nativeIntentsQuoteReady && !swap.isQuoting && selectedFee.ready
      : (swap.isZecSource || Boolean(walletOwnedSource)) &&
        !crossChainPrivateSourceUnavailable &&
        liveQuoteRequest !== null &&
        liveQuoteKey === liveQuoteRequest.key &&
        quoteResult !== null &&
        (!publicCrossChainCover || Boolean(quoteResult.amountIn)) &&
        !swap.isQuoting &&
        !ordinaryFormFeePending &&
        !swapGasBalanceNotice
    const currentSwapFeeError =
      swapFeeError && canGetQuote && swapFeeError.quoteHandle === quoteResult?.quoteHandle
        ? swapFeeError
        : null
    const canRetryWithLowFee = currentSwapFeeError !== null && networkFeeTier !== 'low'
    const inputQuoteError =
      quoteRetryable && !liveQuoteRequest && !nativeIntentsRequest ? null : swap.quoteError
    const quoteSelectionSettled =
      swap.selectionReady &&
      !swap.catalogError &&
      !swap.areTokensLoading &&
      !walletSourcesLoading &&
      !accountNetworksLoading &&
      !walletActionMode.loading &&
      !destinationWalletActionMode.loading &&
      (shieldNativeZecSwap
        ? nativeIntentsCatalogSettled && !awaitingNativeDestinationRestore
        : !swap.destinationTokensLoading)
    const missingQuoteRoute =
      ordinarySwapRequested &&
      quoteSelectionSettled &&
      !hasInsufficientFunds &&
      !hasInvalidWalletAmount &&
      safeBig(swap.amountIn).gt(0) &&
      Boolean(swap.tokenOut || activeSharedPair || requestedDestinationAssetId) &&
      !(shieldNativeZecSwap ? nativeIntentsRequest : liveQuoteRequest)
    const feeLoading =
      (swap.isZecSource &&
        !hasInsufficientFunds &&
        !swap.quoteError &&
        (shieldNativeZecSwap
          ? nativeIntentsQuoteReady
          : liveQuoteRequest !== null &&
            liveQuoteKey === liveQuoteRequest.key &&
            quoteResult !== null) &&
        Boolean(swap.depositAddress) &&
        displayedFeeLoading) ||
      (inputFormFee && formNetworkFee.loading)
    if (crossChainSendRequested) {
      const activeQuote =
        liveQuoteRequest?.key === liveQuoteKey && quoteResult && isRheaSwapQuoteFresh(quoteResult)
          ? quoteResult
          : null
      const formAmount = crossChainDraftPending
        ? (crossChainSendDraft?.amount ?? swap.amountIn)
        : swap.amountIn
      const formTokenOut = crossChainDraftPending
        ? requestedCrossChainDestinationToken
        : swap.tokenOut
      const formEstimatedOut =
        activeQuote && swap.tokenOut
          ? formatBaseUnitDecimalAmount(activeQuote.estimatedOut, swap.tokenOut.decimals)
          : ''
      const coverageAmounts = confidentialFeeCoverageAmounts({
        entered: formAmount,
        quotedReceive: formEstimatedOut,
        exactInput: crossChainFeeCoverage === 'deduct'
      })
      const quotedSourceRaw = liveQuoteRequest
        ? quotedDebitRaw(
            liveQuoteRequest.request.swapType,
            liveQuoteRequest.amount,
            activeQuote?.amountIn
          )
        : undefined
      const routeCost =
        activeQuote && liveQuoteRequest && swap.tokenIn && swap.tokenOut && quotedSourceRaw
          ? getCrossChainSendRouteCost({
              source: swap.tokenIn,
              destination: swap.tokenOut,
              amountInRaw: quotedSourceRaw,
              estimatedOutRaw: activeQuote.estimatedOut
            })
          : undefined
      const sourceChain = storageV2Account?.networks.find(
        chain => chain.chain.id === sendSourceAssetId?.split('/')[0]
      )
      const sourceDescriptor = sourceChain ? getEnabledSwapChains([sourceChain.chain])[0] : null
      const destinationChain = storageV2Account?.networks.find(
        chain => chain.chain.id === selectedSendDestinationChainId
      )
      const selectedDestinationDescriptor = destinationChain
        ? getEnabledSwapChains([destinationChain.chain])[0]
        : undefined
      const requestedDestinationChainId = destinationChain
        ? selectedDestinationDescriptor?.apiChainId
        : null
      const sourceAsset = portfolio?.assets.find(asset => asset.asset.id === requestedSourceAssetId)
      const destinationCatalogLoading =
        Boolean(selectedSendDestination) &&
        (sendDestinationCatalog?.key !== sendDestinationCatalogKey ||
          sendDestinationCatalog.revision !== sendDestinationCatalogRevision)
      const destinationDescriptor = sendDestinationCandidates.find(
        item => item.descriptor.apiChainId === requestedDestinationChainId
      )?.descriptor
      const destinationCatalogError =
        !destinationCatalogLoading &&
        !crossChainSendDestinationReady &&
        !requestedCrossChainDestinationToken &&
        sendDestinationCatalog?.key === sendDestinationCatalogKey &&
        destinationDescriptor &&
        sendDestinationCatalog.failedChainIds.includes(destinationDescriptor.tokenListChainId)
          ? t('swap.networkLoadFailed')
          : null
      const destinationTokenMissing = Boolean(
        selectedSendDestination &&
        lockedSourceToken &&
        !crossChainSendDestinationReady &&
        !requestedCrossChainDestinationToken &&
        !swap.destinationTokensLoading &&
        !destinationCatalogLoading &&
        !destinationCatalogError
      )
      const destinationOptions = buildCrossChainSendNetworkOptions({
        source:
          sourceChain && sourceDescriptor
            ? { chain: sourceChain.chain, descriptor: sourceDescriptor }
            : null,
        candidates: sendDestinationCandidates.map(({ chain, descriptor }) => ({
          chain: chain.chain,
          descriptor
        })),
        destination:
          destinationChain && selectedDestinationDescriptor
            ? { chain: destinationChain.chain, descriptor: selectedDestinationDescriptor }
            : null,
        support: sendDestinationSupport
      })
      const localDestination =
        crossChainSendScopeMatches && crossChainSendMode === 'public'
          ? crossChainSend?.localDestination
          : undefined
      const formEvmFee = formNetworkFee.evm
      const formFeeSelection = formEvmFee?.feeSelection ?? {
        kind: 'tier' as const,
        tier: networkFeeTier
      }
      const formTierMaximumFeeWei = formEvmFee
        ? swapFormEvmTierMaximumFeeWei(formEvmFee)
        : undefined
      const formFeeDetails = formEvmFee
        ? {
            gasLimit: formEvmFee.feeEstimate.gasLimit,
            maxFeePerGasWei: formEvmFee.feeEstimate.maxFeePerGasWei,
            maxPriorityFeePerGasWei: formEvmFee.feeEstimate.maxPriorityFeePerGasWei,
            gasPriceWei: formEvmFee.feeEstimate.gasPriceWei ?? null,
            transactionType:
              formEvmFee.feeEstimate.transactionType === 'legacy'
                ? ('legacy' as const)
                : ('eip1559' as const),
            ...(formTierMaximumFeeWei ? { tierMaximumFeeWei: formTierMaximumFeeWei } : {}),
            ...(formEvmFee.feeEstimate.l1FeeWei
              ? { l1FeeWei: formEvmFee.feeEstimate.l1FeeWei }
              : {})
          }
        : null
      const crossChainNetworkFee = swap.isZecSource ? (
        feeEstimate.fastAvailable ? (
          <NetworkFeeTierPicker
            chainFamily="zcash"
            tier={feeTier}
            onTierChange={setFeeTier}
            feeByTier={displayedFeeByTier}
            loadingByTier={displayedFeeLoadingByTier}
            loading={displayedFeeLoading || formNetworkFee.loading || !swap.depositAddress}
            hideLabel
          />
        ) : undefined
      ) : formNetworkFee.loading && !formEvmFee && !formNetworkFee.bitcoin ? (
        <span className="inline-block h-4 w-24 animate-pulse rounded bg-card" />
      ) : formEvmFee && walletOwnedSource?.family === 'evm' ? (
        gasStationSupported ? (
          <GasStationFeeControl
            preview={createGasStationPreview({
              walletId: effectiveWalletId,
              accountId: effectiveAccountId,
              networkMode: currentNetwork,
              chainId: walletOwnedSource.chain.chain.id,
              feeSelection: formFeeSelection,
              feePreview: {
                amountRaw: formEvmFee.amountRaw,
                loading: formNetworkFee.loading,
                details: formFeeDetails
              },
              nativeDecimals: walletOwnedSource.networkFeeAsset.metadata.decimals,
              nativeSymbol: walletOwnedSource.networkFeeAsset.metadata.symbol,
              payer: gas.payer,
              onPayerChange: gas.setPayer,
              onSelectSpeed: tier => applyFormEvmFeeSelection({ kind: 'tier', tier }),
              onFeeSelectionChange: applyFormEvmFeeSelection
            })}
          >
            <GasStationFeeDisplay
              amount={formEvmFee.amount}
              symbol={formEvmFee.symbol}
              feeSelection={formFeeSelection}
              details={formFeeDetails}
              loading={formNetworkFee.loading}
              onTierChange={tier => applyFormEvmFeeSelection({ kind: 'tier', tier })}
              onSelectionChange={applyFormEvmFeeSelection}
              loadTierPreviews={() =>
                Promise.resolve(
                  swapFormEvmTierPreviews(
                    formEvmFee,
                    walletOwnedSource.networkFeeAsset.metadata.decimals,
                    walletOwnedSource.networkFeeAsset.metadata.symbol,
                    formFeeSelection.kind === 'tier' ? formFeeSelection.tier : undefined
                  )
                )
              }
            />
          </GasStationFeeControl>
        ) : (
          <NetworkFeeTierPicker
            chainFamily="evm"
            tier={networkFeeTier}
            selection={formFeeSelection.kind === 'tier' ? undefined : formFeeSelection}
            feeModel={formFeeDetails?.transactionType ?? 'eip1559'}
            amount={formEvmFee.amount}
            symbol={formEvmFee.symbol}
            customDefaults={formFeeDetails}
            disabled={formNetworkFee.loading}
            onTierChange={tier => applyFormEvmFeeSelection({ kind: 'tier', tier })}
            onSelectionChange={applyFormEvmFeeSelection}
            loadTierPreviews={() =>
              Promise.resolve(
                swapFormEvmTierPreviews(
                  formEvmFee,
                  walletOwnedSource.networkFeeAsset.metadata.decimals,
                  walletOwnedSource.networkFeeAsset.metadata.symbol,
                  networkFeeTier
                )
              )
            }
          />
        )
      ) : formNetworkFee.bitcoin ? (
        <NetworkFeeTierPicker
          chainFamily="bitcoin"
          tier={networkFeeTier}
          amount={formNetworkFee.bitcoin.amount}
          symbol={formNetworkFee.bitcoin.symbol}
          disabled={formNetworkFee.loading}
          onTierChange={tier => setNetworkFeeTier(tier)}
        />
      ) : gasStationSupported && walletOwnedSource?.family === 'evm' ? (
        <GasStationFeeControl
          preview={createGasStationPreview({
            walletId: effectiveWalletId,
            accountId: effectiveAccountId,
            networkMode: currentNetwork,
            chainId: walletOwnedSource.chain.chain.id,
            feeSelection: formFeeSelection,
            feePreview: {
              amountRaw: null,
              loading: formNetworkFee.loading,
              details: null
            },
            nativeDecimals: walletOwnedSource.networkFeeAsset.metadata.decimals,
            nativeSymbol: walletOwnedSource.networkFeeAsset.metadata.symbol,
            payer: gas.payer,
            onPayerChange: gas.setPayer,
            onSelectSpeed: tier => applyFormEvmFeeSelection({ kind: 'tier', tier }),
            onFeeSelectionChange: applyFormEvmFeeSelection
          })}
        >
          <span>—</span>
        </GasStationFeeControl>
      ) : undefined
      return (
        <CrossChainSendFormView
          shareForm={sharedSendLayout && crossChainSendMode === 'public'}
          tokenIn={crossChainDraftPending ? lockedSourceToken : swap.tokenIn}
          tokenOut={crossChainDraftPending ? requestedCrossChainDestinationToken : swap.tokenOut}
          initializing={crossChainDraftPending}
          sourceSymbolFallback={
            crossChainRouteDisplay?.sourceSymbol ?? sourceAsset?.metadata.symbol
          }
          sourceNetworkNameFallback={crossChainRouteDisplay?.sourceNetworkName}
          destinationNameFallback={
            destinationChain?.chain.displayName ?? crossChainRouteDisplay?.destinationName
          }
          destinationOptions={
            localDestination ? [...destinationOptions, localDestination.option] : destinationOptions
          }
          selectedDestinationChainId={requestedDestinationChainId}
          destinationNetworksLoading={destinationCatalogLoading}
          onSelectDestination={chainId => {
            if (localDestination && chainId === localDestination.option.id) {
              localDestination.onSelect()
              return
            }
            if (chainId === sourceDescriptor?.apiChainId) {
              returnFromCrossChainSend('network')
              return
            }
            const destination = sendDestinationCandidates.find(
              item => item.descriptor.apiChainId === chainId
            )
            if (!destination) return
            reviewAfterQuoteRefresh.current = null
            clearMaximum()
            setSendDestinationSelection({
              scope: sendDestinationSelectionScope,
              chainId: destination.chain.chain.id
            })
            swap.clearTokenOutForFlow()
          }}
          amount={formAmount}
          estimatedOut={formEstimatedOut}
          payAtMost={
            crossChainSendMode === 'public' &&
            crossChainFeeCoverage === 'cover' &&
            activeQuote?.amountIn &&
            swap.tokenIn
              ? {
                  value: formatBaseUnitDecimalAmount(activeQuote.amountIn, swap.tokenIn.decimals),
                  symbol: formatSymbol(swap.tokenIn.symbol)
                }
              : undefined
          }
          routeCost={routeCost}
          appFee={
            activeQuote?.appFeeBps && quotedSourceRaw
              ? { sourceAmountRaw: quotedSourceRaw, bps: activeQuote.appFeeBps }
              : undefined
          }
          recipient={
            crossChainDraftPending
              ? (crossChainSendDraft?.recipient ?? resolvedRecipientAddress)
              : resolvedRecipientAddress
          }
          spendableBalance={spendableBalance}
          onSelectSourceAsset={() => returnFromCrossChainSend('asset')}
          isQuoting={swap.isQuoting}
          quoteError={
            crossChainPrivateSourceUnavailable
              ? t('swap.confidentialSource')
              : requestedSourceAssetId &&
                  !lockedSourceToken &&
                  !walletSourcesLoading &&
                  !swap.areTokensLoading
                ? t('swap.sourceUnavailableForSend')
                : destinationCatalogError
                  ? destinationCatalogError
                  : destinationTokenMissing
                    ? `${formatSymbol(lockedSourceToken?.symbol ?? '')} is not available on ${destinationChain?.chain.displayName ?? 'this network'}. Choose another network.`
                    : inputQuoteError
          }
          recipientError={
            recipientError ??
            (swap.tokenOut && resolvedRecipientAddress && !crossChainSendRecipientReady
              ? t('swap.invalidAddress')
              : null)
          }
          catalogError={swap.catalogError && !lockedSourceToken && !swap.tokenIn}
          sourceAssetsLoading={swap.areTokensLoading && swap.sourceTokens.length === 0}
          destinationAssetsLoading={
            swap.destinationTokensLoading && swap.destinationTokens.length === 0
          }
          hasInsufficientFunds={hasInsufficientFunds}
          maxDisabled={!resolvedRecipientAddress || !walletOwnedSource || selectableAmount === null}
          maxDisabledReason={
            walletOwnedSource && BigInt(walletOwnedSource.asset.balance.availableRaw) === 0n
              ? t('swap.noBalance')
              : !resolvedRecipientAddress
                ? t('swap.maxAddress')
                : t('swap.maxUnavailable')
          }
          canGetQuote={canGetQuote}
          actionLoading={isPreparingReview || feeLoading}
          providerName={activeQuote?.router}
          routerName={activeQuote?.routerName}
          onAmountChange={value => {
            reviewAfterQuoteRefresh.current = null
            clearMaximum()
            swap.updateAmountIn(value)
          }}
          onMaxClick={
            walletOwnedSource
              ? () => {
                  setCrossChainFeeCoverage('deduct')
                  selectMaximum()
                }
              : undefined
          }
          onRecipientChange={handleRecipientAddressChange}
          onSelectRecipient={recipientChainId ? handleSelectRecipient : undefined}
          onRetryCatalog={() => {
            if (accountNetworksError) void refreshAccountNetworks()
            setSendDestinationCatalogRevision(value => value + 1)
            swap.retryTokenCatalog()
          }}
          onRetryQuote={
            destinationCatalogError
              ? () => setSendDestinationCatalogRevision(value => value + 1)
              : requestedSourceAssetId &&
                  !lockedSourceToken &&
                  !walletSourcesLoading &&
                  !swap.areTokensLoading
                ? () => swap.retryTokenCatalog()
                : swap.quoteError && quoteRetryable && (liveQuoteRequest || nativeIntentsRequest)
                  ? retryInputQuote
                  : undefined
          }
          onReview={() => void reviewLiveQuote()}
          networkFee={crossChainNetworkFee}
          networkFeeNotice={
            swapGasBalanceNotice || formNetworkFee.error
              ? { message: swapGasBalanceNotice ?? formNetworkFee.error!, tone: 'warning' }
              : null
          }
          feeCoverage={
            crossChainSendMode === 'public'
              ? {
                  value: crossChainFeeCoverage,
                  onValueChange: setCrossChainFeeCoverage,
                  coveredAmount: coverageAmounts.coveredAmount,
                  deductedAmount: coverageAmounts.deductedAmount,
                  symbol: formTokenOut?.symbol ? formatSymbol(formTokenOut.symbol) : null,
                  disabled: crossChainDraftPending
                }
              : undefined
          }
        />
      )
    }
    const providerQuote = liveQuoteRequest?.key === liveQuoteKey ? quoteResult : null
    const ordinarySwapFeeForm = inputFormFee
    const formEvmFee = formNetworkFee.evm
    const formBitcoinFee = formNetworkFee.bitcoin
    const formFeeSelection = formEvmFee?.feeSelection ??
      reviewedEvmFeeSelection ?? { kind: 'tier' as const, tier: networkFeeTier }
    const formTierMaximumFeeWei = formEvmFee ? swapFormEvmTierMaximumFeeWei(formEvmFee) : undefined
    const formFeeDetails = formEvmFee
      ? {
          gasLimit: formEvmFee.feeEstimate.gasLimit,
          maxFeePerGasWei: formEvmFee.feeEstimate.maxFeePerGasWei,
          maxPriorityFeePerGasWei: formEvmFee.feeEstimate.maxPriorityFeePerGasWei,
          gasPriceWei: formEvmFee.feeEstimate.gasPriceWei ?? null,
          transactionType:
            formEvmFee.feeEstimate.transactionType === 'legacy'
              ? ('legacy' as const)
              : ('eip1559' as const),
          ...(formTierMaximumFeeWei ? { tierMaximumFeeWei: formTierMaximumFeeWei } : {}),
          ...(formEvmFee.feeEstimate.l1FeeWei ? { l1FeeWei: formEvmFee.feeEstimate.l1FeeWei } : {})
        }
      : null
    const ordinarySwapNetworkFeeControl = !ordinarySwapFeeForm ? undefined : swap.isZecSource ? (
      feeEstimate.fastAvailable ? (
        <div className="mt-3 flex items-center justify-between gap-3 text-xs">
          <span className="text-muted">Network fee</span>
          <NetworkFeeTierPicker
            chainFamily="zcash"
            tier={feeTier}
            onTierChange={setFeeTier}
            feeByTier={displayedFeeByTier}
            loadingByTier={displayedFeeLoadingByTier}
            loading={displayedFeeLoading || formNetworkFee.loading || !swap.depositAddress}
            hideLabel
          />
        </div>
      ) : undefined
    ) : formNetworkFee.loading && !formEvmFee && !formBitcoinFee ? (
      <div className="mt-3 flex items-center justify-between gap-3 text-xs">
        <span className="text-muted">Network fee</span>
        <span className="inline-block h-4 w-24 animate-pulse rounded bg-card" />
      </div>
    ) : formEvmFee && walletOwnedSource?.family === 'evm' ? (
      <div className="mt-3 flex items-center justify-between gap-3 text-xs">
        <span className="text-muted">Network fee</span>
        {gasStationSupported ? (
          <GasStationFeeControl
            preview={createGasStationPreview({
              walletId: effectiveWalletId,
              accountId: effectiveAccountId,
              networkMode: currentNetwork,
              chainId: walletOwnedSource.chain.chain.id,
              feeSelection: formFeeSelection,
              feePreview: {
                amountRaw: formEvmFee.amountRaw,
                loading: formNetworkFee.loading,
                details: formFeeDetails
              },
              nativeDecimals: walletOwnedSource.networkFeeAsset.metadata.decimals,
              nativeSymbol: walletOwnedSource.networkFeeAsset.metadata.symbol,
              payer: gas.payer,
              onPayerChange: gas.setPayer,
              onSelectSpeed: tier => applyFormEvmFeeSelection({ kind: 'tier', tier }),
              onFeeSelectionChange: applyFormEvmFeeSelection
            })}
          >
            <GasStationFeeDisplay
              amount={formEvmFee.amount}
              symbol={formEvmFee.symbol}
              feeSelection={formFeeSelection}
              details={formFeeDetails}
              loading={formNetworkFee.loading}
              onTierChange={tier => applyFormEvmFeeSelection({ kind: 'tier', tier })}
              onSelectionChange={applyFormEvmFeeSelection}
              loadTierPreviews={() =>
                Promise.resolve(
                  swapFormEvmTierPreviews(
                    formEvmFee,
                    walletOwnedSource.networkFeeAsset.metadata.decimals,
                    walletOwnedSource.networkFeeAsset.metadata.symbol,
                    formFeeSelection.kind === 'tier' ? formFeeSelection.tier : undefined
                  )
                )
              }
            />
          </GasStationFeeControl>
        ) : (
          <NetworkFeeTierPicker
            chainFamily="evm"
            tier={networkFeeTier}
            selection={formFeeSelection.kind === 'tier' ? undefined : formFeeSelection}
            feeModel={formFeeDetails?.transactionType ?? 'eip1559'}
            amount={formEvmFee.amount}
            symbol={formEvmFee.symbol}
            customDefaults={formFeeDetails}
            disabled={formNetworkFee.loading}
            onTierChange={tier => applyFormEvmFeeSelection({ kind: 'tier', tier })}
            onSelectionChange={applyFormEvmFeeSelection}
            loadTierPreviews={() =>
              Promise.resolve(
                swapFormEvmTierPreviews(
                  formEvmFee,
                  walletOwnedSource.networkFeeAsset.metadata.decimals,
                  walletOwnedSource.networkFeeAsset.metadata.symbol,
                  networkFeeTier
                )
              )
            }
          />
        )}
      </div>
    ) : formBitcoinFee ? (
      <div className="mt-3 flex items-center justify-between gap-3 text-xs">
        <span className="text-muted">Network fee</span>
        <NetworkFeeTierPicker
          chainFamily="bitcoin"
          tier={networkFeeTier}
          amount={formBitcoinFee.amount}
          symbol={formBitcoinFee.symbol}
          disabled={formNetworkFee.loading}
          onTierChange={tier => setNetworkFeeTier(tier)}
        />
      </div>
    ) : gasStationSupported && walletOwnedSource?.family === 'evm' ? (
      <div className="mt-3 flex items-center justify-between gap-3 text-xs">
        <span className="text-muted">Network fee</span>
        <GasStationFeeControl
          preview={createGasStationPreview({
            walletId: effectiveWalletId,
            accountId: effectiveAccountId,
            networkMode: currentNetwork,
            chainId: walletOwnedSource.chain.chain.id,
            feeSelection: formFeeSelection,
            feePreview: {
              amountRaw: null,
              loading: formNetworkFee.loading,
              details: null
            },
            nativeDecimals: walletOwnedSource.networkFeeAsset.metadata.decimals,
            nativeSymbol: walletOwnedSource.networkFeeAsset.metadata.symbol,
            payer: gas.payer,
            onPayerChange: gas.setPayer,
            onSelectSpeed: tier => applyFormEvmFeeSelection({ kind: 'tier', tier }),
            onFeeSelectionChange: applyFormEvmFeeSelection
          })}
        >
          <span>—</span>
        </GasStationFeeControl>
      </div>
    ) : undefined
    return (
      <SwapInputView
        tokenIn={displayedSourceToken}
        tokenOut={awaitingNativeDestinationRestore ? null : displayedDestinationToken}
        tokenInAssetId={displaySharedPair?.tokenInId ?? undefined}
        tokenOutAssetId={displaySharedPair?.tokenOutId ?? undefined}
        tokenInSymbol={
          displaySharedPair?.tokenInSymbol ??
          findSavedSwapToken(swap.sourceTokens, displaySharedPair?.tokenInId)?.symbol
        }
        tokenOutSymbol={
          displaySharedPair?.tokenOutSymbol ??
          findSavedSwapToken(pairSameChainDestinations, displaySharedPair?.tokenOutId)?.symbol ??
          findSavedSwapToken(pairCrossChainDestinations, displaySharedPair?.tokenOutId)?.symbol
        }
        isZecSource={swap.isZecSource}
        isZecDestination={isZecDestination && !shieldNativeZecSwap}
        requiresRecipientAddress={requiresRecipientAddress}
        canSwitchTokens={canSwitchTokens}
        reverseUnavailableReason={reverseUnavailableReason}
        switchingTokens={swap.isSwitchingTokens}
        amountIn={swap.amountIn}
        estimatedOut={unsupportedPrivateDestination ? '' : swap.amountOut}
        fromFiat={swap.fromFiat}
        toFiat={unsupportedPrivateDestination ? '' : swap.toFiat}
        rate={unsupportedPrivateDestination ? '' : swap.rate}
        providerName={
          shieldNativeZecSwap
            ? nativeIntentsQuoteReady
              ? 'near-confidential'
              : undefined
            : providerQuote?.router
        }
        providerAlternatives={ordinarySwapRequested ? providerQuote?.alternatives : undefined}
        routerName={shieldNativeZecSwap ? undefined : providerQuote?.routerName}
        providerSelectedAmountRaw={
          shieldNativeZecSwap
            ? nativeIntentsQuote?.review.expectedOutputRaw
            : quoteResult?.estimatedOut
        }
        showProviderCard={ordinarySwapRequested}
        providerIsBestPrice={Boolean(
          ordinarySwapRequested &&
          quoteResult &&
          isRheaSwapQuoteFresh(quoteResult) &&
          (quoteResult.alternatives ?? []).every(
            route => BigInt(quoteResult.estimatedOut) >= BigInt(route.estimatedOut)
          )
        )}
        onSelectProviderRoute={handleSelectProviderRoute}
        onRefreshQuote={
          shieldNativeZecSwap
            ? () => setQuoteRefreshTick(value => value + 1)
            : handleRefreshProviderRoutes
        }
        hideAccountDetails={ordinarySwapRequested}
        sourceZcashFundingSource={fundingSource}
        addressType={zecDestinationType}
        destinationIsConfidential={shieldNativeZecSwap && swap.isZecSource}
        destinationAddress={resolvedRecipientAddress}
        spendableBalance={spendableBalance}
        availableBalance={zcashFundingBalance.available}
        pendingBalance={zcashFundingBalance.pending}
        recipientError={recipientError}
        slippage={swap.slippage}
        networkFee={networkFee}
        networkFeeControl={ordinarySwapNetworkFeeControl}
        quoteFee={
          swap.tokenIn && nativeReview?.appFeeBps ? (
            <QuoteFeeAmount
              sourceAmountRaw={nativeReview.amountZats}
              decimals={swap.tokenIn.decimals}
              symbol={swap.tokenIn.symbol}
              bps={nativeReview.appFeeBps}
            />
          ) : swap.tokenIn &&
            liveQuoteRequest &&
            liveQuoteKey === liveQuoteRequest.key &&
            quoteResult?.appFeeBps &&
            isRheaSwapQuoteFresh(quoteResult) ? (
            <QuoteFeeAmount
              sourceAmountRaw={liveQuoteRequest.amount}
              decimals={swap.tokenIn.decimals}
              symbol={swap.tokenIn.symbol}
              bps={quoteResult.appFeeBps}
            />
          ) : undefined
        }
        isQuoting={swap.isQuoting}
        quoteError={
          missingQuoteRoute || unsupportedPrivateDestination
            ? NO_SWAP_ROUTE_NOTICE
            : crossChainPrivateSourceUnavailable
              ? t('swap.confidentialSource')
              : ordinarySwapRequested &&
                  !shieldNativeZecSwap &&
                  swap.tokenOut &&
                  !resolvedRecipientAddress &&
                  !swap.destinationTokensLoading &&
                  !walletSourcesLoading &&
                  swap.selectionReady
                ? recipientNetworkSupported
                  ? t('swap.cannotReceive')
                  : t('swap.networkUnavailable')
                : crossChainSendRequested &&
                    swap.tokenOut &&
                    resolvedRecipientAddress &&
                    !crossChainSendRecipientReady
                  ? t('swap.invalidAddress')
                  : isPrivateFunding &&
                      !swap.destinationTokensLoading &&
                      !privateFundingDestinationToken
                    ? t('swap.confidentialFunding')
                    : isPrivateFunding &&
                        quoteResult &&
                        privateFundingMinimumRaw &&
                        /^\d+$/.test(privateFundingMinimumRaw) &&
                        BigInt(quoteResult.minAmountOut) < BigInt(privateFundingMinimumRaw)
                      ? t('swap.increaseAmount', { symbol: swap.tokenOut?.symbol ?? 'Gas' })
                      : (reverseError ??
                        currentSwapFeeError?.message ??
                        (ordinarySwapFeeForm
                          ? (swapGasBalanceNotice ?? formNetworkFee.error)
                          : null) ??
                        inputQuoteError)
        }
        onEnableReceiveNetwork={
          ordinarySwapRequested &&
          !shieldNativeZecSwap &&
          swap.tokenOut &&
          recipientChainId &&
          recipientNetworkSupported &&
          currentWallet?.keySource === 'software' &&
          !storageV2Account?.networks.some(network => network.chain.id === recipientChainId) &&
          effectiveWalletId &&
          effectiveAccountId
            ? () =>
                navigate(
                  `/account-networks?${new URLSearchParams({
                    walletId: effectiveWalletId,
                    accountId: effectiveAccountId
                  })}`
                )
            : undefined
        }
        maxDisabled={selectableAmount === null}
        maxDisabledReason={
          selectableAmount === null
            ? t('swap.noBalance')
            : ordinarySwapRequested && !shieldNativeZecSwap && !resolvedRecipientAddress
              ? t('swap.receiveUnavailable')
              : !shieldNativeZecSwap && !resolvedRecipientAddress
                ? t('swap.maxAddress')
                : t('swap.maxUnavailable')
        }
        catalogError={swap.catalogError && !swap.tokenIn}
        sourceAssetsLoading={swap.areTokensLoading && swap.sourceTokens.length === 0}
        destinationAssetsLoading={
          shieldNativeZecSwap && swap.isZecSource
            ? awaitingNativeDestinationRestore || nativeIntentsCatalog.length === 0
            : crossChainSendRequested
              ? swap.destinationTokensLoading && swap.destinationTokens.length === 0
              : swap.destinationTokensLoading && swap.destinationTokens.length === 0
        }
        canGetQuote={
          canGetQuote &&
          !(
            isPrivateFunding &&
            quoteResult &&
            privateFundingMinimumRaw &&
            /^\d+$/.test(privateFundingMinimumRaw) &&
            BigInt(quoteResult.minAmountOut) < BigInt(privateFundingMinimumRaw)
          )
        }
        actionStatus={zcashSyncActionStatus}
        hasInsufficientFunds={hasInsufficientFunds}
        insufficientMessage={zcashAmountErrorCopy}
        walletManagedRefundAddress={resolvedRefundAddress || undefined}
        feeIsApproximate={feeIsApproximate}
        sourceAddress={sourceAddress}
        sourceBadge={
          privateSwapRequested
            ? 'Incognito'
            : isPrivateFunding
              ? 'Public'
              : !swap.isZecSource
                ? executionSourceMode === 'private'
                  ? 'Incognito'
                  : 'Public'
                : fundingSource
        }
        onAmountInChange={value => {
          reviewAfterQuoteRefresh.current = null
          clearMaximum()
          swap.updateAmountIn(value)
        }}
        focusAmountOnMount={ordinarySwapRequested}
        amountFocusToken={
          ordinarySwapRequested && amountFocusToken > 0 ? amountFocusToken : undefined
        }
        onMaxClick={swap.isZecSource || walletOwnedSource ? selectMaximum : undefined}
        onRecipientAddressChange={handleRecipientAddressChange}
        onSelectRecipientFromWallet={recipientChainId ? handleSelectRecipient : undefined}
        onSelectToken={type => {
          if (
            privateTransferRequested ||
            (type === 'out' && isPrivateFunding) ||
            (type === 'in' && crossChainSendRequested)
          )
            return
          void handleSelectToken(type)
        }}
        onSwitchTokens={handleSwitchTokens}
        onRetryTokenCatalog={() => {
          if (accountNetworksError) void refreshAccountNetworks()
          swap.retryTokenCatalog()
        }}
        onRetryQuote={
          reverseError
            ? handleSwitchTokens
            : canRetryWithLowFee
              ? () => {
                  setNetworkFeeTier('low')
                  void reviewLiveQuote('low').catch(() => {})
                }
              : swap.quoteError && quoteRetryable && (liveQuoteRequest || nativeIntentsRequest)
                ? retryInputQuote
                : undefined
        }
        retryQuoteLabel={canRetryWithLowFee && !reverseError ? t('swap.lowFee') : undefined}
        onGetQuote={() => {
          void reviewLiveQuote()
        }}
        sourceAccountAction={sourceAccountAction}
        destinationBadge={
          shieldNativeZecSwap && swap.isZecSource
            ? 'Confidential'
            : isPrivateFunding
              ? 'Incognito'
              : !requiresRecipientAddress && walletDestinationTarget?.kind === 'evm'
                ? destinationMode === 'private'
                  ? 'Incognito'
                  : 'Public'
                : isZecDestination && !requiresRecipientAddress
                  ? zecDestinationType
                  : undefined
        }
        destinationAssetLocked={isPrivateFunding || privateTransferRequested}
        sourceAssetLocked={privateTransferRequested || crossChainSendRequested}
        hideSwitchAssets={isPrivateFunding || privateTransferRequested || crossChainSendRequested}
        hideReceiveAddress={isPrivateFunding || ordinarySwapRequested}
        actionLabel={
          isPrivateFunding
            ? privateFundingRequestId
              ? t('swap.addGas')
              : t('swap.toIncognito')
            : privateTransferRequested
              ? t('swap.sendPrivately')
              : crossChainSendRequested
                ? t('swap.reviewAction', { action: t('common.send') })
                : t('portfolio.swap')
        }
        actionLoading={isPrivateFundingSubmitting || isPreparingReview || feeLoading}
      />
    )
  }

  const transferPreparationStatusError =
    transferPreparationError ??
    (swap.catalogError ? t('swap.loadTransfersFailed') : null) ??
    (lockedAssetFlowRequested &&
    swap.selectionReady &&
    !swap.areTokensLoading &&
    !swap.destinationTokensLoading &&
    !walletSourcesLoading &&
    !lockedAssetSelectionPending &&
    !lockedAssetFlowReady
      ? t('swap.transferUnavailable')
      : null) ??
    (hasInsufficientFunds && swap.tokenIn && !walletSourcesLoading && lockedAssetFlowReady
      ? insufficientBalanceLabel(t, swap.tokenIn.symbol)
      : null) ??
    swap.quoteError
  const preparingSimplifiedTransfer =
    lockedAssetFlowRequested && autoReviewRequested && viewStep === 'input'
  const publicPrivacySendInitializing =
    walletSourcesLoading ||
    !swap.selectionReady ||
    swap.areTokensLoading ||
    swap.destinationTokensLoading ||
    lockedAssetSelectionPending
  const publicPrivacySendUnavailable =
    publicPrivacySendRequested && !publicPrivacySendInitializing
      ? !publicPrivacySendRouteReady
        ? t('swap.sendRequestChanged')
        : lockedAssetFlowReady && !publicPrivacySendFundingReady
          ? t('swap.publicUnavailable')
          : null
      : null
  const crossChainSendUnavailable = crossChainSendRequested
    ? currentNetwork !== 'mainnet'
      ? t('swap.mainnetOnly')
      : !requestedSourceAssetId
        ? t('swap.selectSendAsset')
        : null
    : null
  const crossChainWithdrawUnavailable =
    crossChainWithdrawRequested &&
    !accountNetworksLoading &&
    (!crossChainWithdrawRoute ||
      (!swap.areTokensLoading &&
        !swap.destinationTokensLoading &&
        !lockedAssetSelectionPending &&
        !lockedAssetFlowReady))
      ? t('swap.withdrawUnavailable')
      : null

  const crossChainSendMode =
    (crossChainDraftPending ? requestedCrossChainSourceMode : executionSourceMode) === 'private'
      ? 'private'
      : 'public'
  const crossChainSendShieldAvailable =
    crossChainSendRequested &&
    (confidentialShieldAvailable ||
      (currentWalletId === effectiveWalletId &&
        currentAccountId === effectiveAccountId &&
        (storageV2Account?.networks.some(network => network.chain.family === 'zcash') ??
          Boolean(currentAccount?.addresses.shielded)) &&
        zcashOptions.some(source => source.type === 'shielded' && !source.disabledReason)))
  const ordinarySwapInput = ordinarySwapRequested && viewStep === 'input' && !recoveringApproval
  const swapControlsDisabled = balanceDomainPending || shieldBusy || isPreparingReview || isSending
  const restoringShieldPair =
    ordinarySwapInput &&
    shieldSwapSelected &&
    useSharedSwapPair &&
    (!swapPreferencesHydrated ||
      (!accountNetworksError && !draft.selection && !accountNetworksReady))

  if (restoringShieldPair) {
    return (
      <div className="page-container" aria-busy="true">
        <PageHeader title={t('swap.privateMode')} {...getHeaderProps()} />
        <div className="space-y-6 px-4 py-5">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      </div>
    )
  }

  return (
    <div
      className={
        sharedSendLayout && crossChainSendMode === 'public' ? 'contents' : 'page-container'
      }
    >
      {showSwapProgress && (
        <PageHeader
          title={crossChainSendRequested ? t('swap.crossChainSend') : t('portfolio.swap')}
        />
      )}
      {!showSwapProgress && !shieldReviewing && viewStep === 'review' && (
        <div className="flex h-14 shrink-0 items-center justify-between bg-background px-5">
          <h1 className="min-w-0 truncate text-lg font-medium leading-[23px]">
            {(ordinarySwapRequested || crossChainSendRequested) &&
            viewStep === 'review' &&
            pendingRheaEvmAfterApproval &&
            !pendingRheaEvmAfterApproval.combined
              ? t('swap.tokenApproval')
              : publicPrivacySendRequested || crossChainSendRequested
                ? t('send.confirmSend')
                : balanceAction
                  ? t('swap.confirmAction', { action: balanceActionLabel })
                  : lockedAssetFlowRequested
                    ? t('activity.transfer')
                    : t('swap.confirmAction', { action: t('portfolio.swap') })}
          </h1>
          <button
            type="button"
            aria-label={t('common.close')}
            disabled={isSending && sendPhase !== 'funding'}
            onClick={publicPrivacySendRequested ? returnFromPublicPrivacySend : handleReturnToInput}
            className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background hover:bg-accent"
          >
            <Icon icon="lucide:x" width={22} height={22} />
          </button>
        </div>
      )}
      {!showSwapProgress && !shieldReviewing && viewStep !== 'review' && (
        <PageHeader
          title={
            crossChainSendRequested && viewStep === 'input' ? (
              <TransactionModeDropdown
                action="Send"
                labels={sendModeLabels}
                value={crossChainSendMode}
                options={
                  crossChainSendMode === 'public' && crossChainSendShieldAvailable
                    ? ['public', 'shield']
                    : [crossChainSendMode]
                }
                onChange={mode => {
                  if (mode === 'shield') returnFromCrossChainSend('shield')
                }}
                disabled={crossChainDraftPending || isPreparingReview || isSending}
              />
            ) : ordinarySwapInput ? (
              <TransactionModeDropdown
                action="Swap"
                labels={swapModeLabels(t)}
                value={committedBalanceDomain}
                options={availableBalanceDomains}
                onChange={handleBalanceDomainChange}
                disabled={swapControlsDisabled}
              />
            ) : viewStep === 'approval-pending' ? (
              t('swap.tokenApproval')
            ) : publicPrivacySendRequested || crossChainSendRequested ? (
              t('common.send')
            ) : lockedAssetFlowRequested ? (
              t('activity.transfer')
            ) : (
              t('portfolio.swap')
            )
          }
          {...(viewStep === 'approval-pending' ? {} : getHeaderProps())}
          rightContent={
            viewStep === 'input' ? (
              <SwapSettingsButton
                disabled={swapControlsDisabled || crossChainDraftPending}
                onChange={invalidateQuoteForSettings}
              />
            ) : undefined
          }
        />
      )}
      <div className="contents" inert={balanceDomainPending} aria-busy={balanceDomainPending}>
        {ordinarySwapRequested && confidentialShieldSwapActive && (
          <ShieldSwapForm
            key={walletSourcesScope}
            amount={draft.amount}
            onChange={dispatch}
            nativeZecDestination={
              draft.selection?.kind === 'confidential' ? draft.selection.destination : null
            }
            portfolio={portfolio}
            portfolioLoading={walletSourcesLoading}
            rankingPrices={cachedAssetPrices}
            tokens={shieldCatalogTokens}
            sharedPair={confidentialPair}
            onRefreshPortfolio={refreshShieldPortfolio}
            amountFocusToken={amountFocusToken}
            onStateChange={handleShieldFormStateChange}
            onSelectNativeZecSwap={selectNativeZecSource}
            nativeZecSourceRows={zecSourceRows}
            nativeZecDestinations={hasManagedZcashDestination ? zcashOptions : undefined}
          />
        )}
        {ordinarySwapRequested &&
        confidentialShieldSwapActive ? null : publicPrivacySendUnavailable ||
          crossChainWithdrawUnavailable ||
          crossChainSendUnavailable ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 text-center">
            {crossChainSendUnavailable && swap.catalogError ? (
              <TransactionNotice
                message={crossChainSendUnavailable}
                onRetry={swap.retryTokenCatalog}
                className="w-full"
              />
            ) : (
              <>
                <TransactionNotice
                  className="w-full"
                  tone="warning"
                  message={
                    publicPrivacySendUnavailable ||
                    crossChainWithdrawUnavailable ||
                    crossChainSendUnavailable
                  }
                />
                <Button
                  variant="outline"
                  className="mt-5"
                  onClick={
                    publicPrivacySendRequested
                      ? returnFromPublicPrivacySend
                      : crossChainWithdrawRequested
                        ? goBack
                        : () => navigate('/send')
                  }
                >
                  {crossChainWithdrawRequested ? t('common.back') : t('swap.backToSend')}
                </Button>
              </>
            )}
          </div>
        ) : viewStep === 'approval-pending' ? (
          renderContent()
        ) : preparingSimplifiedTransfer ? (
          <TransactionReviewView
            title={t('swap.reviewAction', {
              action: publicPrivacySendRequested
                ? t('common.send')
                : balanceAction
                  ? balanceActionLabel
                  : t('activity.transfer')
            })}
            showTitle={false}
            variant="figma"
            asset={
              swap.tokenIn
                ? {
                    assetId: swap.tokenIn.assetId,
                    symbol: formatSymbol(swap.tokenIn.symbol),
                    icon: swap.tokenIn.icon ?? swap.tokenIn.coingeckoIcon ?? undefined,
                    blockchain: swap.tokenIn.blockchain,
                    nativeChain:
                      swap.tokenIn.contractAddress == null ? swap.tokenIn.blockchain : undefined
                  }
                : null
            }
            amount={swap.amountIn || privateFundingAmount || privateTransferAmount}
            network={walletOwnedSource?.chain.chain.displayName ?? ''}
            rows={[
              {
                label: publicPrivacySendRequested ? t('send.sendFrom') : t('swap.from'),
                showDuringSubmission: true,
                content: walletOwnedSource ? (
                  <TransactionReviewParty
                    accountName={accountDisplayName}
                    domain={isPrivateFunding || publicPrivacySendRequested ? 'public' : 'private'}
                    address={walletOwnedSource.refundAddress}
                    chain={walletOwnedSource.chain.chain}
                  />
                ) : (
                  <Skeleton className="h-4 w-32" />
                )
              },
              ...(privateBalanceTransferRequested
                ? [
                    {
                      label: t('swap.to'),
                      showDuringSubmission: true,
                      content: (
                        <TransactionReviewParty
                          accountName={accountDisplayName}
                          domain={isPrivateFunding ? 'private' : 'public'}
                          address={resolvedRecipientAddress || privateTransferRecipient}
                          chain={walletDestinationTarget?.chain ?? walletOwnedSource?.chain.chain}
                        />
                      )
                    }
                  ]
                : []),
              ...(!privateBalanceTransferRequested
                ? [
                    {
                      label: publicPrivacySendRequested
                        ? t('send.recipient')
                        : balanceAction
                          ? t('portfolio.address')
                          : t('swap.sendTo'),
                      showDuringSubmission: publicPrivacySendRequested || !balanceAction,
                      content:
                        resolvedRecipientAddress || privateTransferRecipient ? (
                          <TransactionReviewParty
                            address={resolvedRecipientAddress || privateTransferRecipient}
                            chain={walletDestinationTarget?.chain}
                          />
                        ) : (
                          <Skeleton className="h-4 w-32" />
                        )
                    }
                  ]
                : []),
              {
                label:
                  publicPrivacySendRequested && publicPrivacySwapType === 'EXACT_OUTPUT'
                    ? t('send.youPayAtMost')
                    : t('send.youReceive'),
                content: <Skeleton className="h-4 w-24" />
              },
              { label: t('send.networkFee'), content: <Skeleton className="h-8 w-28" /> }
            ]}
            error={
              transferPreparationStatusError ? (
                <TransactionNotice
                  message={transferPreparationStatusError}
                  className="mt-3"
                  onRetry={
                    transferPreparationError || swap.quoteError || swap.catalogError
                      ? () => {
                          setTransferPreparationError(null)
                          autoReviewStartedScope.current = null
                          if (swap.catalogError) swap.retryTokenCatalog()
                          else if (quoteResult && isRheaSwapQuoteFresh(quoteResult))
                            void reviewLiveQuote()
                          else {
                            setQuoteResult(null)
                            setLiveQuoteKey(null)
                            setQuoteRefreshTick(current => current + 1)
                          }
                        }
                      : undefined
                  }
                />
              ) : undefined
            }
            preparing={!transferPreparationStatusError}
            confirmLabel={
              balanceAction
                ? t('swap.confirmAction', { action: balanceActionLabel })
                : t('common.confirm')
            }
            confirmDisabled
            onCancel={publicPrivacySendRequested ? returnFromPublicPrivacySend : goBack}
            onConfirm={() => {}}
          />
        ) : (
          renderContent()
        )}
      </div>
      {!swap.isZecSource && !isPrivateFunding && !privateTransferRequested && (
        <ExecutionAccountSelectorDialog
          open={sourceSelectorOpen}
          onOpenChange={setSourceSelectorOpen}
          value={sourceMode}
          onSelect={handleSourceModeChange}
          privateAvailable={Boolean(privateWalletOwnedSource)}
          mainAddress={walletSourceQuoteTarget?.address}
          privateAddress={sourcePrivateExecutionAddress}
          mainBalance={mainWalletSpendableBalance}
          privateBalance={privateWalletSpendableBalance}
          symbol={swap.tokenIn?.symbol}
        />
      )}
      {shieldDestinationPickerOpen && shieldNativeZecSwap && swap.isZecSource && (
        <TokenSelectorDialog open onOpenChange={setShieldDestinationPickerOpen}>
          <ShieldTokenPicker
            rows={shieldDestinationPickerRows}
            spotPriceNetwork={currentNetwork}
            balancesHidden={balancesHidden}
            loading={!shieldDestinationPickerReady}
            emptyMessage={t('common.noTokens')}
            selectedKey={swap.tokenOut?.assetId}
            onSelect={row => {
              const token = nativeConfidentialDestinationTokens.find(
                item => item.assetId === row.key
              )
              if (!token) return
              reviewAfterQuoteRefresh.current = null
              clearMaximum()
              swap.selectTokenOut(token)
              setShieldDestinationPickerOpen(false)
            }}
          />
        </TokenSelectorDialog>
      )}
      <TokenSelectorDialog open={shieldZecPickerOpen} onOpenChange={setShieldZecPickerOpen}>
        {shieldZecPickerOpen && (
          <ShieldTokenPicker
            rows={shieldPickerRows}
            spotPriceNetwork={ordinarySwapRequested ? currentNetwork : undefined}
            policy="all"
            balancesHidden={balancesHidden}
            initialNetwork={shieldPickerNetwork}
            loading={!shieldPickerReady}
            selectedKey={selectedSource?.key}
            onSelect={({ key }) => {
              const native = zecSourceRows.find(row => row.key === key)
              if (native)
                selectNativeZecSource(native.zcashFundingSource, undefined, native.option.address)
              else {
                const source = shieldSourceChoices.find(asset => asset.asset.asset.id === key)
                if (!source) return
                invalidateDraft()
                const assetId = source.managed.protocolAssetId
                const target =
                  swap.tokenOut && !isSameSwapAsset(assetId, swap.tokenOut.assetId)
                    ? swap.tokenOut
                    : null
                dispatch({
                  type: 'pair',
                  from: { assetId, symbol: source.asset.metadata.symbol },
                  to: target,
                  selection: { kind: 'confidential', destination: null }
                })
              }
              setShieldZecPickerOpen(false)
            }}
          />
        )}
      </TokenSelectorDialog>
    </div>
  )
}
