import type { SwapSessionBindings } from '../types'
import { useLocation, useSearchParams } from 'react-router-dom'
import { resolveSwapRouteIntent } from '../utils/swap-page-intent'
import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { useTokenSelectorReady } from '@/popup/hooks/useTokenSelectorWindow'
import { shieldConfidentialSwapActive } from '@/popup/services/swap-page-model'
import {
  resolveCrossChainSendDraft,
  resolveCrossChainSendRouteAssetDisplay
} from '@/popup/services/cross-chain-send-assets'
import { createInitialProductChainRegistry } from '@/core/chains/registry'
import { resolveCrossChainPrivateWithdrawRoute } from '@/popup/services/private-balance-transfer'
import { useSettingsStore } from '@/store/settings-store'
import { parsePublicPrivateEvmSwapRoute } from '@/popup/services/evm-send-validation'
import type { ShieldSwapZecSourceKind } from '@/popup/services/shield-swap-zec-sources'
import { createSwapTokenPreferenceScope } from '@/popup/services/swap-token-selection'
import { useSwapPreferences } from '@/store/swap-store'
import type { FundingSource } from '@/types/wallet'
import { publishSwapPageFields, readSwapPageState } from '../swap-page-store'
import { useSwapAccount } from './use-account'

const SETUP_STORE_KEYS = [
  'autoReviewRequested',
  'crossChainSendRequested',
  'isPrivateFunding',
  'isTransferAnalyticsFlow',
  'lockedAssetFlowRequested',
  'ordinarySwapRequested',
  'privateBalanceTransferRequested',
  'privateFundingRequestId',
  'privateTransferRequested',
  'publicPrivacySendRequested',
  'shieldNativeZecSwap'
] as const

export function useSwapSessionSetup(__input: SwapSessionBindings) {
  const { emptySwapSearchParams } = __input
  const { crossChainSend } = readSwapPageState()
  const location = useLocation()
  const [routeSearchParams] = useSearchParams()
  const searchParams = crossChainSend ? emptySwapSearchParams : routeSearchParams
  const {
    crossChainSendRequested,
    requestedSourceAssetId,
    requestedDestinationAssetId,
    requestedSendDestinationChainId,
    requestedCrossChainRecipient,
    requestedCrossChainAmount,
    requestedCrossChainSourceMode,
    publicPrivacySendRequested,
    crossChainWithdrawRequested,
    privateTransferRequested,
    autoReviewRequested,
    resumeApprovalId,
    privateTransferRecipient,
    privateTransferAmount,
    privateFundingRequestId,
    privateFundingDestinationChain,
    privateFundingDestinationAsset,
    privateFundingMinimumRaw,
    privateFundingSuggestedOutputRaw,
    privateFundingAmount,
    isPrivateFunding,
    ordinarySwapRequested,
    lockedAssetFlowRequested,
    privateBalanceTransferRequested,
    nearBalanceWithdrawRequested,
    balanceAction,
    isTransferAnalyticsFlow,
    transferAnalyticsKind,
    initialShieldSelected,
    initialShieldZecSource,
    shieldZecSourceExplicit,
    initialFundingSource,
    maximumRequested,
    legacyShieldSwapRequested
  } = resolveSwapRouteIntent({
    pathname: location.pathname,
    searchParams: routeSearchParams,
    crossChainSend: crossChainSend
      ? {
          sourceAssetId: crossChainSend.draft.sourceAssetId,
          destinationAssetId: crossChainSend.draft.destinationAssetId,
          destinationChainId: crossChainSend.draft.destinationChainId,
          recipient: crossChainSend.draft.recipient,
          amount: crossChainSend.draft.amount
        }
      : null
  })
  const [shieldSwapSelected, setShieldSwapSelected] = useState(initialShieldSelected)
  const [shieldZecSource, setShieldZecSource] = useState<ShieldSwapZecSourceKind | null>(
    initialShieldZecSource
  )
  const shieldSourceInitialized = useRef(shieldZecSourceExplicit)
  const [shieldZecPickerOpen, setShieldZecPickerOpen] = useState(false)
  const [shieldDestinationPickerOpen, setShieldDestinationPickerOpen] = useState(false)
  const [shieldPickerNetwork, setShieldPickerNetwork] = useState('all')
  const shieldPickerReady = useTokenSelectorReady(shieldZecPickerOpen)
  const shieldDestinationPickerReady = useTokenSelectorReady(shieldDestinationPickerOpen)
  const confidentialShieldSwapActive = shieldConfidentialSwapActive({
    shieldSwapSelected,
    shieldZecSource
  })
  const shieldNativeZecSwap =
    shieldSwapSelected &&
    (shieldZecSource === 'native-shielded' || shieldZecSource === 'native-transparent')
  publishSwapPageFields(
    {
      autoReviewRequested,
      crossChainSendRequested,
      isPrivateFunding,
      isTransferAnalyticsFlow,
      lockedAssetFlowRequested,
      ordinarySwapRequested,
      privateBalanceTransferRequested,
      privateFundingRequestId,
      privateTransferRequested,
      publicPrivacySendRequested,
      shieldNativeZecSwap
    },
    SETUP_STORE_KEYS
  )
  useEffect(() => {
    if (!shieldNativeZecSwap) setShieldDestinationPickerOpen(false)
  }, [shieldNativeZecSwap])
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
  const {
    sourceModeReady,
    currentWalletId,
    currentAccountId,
    enabledSwapChains,
    storageV2Account,
    accountNetworksReady,
    ...account
  } = useSwapAccount({
    searchParams,
    locationState: location.state,
    shieldSwapSelected,
    requestedSourceAssetId,
    requestedCrossChainSourceMode
  })
  const { currentNetwork, effectiveAccountId, effectiveWalletId, isLedgerWallet } =
    readSwapPageState()
  const [selectedFundingSource, setFundingSource] = useState<FundingSource>(initialFundingSource)
  const shieldPanelScope = `${currentNetwork}:${currentWalletId}:${currentAccountId}`
  const [visitedShieldScope, setVisitedShieldScope] = useState<string | null>(null)
  useEffect(() => {
    setVisitedShieldScope(previous =>
      confidentialShieldSwapActive
        ? shieldPanelScope
        : previous === shieldPanelScope
          ? previous
          : null
    )
  }, [confidentialShieldSwapActive, shieldPanelScope])
  const selectionSwapChains = useMemo(
    () =>
      shieldNativeZecSwap
        ? createInitialProductChainRegistry(currentNetwork).list()
        : enabledSwapChains,
    [shieldNativeZecSwap, currentNetwork, enabledSwapChains]
  )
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
  const useSharedSwapPair =
    ordinarySwapRequested &&
    !(isLedgerWallet && shieldNativeZecSwap) &&
    !searchParams.has('assetId') &&
    !requestedSourceAssetId &&
    !requestedDestinationAssetId
  const restoreSavedSwapPair = useSharedSwapPair && !shieldSwapSelected
  const feeTier = useSettingsStore(state => state.feeTier)
  publishSwapPageFields({ feeTier }, ['feeTier'])
  const publicPrivacySendRoute =
    publicPrivacySendRequested && effectiveWalletId && effectiveAccountId && requestedSourceAssetId
      ? parsePublicPrivateEvmSwapRoute(searchParams, {
          walletId: effectiveWalletId,
          accountId: effectiveAccountId,
          network: currentNetwork,
          assetId: requestedSourceAssetId
        })
      : null
  const publicPrivacySendRouteReady =
    !publicPrivacySendRequested || (currentNetwork === 'mainnet' && publicPrivacySendRoute !== null)
  const publicPrivacySendRecipient = publicPrivacySendRoute?.recipient
  const swapAccountScope = createSwapTokenPreferenceScope(
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork
  )
  const swapPreferenceScope =
    accountNetworksReady && (shieldSwapSelected || sourceModeReady) ? swapAccountScope : null
  const savedTokenSelection = useSwapPreferences(state =>
    swapAccountScope ? state.tokenSelections[swapAccountScope] : undefined
  )
  const [swapPreferencesHydrated, setSwapPreferencesHydrated] = useState(
    useSwapPreferences.persist.hasHydrated()
  )

  return {
    searchParams,
    requestedSourceAssetId,
    requestedDestinationAssetId,
    requestedSendDestinationChainId,
    requestedCrossChainRecipient,
    requestedCrossChainAmount,
    requestedCrossChainSourceMode,
    crossChainWithdrawRequested,
    resumeApprovalId,
    privateTransferRecipient,
    privateTransferAmount,
    privateFundingDestinationChain,
    privateFundingDestinationAsset,
    privateFundingMinimumRaw,
    privateFundingSuggestedOutputRaw,
    privateFundingAmount,
    nearBalanceWithdrawRequested,
    balanceAction,
    transferAnalyticsKind,
    maximumRequested,
    legacyShieldSwapRequested,
    shieldSwapSelected,
    setShieldSwapSelected,
    shieldZecSource,
    setShieldZecSource,
    shieldSourceInitialized,
    shieldZecPickerOpen,
    setShieldZecPickerOpen,
    shieldDestinationPickerOpen,
    setShieldDestinationPickerOpen,
    shieldPickerNetwork,
    setShieldPickerNetwork,
    shieldPickerReady,
    shieldDestinationPickerReady,
    confidentialShieldSwapActive,
    shieldReviewing,
    shieldBusy,
    handleShieldFormStateChange,
    ...account,
    selectedFundingSource,
    setFundingSource,
    currentWalletId,
    currentAccountId,
    shieldPanelScope,
    visitedShieldScope,
    storageV2Account,
    enabledSwapChains,
    selectionSwapChains,
    crossChainSendDraft,
    crossChainSendScopeMatches,
    crossChainRouteDisplay,
    accountNetworksReady,
    crossChainWithdrawRoute,
    useSharedSwapPair,
    restoreSavedSwapPair,
    publicPrivacySendRoute,
    publicPrivacySendRouteReady,
    publicPrivacySendRecipient,
    swapAccountScope,
    swapPreferenceScope,
    savedTokenSelection,
    swapPreferencesHydrated,
    setSwapPreferencesHydrated
  }
}
