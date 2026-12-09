import type { CrossChainSendOptions } from './page'
import type { SwapPageQuotePurpose } from './route'
import type { SwapViewStep } from './view'

type BalanceReadStatus = 'loading' | 'available' | 'error'
type ConfidentialBalanceState = {
  readonly attempted: boolean
  readonly connecting: boolean
  readonly failure: Readonly<{ message: string; code: string }> | null
}
type ShieldTransferAsset = Pick<
  import('@/services/clients/near-intents/types').IntentsManagedAsset,
  'assetId' | 'chainId' | 'protocolAssetId' | 'blockchain'
>

export type SwapSessionBindings = {
  CROSS_CHAIN_SEND_CAPABILITIES: Readonly<{ evm: boolean; solana: boolean }>
  accountNetworksError: boolean
  accountNetworksReady: boolean
  activeScopeRef: import('react').RefObject<string | null | undefined>
  activeSharedPair: import('@/store/swap-store').SavedSwapTokenSelection | undefined
  approvalToRestore: {
    record: import('@/background/swap-approval-continuation').SwapApprovalContinuation
    graph: import('@/core/transactions/domain/transaction').TransactionGraph
  } | null
  assetRegistrationRetry: number
  cachedAssetPrices: import('@/core/prices/asset-price').AssetPriceReadModel | null
  chainEndpointRuntimeKey: string
  confidentialShieldSwapActive: boolean
  crossChainDraftScope: string | null
  crossChainPrivateSourceUnavailable: boolean
  crossChainSend: CrossChainSendOptions | undefined
  crossChainSendDestinationReady: boolean
  crossChainSendRecipientReady: boolean
  crossChainSendRequested: boolean
  crossChainSendScopeMatches: boolean
  crossChainSendSourceReady: boolean
  crossChainWithdrawRequested: boolean
  crossChainWithdrawRoute: {
    destinationAssetId: import('@/core/chains/domain/asset').AssetId
    destinationApiChainId: string
    recipient: string
  } | null
  currentAccount: import('@/types/wallet').AccountData | null
  currentNetwork: import('@/types/wallet').Network
  currentWallet: import('@/types/wallet').WalletItem | null
  destinationMode: import('@/popup/services/quote-deposit-transfer-client').QuoteDepositExecutionMode
  destinationModeSelection: {
    readonly scope: string
    readonly mode: import('@/popup/services/quote-deposit-transfer-client').QuoteDepositExecutionMode
  } | null
  destinationPrivateExecutionAddress: string | undefined
  destinationWalletActionMode: {
    mode: 'private' | 'main'
    privateAvailable: boolean
    loading: boolean
    setMode: (mode: 'private' | 'main') => void
  }
  effectiveAccountId: string | null
  effectiveWalletId: string | null
  emptySwapSearchParams: URLSearchParams
  enabledSwapChains: import('@/core/chains/registry/chain-registry').ChainDefinition[] | undefined
  executionSourceMode: import('@/popup/services/quote-deposit-transfer-client').QuoteDepositExecutionMode
  feeSyncScope: 'syncing' | 'idle'
  feeTier: import('@/config/fee').FeeTier
  fundingSource: import('@/types/wallet').AddressType
  hasManagedZcashDestination: boolean
  initializedCrossChainSendScope: import('react').RefObject<string | null>
  initializedDestinationScope: import('react').RefObject<string | null>
  initializedPrivateFundingAmountScope: import('react').RefObject<string | null>
  initializedPrivateFundingScope: import('react').RefObject<string | null>
  initializedPrivateTransferScope: import('react').RefObject<string | null>
  isLedgerWallet: boolean
  isPrivateFunding: boolean
  isSelectablePrivateSource: (
    token: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken
  ) => boolean
  isTransferAnalyticsFlow: boolean
  isZecDestination: boolean
  legacyShieldSwapRequested: boolean
  lockedAssetFlowReady: boolean
  lockedAssetFlowRequested: boolean
  lockedSourceToken: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken | null
  mainWalletOwnedSource:
    | import('@/popup/services/quote-deposit-transfer-client').WalletOwnedQuoteAsset
    | null
  managedAssetsByChainAndProtocolId: Map<
    string,
    import('@/services/clients/near-intents/types/managed-asset').IntentsManagedAsset
  >
  maxSelected: boolean
  nativeConfidentialDestinationTokens: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
  nativeConfidentialDestinations: readonly Readonly<{
    asset: import('@/core/portfolio/portfolio-types').PortfolioAssetView
    chain: import('@/core/portfolio/portfolio-types').PortfolioChainView
    managed: ShieldTransferAsset
    marketAssetId?: string | undefined
  }>[]
  nativeIntentsCatalog: readonly import('@/services/clients/near-intents/types/token').NearIntentsToken[]
  nativeIntentsCatalogSettled: boolean
  nativeIntentsManagedAssets: readonly import('@/services/clients/near-intents/types/managed-asset').IntentsManagedAsset[]
  nativeZecConfidentialAvailable: boolean
  nativeZecShieldAvailable: boolean
  nearBalanceWithdrawRequested: boolean
  ordinarySwapRequested: boolean
  portfolio: import('@/core/portfolio/portfolio-types').PortfolioReadModel | null
  portfolioSnapshot: {
    prices: import('@/core/prices/asset-price').AssetPriceReadModel | null
    scopeKey: string
    refresh: (
      force?: boolean,
      refreshOptions?: Omit<
        import('@/store/balance/index').PortfolioRefreshOptions,
        'refreshConfidential'
      >
    ) => Promise<boolean>
    refreshShield: (options: {
      readonly authorize: boolean
      readonly automatic?: boolean | undefined
    }) => Promise<boolean>
    readLatest: () => Promise<import('@/core/portfolio/portfolio-types').PortfolioReadModel | null>
    model: import('@/core/portfolio/portfolio-types').PortfolioReadModel | null
    status: 'loading' | 'error' | 'ready'
    settled: boolean
    initialChainBalancesPending: boolean
    confidential: ConfidentialBalanceState
  }
  preferredSwapSourceAssetId: string | undefined
  preparedQuoteTransfer:
    | import('@/popup/services/quote-deposit-transfer-client').PreparedQuoteDepositTransfer
    | null
  privateDestinationSelectionRequested: boolean
  privateExecutionAddresses: Map<import('@/core/chains/domain/chain').ChainId, string>
  privateExecutionSupported: boolean
  privateFundingAmount: string
  privateFundingDestinationAsset: string | null
  privateFundingDestinationChain: string | null
  privateFundingDestinationToken:
    | import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken
    | null
  privateFundingRequestId: string | null
  privateFundingSuggestedOutputRaw: string | null
  privateSwapDestinationCatalogs: {
    sameChain: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
    crossChain: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
  }
  privateSwapRequested: boolean
  privateSwapSourceTokens: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
  privateTransferAmount: string
  privateTransferDestinationToken:
    | import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken
    | null
    | undefined
  privateTransferRecipient: string
  privateTransferRequested: boolean
  privateWalletOwnedSource:
    | import('@/popup/services/quote-deposit-transfer-client').WalletOwnedQuoteAsset
    | null
  privateWalletSwapSourceTokens: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
  publicPrivacySendFundingReady: boolean
  publicPrivacySendRecipient: string | undefined
  publicPrivacySendRecipientReady: boolean
  publicPrivacySendRequested: boolean
  publicPrivacySendRoute: Readonly<{
    recipient: string
    amount: string
    maximum: boolean
    sendPrivately: true
  }> | null
  publicPrivacySendRouteReady: boolean
  quoteMode: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapQuoteMode
  quotePurpose: SwapPageQuotePurpose | undefined
  quoteResult: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapQuoteView | null
  receiveTargets:
    | import('@/popup/services/receive-targets-client').AdditionalReceiveTargetsView
    | null
  recipientError: string | null
  requestedCrossChainAmount: string | null
  requestedCrossChainDestinationToken:
    | import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken
    | null
  requestedCrossChainRecipient: string | null
  requestedCrossChainSourceMode: string | null
  requestedDestinationAssetId: string | null
  requestedDestinationToken:
    | import('@/services/clients/near-intents/types/token').NearIntentsToken
    | null
  requestedSendDestinationChainId: string | null
  requestedSourceAssetId: string | null
  requestedSourceToken: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken | null
  requiresRecipientAddress: boolean
  resetQuoteReview: () => void
  resolvedRecipientAddress: string
  resolvedRefundAddress: string
  restoreSavedSwapPair: boolean
  restoredApprovalId: import('react').RefObject<string | null>
  restoredRecipientAssetId: import('react').RefObject<string | null>
  resumeApprovalId: string | null
  savedTokenSelection: import('@/store/swap-store').SavedSwapTokenSelection | undefined
  searchParams: URLSearchParams
  selectedAssetRegistrationAttempts: import('react').RefObject<{
    key: string
    count: number
  } | null>
  selectedAssetRegistrationKey: import('react').RefObject<string | null>
  selectedAssetRegistrationTimer: import('react').RefObject<number | null>
  selectedFundingSource: import('@/types/wallet').AddressType
  selectedSendDestination:
    | {
        chain: import('@/popup/services/account-networks-client').AccountNetworkView
        descriptor: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapChainDescriptor
      }
    | undefined
  selectionSwapChains:
    | readonly import('@/core/chains/registry/chain-registry').ChainDefinition[]
    | undefined
  sendDestinationCatalog: {
    key: string
    revision: number
    tokens: readonly import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
    failedChainIds: readonly number[]
    error: string | null
  } | null
  sendDestinationCatalogKey: string
  sendDestinationCatalogRevision: number
  sendDestinationSelection: { scope: string; chainId: string } | null
  sendDestinationSelectionScope: string
  setApprovalError: import('react').Dispatch<import('react').SetStateAction<string | null>>
  setApprovalToRestore: import('react').Dispatch<
    import('react').SetStateAction<{
      record: import('@/background/swap-approval-continuation').SwapApprovalContinuation
      graph: import('@/core/transactions/domain/transaction').TransactionGraph
    } | null>
  >
  setAssetRegistrationRetry: import('react').Dispatch<import('react').SetStateAction<number>>
  setBackgroundCombinedProgress: import('react').Dispatch<
    import('react').SetStateAction<
      import('@/background/combined-evm-swap').CombinedEvmSwapProgress | null
    >
  >
  setCombinedApprovalNetwork: import('react').Dispatch<
    import('react').SetStateAction<Pick<
      import('@/popup/services/transaction-progress').SwapApprovalProgress,
      'chainId' | 'networkName'
    > | null>
  >
  setDestinationMode: (
    mode: import('@/popup/services/quote-deposit-transfer-client').QuoteDepositExecutionMode
  ) => void
  setDestinationModeSelection: import('react').Dispatch<
    import('react').SetStateAction<{
      readonly scope: string
      readonly mode: import('@/popup/services/quote-deposit-transfer-client').QuoteDepositExecutionMode
    } | null>
  >
  setFundingSource: import('react').Dispatch<
    import('react').SetStateAction<import('@/types/wallet').AddressType>
  >
  setHydratedCrossChainSendScope: import('react').Dispatch<
    import('react').SetStateAction<string | null>
  >
  setManualPortfolioRefreshScope: import('react').Dispatch<
    import('react').SetStateAction<string | null>
  >
  setPrivateBalanceTransferReview: import('react').Dispatch<
    import('react').SetStateAction<
      import('@/popup/services/private-balance-transfer-review').PrivateBalanceTransferReview | null
    >
  >
  setReceiveTargetsLoading: import('react').Dispatch<import('react').SetStateAction<boolean>>
  setReceiveTargetsSnapshot: import('react').Dispatch<
    import('react').SetStateAction<{
      scope: string | null
      value: import('@/popup/services/receive-targets-client').AdditionalReceiveTargetsView | null
    }>
  >
  setShieldDestinationPickerOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>
  setShieldZecSource: import('react').Dispatch<
    import('react').SetStateAction<
      import('@/popup/services/shield-swap-zec-sources').ShieldSwapZecSourceKind | null
    >
  >
  setSourceMode: (
    mode: import('@/popup/services/quote-deposit-transfer-client').QuoteDepositExecutionMode
  ) => void
  setSourceModeSelection: import('react').Dispatch<
    import('react').SetStateAction<{
      readonly scope: string
      readonly mode: import('@/popup/services/quote-deposit-transfer-client').QuoteDepositExecutionMode
    } | null>
  >
  setSourceSelectorOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>
  setSubmittedApproval: import('react').Dispatch<
    import('react').SetStateAction<
      import('@/popup/pages/swap/hooks/use-swap-approval-continuation').SubmittedSwapApproval | null
    >
  >
  setSwapPreferencesHydrated: import('react').Dispatch<import('react').SetStateAction<boolean>>
  setUseCustomRecipient: import('react').Dispatch<import('react').SetStateAction<boolean>>
  setZecRecipientSelection: import('react').Dispatch<
    import('react').SetStateAction<{ scope: string | null; address: string }>
  >
  sharedPairMatches: boolean
  shieldDestinationPickerReady: boolean
  shieldNativeZecSwap: boolean
  shieldPickerReady: boolean
  shieldSourceInitialized: import('react').RefObject<boolean>
  shieldSwapSelected: boolean
  shieldZecSource: import('@/popup/services/shield-swap-zec-sources').ShieldSwapZecSourceKind | null
  sourceMode: import('@/popup/services/quote-deposit-transfer-client').QuoteDepositExecutionMode
  sourcePrivateExecutionAddress: string | undefined
  storageV2Account: import('@/popup/services/account-networks-client').AccountNetworksView | null
  storeBalance: import('@/types/wallet').ZcashBalance | null
  supportsPrivateDestination: (
    token: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken,
    mode?: import('@/popup/services/quote-deposit-transfer-client').QuoteDepositExecutionMode
  ) => boolean
  swap: {
    selectionReady: boolean
    tokenIn: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken | null
    selectedSourceAssetId: string | null
    tokenOut: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken | null
    tokens: readonly import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
    sourceTokens: readonly import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
    crossChainDestinationTokens: readonly import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
    destinationTokens: readonly import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
    amountIn: string
    amountOut: string
    recipientAddress: string
    depositAddress: string
    addressType: import('@/types/wallet').AddressType
    slippage: number
    isQuoting: boolean
    quoteError: string | null
    catalogError: boolean
    areTokensLoading: boolean
    destinationTokensLoading: boolean
    isSwitchingTokens: boolean
    isZecSource: boolean
    rate: string
    displayOut: string
    isEstimatedOut: boolean
    fromFiat: string
    toFiat: string
    tokenInPrice: number | undefined
    tokenOutPrice: number | undefined
    setAmountOut: import('react').Dispatch<import('react').SetStateAction<string>>
    setRecipientAddress: (value: string) => void
    setDepositAddress: import('react').Dispatch<import('react').SetStateAction<string>>
    setAddressType: (value: import('@/types/wallet').AddressType) => void
    setIsQuoting: import('react').Dispatch<import('react').SetStateAction<boolean>>
    setQuoteError: import('react').Dispatch<import('react').SetStateAction<string | null>>
    switchTokens: (
      options?:
        | { isCancelled?: (() => boolean) | undefined; onReversed?: (() => void) | undefined }
        | undefined
    ) => Promise<void>
    restoreSelection: (selection: {
      sourceAssetId: string
      destinationAssetId: string
      amountIn: string
      recipientAddress: string
    }) => boolean
    retryTokenCatalog: () => void
    resetSwap: () => void
    setTokenPair: (
      nextTokenIn: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken,
      nextTokenOut: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken | null
    ) => void
    selectTokenPairForModeChange: (
      nextTokenIn: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken,
      nextTokenOut: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken | null
    ) => void
    setProvisionalTokenIn: (
      token: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken
    ) => void
    selectTokenIn: (
      token: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken,
      remember?: boolean
    ) => void
    selectTokenOut: (
      token: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken
    ) => void
    selectTokenOutForFlow: (
      token: import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken
    ) => void
    loadSelectorTokens: (
      direction: 'from' | 'cross-chain-to',
      onTokens: (
        tokens: readonly import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
      ) => void,
      isCancelled: () => boolean,
      chainIds: readonly number[]
    ) => Promise<readonly import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]>
    clearTokenOutForFlow: () => void
    clearTokenPairForFlow: () => void
    updateAmountIn: (value: string) => void
  }
  swapAccountScope: string | null
  swapPreferenceScope: string | null
  swapPreferencesHydrated: boolean
  syncReadStatus: BalanceReadStatus
  syncState: import('@/store/account-data-store').SyncState | null
  unsupportedPrivateDestination: boolean
  useCustomRecipient: boolean
  useSharedSwapPair: boolean
  viewStep: SwapViewStep
  walletActionMode: {
    mode: 'private' | 'main'
    privateAvailable: boolean
    loading: boolean
    setMode: (mode: 'private' | 'main') => void
  }
  walletOwnedSource:
    | import('@/popup/services/quote-deposit-transfer-client').WalletOwnedQuoteAsset
    | null
  walletOwnedSourceBase:
    | import('@/popup/services/quote-deposit-transfer-client').WalletOwnedQuoteAsset
    | null
  walletSourceQuoteTarget:
    | import('@/popup/services/receive-targets-client').AdditionalReceiveTargetView
    | null
  walletSourcesLoading: boolean
  walletSourcesScope: string | null
  walletSourcesTraceId: string
  walletSwapSourceBalances: ReadonlyMap<string, string>
  walletSwapSourceTokens: readonly import('@/core/services/rhea-swap/rhea-swap-model').RheaSwapToken[]
  walletZecPrice: string | undefined
  zcashFundingBalance: import('@/core/wallet/funding-balance').FundingBalance
  zcashKeySource: import('@/types/wallet').KeySource | undefined
  zecDestinationType: import('@/types/wallet').AddressType
  zecRecipientSelection: { scope: string | null; address: string }
}
