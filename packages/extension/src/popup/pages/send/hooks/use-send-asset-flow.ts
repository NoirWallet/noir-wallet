import { useTranslation } from '@/i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { needsHardwareWalletTab } from '@/services/confidential/shield-hardware-tab'
import { usesWalletSigning } from '@/services/hardware/wallet-signing'
import { isFundingSource } from '@/core/zcash/address'
import { useNavigate } from '@/popup/provider/Router'
import { useWalletStore } from '@/store/wallet-store'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import { privateIdentityPolicy } from '@/core/accounts/execution-identity'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { ZEC_DECIMALS } from '@/config/wallet'
import type { FundingSource } from '@/types'
import { type ShieldProvider } from '@/services/portfolio/asset-domains'
import { canAuthorizeNearConfidentialShield } from '@/services/confidential/shield-login'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import {
  selectZecSendAlternatives,
  selectZecShieldSendProvider
} from '@/services/confidential/shield-action-selection'
import { type ShieldWithdrawSourcePickerState } from '@/popup/components/transaction/ConfidentialSendForm'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import {
  getIncognito,
  getNetworkExecutionCapabilities
} from '@/services/account/account-networks-client'
import { useSettingsStore } from '@/store/settings-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { getZcashChainId } from '@/core/chains/registry'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import { useZcashBalance, useZcashFundingOptions } from '@/popup/hooks/usePortfolioSnapshot'
import { selectZcashUsdPrice } from '@/popup/hooks/useAssetPrices'
import { offerSaveRecipient } from '@/popup/components/address-book/save-recipient-prompt'
import { resolveSendAssetSelection, type SendAsset } from '@/services/send/send-asset-order'
import { isSelectableChainFamily } from '@/services/account/chain-selection-availability'
import { isPortfolioModelForScope } from '@/core/portfolio/recovery'
import { parsePublicPrivateSendDraft } from '@/services/confidential/public-private-send-preview'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import {
  createCrossChainSendCapabilities,
  getCrossChainSendAssetGroup,
  getCrossChainSendDestinationCandidates,
  getCrossChainSendDestinationAssetId,
  listPublicSendRouteChains,
  type CrossChainSendDraft
} from '@/services/send/cross-chain-send-assets'
import { readEvmSendDestinationSupport } from '@/services/send/evm-send-catalog'
import {
  resolvePublicSendNetworkAction,
  type PublicSendNetworkChain
} from '@/services/send/public-send-networks'
import {
  getShieldTransferChainIds,
  getZcashTokenPickerChain,
  type ShieldTokenPickerItem
} from '@/services/confidential/shield-transfer'
import type { SendDomainSession, SendSourcePicker, SendSubmission } from '@/popup/pages/send/types'
import { usePublicSendDestinations } from '@/popup/pages/send/hooks/use-public-send-destinations'

const crossChainCapabilities = Object.freeze(
  createCrossChainSendCapabilities(__ENABLED_CHAIN_FEATURE_FLAGS__)
)

export function useSendAssetFlow(requestedSourceMode: string | null) {
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const requestedAssetId = searchParams.get('assetId')
  const requestedNetworkId = searchParams.get('networkId')
  const { goBack, navigate, replace } = useNavigate()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const currentWallet = useWalletStore(state => state.getCurrentWallet())
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const appliedRequestedAssetRef = useRef<string | null>(null)
  const [selectionSnapshot, setSelectionSnapshot] = useState<{
    scopeKey: string
    entryKey: string
    requestedAssetId: string | null
    value: SendAsset | null
  } | null>(null)
  const [submission, setSubmission] = useState<SendSubmission | null>(null)
  const [crossChainSession, setCrossChainSession] = useState<{
    key: string
    draft: CrossChainSendDraft & { walletId: string; accountId: string }
  } | null>(null)
  const [returnedDraft, setReturnedDraft] = useState<{
    key: string
    draft: CrossChainSendDraft
    revision: number
  } | null>(null)
  const [assetPickerState, setAssetPickerState] = useState<{
    key: string
    open: boolean
    resumeCrossChain?: CrossChainSendDraft
    draft?: {
      recipient: string
      amount: string
      destinationAssetId: string | null
      destinationChainId: string
    }
  } | null>(null)
  const [sourcePickerState, setSourcePickerState] = useState<{
    key: string
    value: SendSourcePicker | null
  } | null>(null)
  const [nearSourceOptions, setNearSourceOptions] = useState<{
    key: string
    value: ShieldWithdrawSourcePickerState
  } | null>(null)
  const [zcashFundingSelection, setZcashFundingSelection] = useState<{
    key: string
    source: FundingSource
    revision: number
    resetDraft: boolean
  } | null>(null)
  const [publicModeRequest, requestPublicMode] = useState(0)
  const [shieldModeRequest, requestShieldMode] = useState(0)
  const {
    activeAccount: storageV2Account,
    catalog: accountCatalog,
    loading: accountCatalogLoading,
    error: accountCatalogError,
    refresh: refreshAccountCatalog,
    contextChanging
  } = useActiveAccountNetworks()
  const { keySource: zcashKeySource, bonsai } = getAccountExecutionCapabilities(
    storageV2Account?.walletSource,
    currentWallet?.keySource
  ).zcash
  const zcashEnabled =
    !contextChanging &&
    (storageV2Account?.networks.some(network => network.chain.family === 'zcash') ??
      Boolean(currentAccount?.addresses.transparent || currentAccount?.addresses.shielded))
  const nearMessageKey = useNearMessageKeyFacts(storageV2Account)
  const confidentialEnabled = canAuthorizeNearConfidentialShield(
    storageV2Account,
    currentNetwork === 'mainnet',
    nearMessageKey
  )
  const resolvedEffectiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: storageV2Account
  })
  const retainedEffectiveAccount = useRef(resolvedEffectiveAccount)
  if (!contextChanging && resolvedEffectiveAccount) {
    retainedEffectiveAccount.current = resolvedEffectiveAccount
  }
  const retainedMatchesCurrent =
    retainedEffectiveAccount.current !== null &&
    retainedEffectiveAccount.current.walletId === currentWalletId &&
    retainedEffectiveAccount.current.accountId === currentAccountId
  // Keep the current send scope during a same-account catalog refresh.
  const effectiveAccount =
    contextChanging && retainedMatchesCurrent
      ? retainedEffectiveAccount.current
      : contextChanging
        ? null
        : resolvedEffectiveAccount
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const retainedCatalogAccount = useRef(storageV2Account)
  if (
    storageV2Account &&
    storageV2Account.walletId === currentWalletId &&
    storageV2Account.accountId === currentAccountId
  ) {
    retainedCatalogAccount.current = storageV2Account
  }
  const formCatalogAccount =
    storageV2Account ??
    ((accountCatalogLoading || contextChanging) &&
    retainedCatalogAccount.current &&
    retainedCatalogAccount.current.walletId === currentWalletId &&
    retainedCatalogAccount.current.accountId === currentAccountId
      ? retainedCatalogAccount.current
      : null)
  const {
    model,
    status: loadStatus,
    refresh,
    readLatest,
    prices: assetPrices
  } = useWalletAssets(effectiveWalletId, effectiveAccountId)
  const zcashBalance = useZcashBalance(currentNetwork, effectiveWalletId, effectiveAccountId)
  const zecPrice = selectZcashUsdPrice(assetPrices, currentNetwork)
  const zcashSources = useZcashFundingOptions(
    zcashBalance,
    currentAccount?.addresses,
    zcashKeySource,
    currentNetwork,
    bonsai
  )
  const publicZcashSource = zcashSources.find(
    source => source.type !== 'shielded' && !source.disabledReason
  )?.type
  const defaultZcashFundingSource: FundingSource =
    publicZcashSource ??
    zcashSources.find(source => !source.disabledReason)?.type ??
    (getFundingSourceUnavailableReason(zcashKeySource, 'transparent') ? 'shielded' : 'transparent')
  const accountLoading =
    !storageV2Account && !accountCatalogError && (accountCatalogLoading || contextChanging)
  const entryScope = location.state as {
    walletId?: unknown
    accountId?: unknown
  } | null
  const entryScopeValid =
    (!searchParams.get('sourceWalletId') ||
      searchParams.get('sourceWalletId') === effectiveWalletId) &&
    (!searchParams.get('sourceAccountId') ||
      searchParams.get('sourceAccountId') === effectiveAccountId) &&
    (typeof entryScope?.walletId !== 'string' || entryScope.walletId === effectiveWalletId) &&
    (typeof entryScope?.accountId !== 'string' || entryScope.accountId === effectiveAccountId)
  const requestedRecipient = entryScopeValid ? searchParams.get('recipient') : null
  const requestedAmount = entryScopeValid ? (searchParams.get('amount') ?? '') : ''
  const requestedOriginPath = searchParams.get('originPath')
  const originPath =
    requestedOriginPath?.startsWith('/') &&
    !requestedOriginPath.startsWith('//') &&
    !requestedOriginPath.includes('\\') &&
    !requestedOriginPath.startsWith('/send') &&
    !requestedOriginPath.startsWith('/transaction-result') &&
    entryScopeValid
      ? requestedOriginPath
      : null
  const sendOriginHistory = (
    location.state as {
      sendOriginHistory?: {
        originPath?: unknown
        network?: unknown
        walletId?: unknown
        accountId?: unknown
        entryKey?: unknown
      }
    } | null
  )?.sendOriginHistory
  const canReturnToOriginHistory = Boolean(
    originPath &&
    sendOriginHistory?.originPath === originPath &&
    sendOriginHistory.network === currentNetwork &&
    sendOriginHistory.walletId === effectiveWalletId &&
    sendOriginHistory.accountId === effectiveAccountId &&
    typeof sendOriginHistory.entryKey === 'string' &&
    sendOriginHistory.entryKey.length > 0
  )
  const scopeKey = JSON.stringify([
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork,
    chainEndpointRuntimeKey
  ])
  const sendEntryKey = `${location.key}:${scopeKey}`
  const activeCrossChainSend = crossChainSession?.key === sendEntryKey ? crossChainSession : null
  const currentAssetPicker = assetPickerState?.key === sendEntryKey ? assetPickerState : null
  const assetPickerOpen = currentAssetPicker?.open ?? false
  const setAssetPickerOpen = (open: boolean) => setAssetPickerState({ key: sendEntryKey, open })
  useEffect(() => {
    setNearSourceOptions(null)
    setZcashFundingSelection(null)
  }, [sendEntryKey])
  const [domainSession, setDomainSession] = useState<SendDomainSession | null>(null)
  const requestedProvider = searchParams.get('provider')
  const requestedZcashProvider =
    entryScopeValid && zcashEnabled && requestedProvider === 'zcash-shield'
  const requestedNearProvider = requestedProvider === 'near-confidential'
  const requestedFrom = searchParams.get('from')
  const initialZcashSource = isFundingSource(requestedFrom) ? requestedFrom : undefined
  const publicZcashRequested =
    requestedZcashProvider && !!initialZcashSource && initialZcashSource !== 'shielded'
  const initialPublicZcash =
    publicZcashRequested && !getFundingSourceUnavailableReason(zcashKeySource, initialZcashSource)
  const shieldedZcash = zcashEnabled
    ? zcashSources.find(source => source.type === 'shielded' && !source.disabledReason)
    : undefined
  const shieldedZcashAvailable = Boolean(shieldedZcash)
  const initialSource =
    domainSession?.routeKey === location.key
      ? domainSession.source
      : publicZcashRequested
        ? 'main'
        : requestedZcashProvider || requestedSourceMode === 'shield'
          ? 'shield'
          : 'main'
  const zecAssetId = `${getZcashChainId(currentNetwork)}/slip44:133`
  const zecShieldEntry =
    entryScopeValid && requestedSourceMode === 'shield' && requestedAssetId === zecAssetId
  const preferenceScope =
    entryScopeValid && effectiveAccount
      ? JSON.stringify([currentNetwork, effectiveWalletId, effectiveAccountId])
      : null
  const preferConfidential = useSettingsStore(state =>
    Boolean(preferenceScope && state.confidentialZecSendScopes[preferenceScope])
  )
  const initialShieldProvider: ShieldProvider = zecShieldEntry
    ? selectZecShieldSendProvider({
        requested: requestedProvider ?? (initialZcashSource === 'shielded' ? 'zcash-shield' : null),
        preferConfidential,
        nativeAvailable: shieldedZcashAvailable,
        confidentialAvailable: confidentialEnabled
      })
    : requestedZcashProvider
      ? 'zcash-shield'
      : requestedNearProvider || confidentialEnabled || accountLoading || contextChanging
        ? 'near-confidential'
        : 'zcash-shield'
  const currentSession: SendDomainSession =
    domainSession?.key === sendEntryKey
      ? domainSession
      : {
          key: sendEntryKey,
          routeKey: location.key,
          source: initialSource,
          publicVisited: initialSource !== 'shield',
          publicRecipient: requestedRecipient ?? '',
          publicAmount: requestedAmount,
          shieldProvider: initialShieldProvider,
          zcashVisited:
            initialPublicZcash ||
            (initialSource === 'shield' &&
              initialShieldProvider === 'zcash-shield' &&
              shieldedZcashAvailable),
          publicZcash: initialPublicZcash,
          zcashInitialFundingSource:
            initialZcashSource &&
            !getFundingSourceUnavailableReason(zcashKeySource, initialZcashSource)
              ? initialZcashSource
              : initialSource === 'shield' && initialShieldProvider === 'zcash-shield'
                ? 'shielded'
                : defaultZcashFundingSource,
          shieldEntry:
            initialSource === 'shield'
              ? {
                  assetId: initialShieldProvider === 'zcash-shield' ? zecAssetId : requestedAssetId,
                  networkId: requestedNetworkId,
                  recipient: requestedRecipient ?? '',
                  amount: requestedAmount,
                  provider: 'near-confidential'
                }
              : null
        }
  const shieldActive = currentSession.source === 'shield'
  const { t } = useTranslation()
  const initialShieldPicker =
    shieldActive &&
    requestedSourceMode === 'shield' &&
    !requestedAssetId &&
    !searchParams.has('provider')
  const sourcePicker: SendSourcePicker | null =
    sourcePickerState?.key === sendEntryKey
      ? sourcePickerState.value
      : initialShieldPicker
        ? { initial: true }
        : null
  const setSourcePicker = (value: SendSourcePicker | null) =>
    setSourcePickerState({ key: sendEntryKey, value })
  const zcashActive =
    ((shieldActive && currentSession.shieldProvider === 'zcash-shield') ||
      (!shieldActive && currentSession.publicZcash)) &&
    !sourcePicker
  const nearActive =
    shieldActive && currentSession.shieldProvider === 'near-confidential' && !sourcePicker
  const selectZcash = (source: FundingSource) => {
    if (!zcashEnabled || getFundingSourceUnavailableReason(zcashKeySource, source)) return
    const publicSource = source !== 'shielded'
    setAssetPickerOpen(false)
    setZcashFundingSelection(previous => ({
      key: sendEntryKey,
      source,
      revision: (previous?.revision ?? 0) + 1,
      resetDraft: publicSource && !shieldActive && !currentSession.publicZcash
    }))
    setDomainSession({
      ...currentSession,
      source: publicSource ? 'main' : 'shield',
      shieldProvider: 'zcash-shield',
      zcashVisited: true,
      publicVisited: currentSession.publicVisited || publicSource,
      publicZcash: currentSession.publicZcash || publicSource,
      zcashInitialFundingSource: currentSession.zcashVisited
        ? currentSession.zcashInitialFundingSource
        : source,
      shieldEntry: currentSession.shieldEntry ?? {
        assetId: zecAssetId,
        networkId: null,
        recipient: '',
        provider: 'near-confidential'
      }
    })
  }
  const [{ reviewing: shieldReviewing, busy: shieldBusy }, setShieldState] = useState({
    reviewing: false,
    busy: false
  })
  const handleShieldStateChange = useCallback(
    (next: { readonly reviewing: boolean; readonly busy: boolean }) => {
      setShieldState(previous =>
        previous.reviewing === next.reviewing && previous.busy === next.busy ? previous : next
      )
    },
    []
  )
  const [{ reviewing: zcashReviewing, busy: zcashBusy }, setZcashState] = useState({
    reviewing: false,
    busy: false
  })
  const handleZcashStateChange = useCallback(
    (next: { readonly reviewing: boolean; readonly busy: boolean }) => {
      setZcashState(previous =>
        previous.reviewing === next.reviewing && previous.busy === next.busy ? previous : next
      )
    },
    []
  )
  const handleNearSourceOptions = useCallback(
    (value: ShieldWithdrawSourcePickerState) => {
      setNearSourceOptions({ key: sendEntryKey, value })
    },
    [sendEntryKey]
  )
  const setSelection = (value: SendAsset | null) =>
    setSelectionSnapshot({ scopeKey, entryKey: location.key, requestedAssetId, value })
  const returnToEntry = originPath
    ? canReturnToOriginHistory
      ? goBack
      : () => navigate(originPath, { replace: true })
    : !entryScopeValid
      ? () => navigate(shieldActive ? '/?domain=shield' : '/', { replace: true })
      : goBack
  const modelScope = `${effectiveWalletId ?? ''}:${effectiveAccountId ?? ''}:${currentNetwork}`
  const retainedModel = useRef<{ scope: string; model: NonNullable<typeof model> } | null>(null)
  if (model && effectiveWalletId && effectiveAccountId) {
    retainedModel.current = { scope: modelScope, model }
  }
  const visibleModel =
    model ??
    ((loadStatus === 'loading' || contextChanging || accountCatalogLoading) &&
    retainedModel.current?.scope === modelScope
      ? retainedModel.current.model
      : null)
  const loadingSendAssets = accountLoading || loadStatus === 'loading'
  const sendAssetsError =
    !loadingSendAssets && !visibleModel && (loadStatus === 'error' || !effectiveAccount)
  const availableShieldProviders: ShieldProvider[] = [
    ...(confidentialEnabled ? (['near-confidential'] as const) : []),
    ...(shieldedZcashAvailable ? (['zcash-shield'] as const) : [])
  ]

  const load = useCallback(
    async (forceRefresh = false, refreshChainId?: string) => {
      await refresh(forceRefresh, refreshChainId ? { chainIds: [refreshChainId] } : {})
    },
    [refresh]
  )
  const retrySendAssets = async (chainId?: string) => {
    if (!storageV2Account && (!effectiveAccount || accountCatalogError)) {
      await refreshAccountCatalog()
    }
    await load(true, chainId)
  }

  useEffect(() => {
    setSelectionSnapshot(null)
    setSubmission(null)
    setAssetPickerState(null)
  }, [effectiveWalletId, effectiveAccountId, chainEndpointRuntimeKey])

  const incognito = getIncognito(storageV2Account, currentNetwork)
  const nearPrivateSource = searchParams.get('source') === 'incognito'
  const privateSource = nearPrivateSource || requestedSourceMode === 'private'
  const mainSendChainIds = useMemo(
    () =>
      new Set(
        storageV2Account?.networks.flatMap(({ chain }) =>
          getNetworkExecutionCapabilities(storageV2Account, chain.id, 'main', currentNetwork)
            .transaction
            ? [chain.id]
            : []
        )
      ),
    [storageV2Account, currentNetwork]
  )
  const assets = useMemo<readonly SendAsset[]>(() => {
    if (!visibleModel) return []
    const chainById = new Map(visibleModel.chains.map(chain => [chain.chain.id, chain]))
    return visibleModel.assets.flatMap(asset => {
      const chain = chainById.get(asset.asset.chainId)
      return chain &&
        isSelectableChainFamily(chain.chain.family, __ENABLED_CHAIN_FEATURE_FLAGS__) &&
        (chain.chain.family === 'evm' ||
          chain.chain.family === 'bitcoin' ||
          chain.chain.family === 'solana' ||
          chain.chain.family === 'near') &&
        (mainSendChainIds.has(chain.chain.id) ||
          (privateSource &&
            incognito.transactionNetworks.some(item => item.chain.id === chain.chain.id)))
        ? [{ asset, chain }]
        : []
    })
  }, [visibleModel, mainSendChainIds, privateSource, incognito])
  const selectedSnapshot =
    selectionSnapshot?.scopeKey === scopeKey &&
    selectionSnapshot.entryKey === location.key &&
    selectionSnapshot.requestedAssetId === requestedAssetId
      ? selectionSnapshot
      : null
  const selectedAssetId = selectedSnapshot
    ? (selectedSnapshot.value?.asset.asset.id ?? null)
    : requestedAssetId
  const selection = resolveSendAssetSelection(
    assets,
    selectedAssetId,
    selectedSnapshot?.value && mainSendChainIds.has(selectedSnapshot.value.chain.chain.id)
      ? selectedSnapshot.value
      : null
  )
  const retainedSelection = useRef<{
    scopeKey: string
    entryKey: string
    value: NonNullable<typeof selection>
  } | null>(null)
  if (selection) {
    retainedSelection.current = { scopeKey, entryKey: location.key, value: selection }
  }
  const formSelection =
    selection ??
    ((loadingSendAssets || contextChanging || accountCatalogLoading) &&
    retainedSelection.current?.scopeKey === scopeKey &&
    retainedSelection.current.entryKey === location.key
      ? retainedSelection.current.value
      : null)
  const zcashNetworkOption =
    zcashEnabled &&
    isSelectableChainFamily('zcash', __ENABLED_CHAIN_FEATURE_FLAGS__) &&
    publicZcashSource
      ? {
          chainId: getZcashChainId(currentNetwork),
          name: currentNetwork === 'mainnet' ? 'Zcash' : 'Zcash Testnet',
          icon: 'zcash',
          switchesAsset: true
        }
      : null
  const accountSendChains: readonly PublicSendNetworkChain[] = (
    storageV2Account?.networks ?? []
  ).map(({ chain }) => ({
    id: chain.id,
    family: chain.family,
    displayName: chain.displayName,
    transactionAvailable: mainSendChainIds.has(chain.id)
  }))
  const currentReturnedDraft =
    returnedDraft?.key === sendEntryKey &&
    returnedDraft.draft.sourceAssetId === formSelection?.asset.asset.id
      ? returnedDraft
      : null
  const returnDraft = currentReturnedDraft?.draft
  const onchainFormKey = `${sendEntryKey}:${formSelection?.asset.asset.id}:${currentReturnedDraft?.revision ?? 0}`
  const {
    publicSendRouteChains,
    destinationCandidates,
    destinationNetworks,
    zcashDestinationNetworks,
    requestDestinationCache
  } = usePublicSendDestinations({
    selection,
    currentNetwork,
    storageV2Account,
    shieldActive,
    assetPickerOpen,
    sendEntryKey,
    mainSendChainIds,
    accountSendChains,
    zcashNetworkOption,
    publicZcash: currentSession.publicZcash
  })
  const selectDestinationNetwork = async (
    destinationChainId: string,
    draft: Readonly<{ recipient: string; amount: string }>
  ) => {
    if (!selection || !effectiveWalletId || !effectiveAccountId) return
    const action = resolvePublicSendNetworkAction({
      destinationChainId,
      sourceChainId: selection.chain.chain.id,
      options: destinationNetworks,
      zcashChainId: zcashNetworkOption?.chainId ?? null,
      crossChainChainIds: destinationCandidates.map(item => item.chain.chain.id)
    })
    if (action === 'zcash') {
      openPublicZcash()
      return
    }
    if (action === 'native') {
      await selectNativePublicNetwork(destinationChainId)
      return
    }
    if (action !== 'cross-chain') return
    const sourceAssetId = selection.asset.asset.id
    const availability = readEvmSendDestinationSupport({
      sourceAssetId,
      destinationChainId,
      capabilities: crossChainCapabilities
    })
    if (availability.status === 'unavailable') return
    const destinationChain = publicSendRouteChains.find(
      network => network.chain.id === destinationChainId
    )
    startCrossChainSend({
      ...draft,
      recipient:
        destinationChain && destinationChain.chain.family !== selection.chain.chain.family
          ? ''
          : draft.recipient,
      sourceAssetId,
      destinationChainId,
      destinationAssetId: availability.destinationAssetId ?? null
    })
  }

  const startCrossChainSend = (draft: CrossChainSendDraft) => {
    if (currentNetwork !== 'mainnet' || !effectiveWalletId || !effectiveAccountId) return
    setAssetPickerOpen(false)
    setCrossChainSession({
      key: sendEntryKey,
      draft: { ...draft, walletId: effectiveWalletId, accountId: effectiveAccountId }
    })
  }

  const applyReturnedDraft = (draft: CrossChainSendDraft) => {
    setReturnedDraft(previous => ({
      key: sendEntryKey,
      draft,
      revision: (previous?.revision ?? 0) + 1
    }))
  }

  const openPublicZcash = () => {
    if (!zcashNetworkOption || !publicZcashSource) return
    setCrossChainSession(null)
    setSelection(null)
    selectZcash(publicZcashSource)
  }

  const selectAssetFromPublicZcash = (asset: SendAsset) => {
    const assetId = asset.asset.asset.id
    switchSource('main', assetId, '', undefined, '', asset)
    applyReturnedDraft({
      sourceAssetId: assetId,
      destinationAssetId: assetId,
      destinationChainId: asset.chain.chain.id,
      recipient: '',
      amount: ''
    })
  }

  const selectNativePublicNetwork = async (chainId: string) => {
    const network = storageV2Account?.networks.find(item => item.chain.id === chainId)
    const family = network?.chain.family
    if (
      !network ||
      (family !== 'evm' && family !== 'solana' && family !== 'near') ||
      !isSelectableChainFamily(family, __ENABLED_CHAIN_FEATURE_FLAGS__) ||
      !mainSendChainIds.has(network.chain.id)
    )
      return
    const isNativeAsset = (entry: SendAsset['asset']) =>
      entry.asset.chainId === chainId && entry.asset.kind === 'native'
    const applyNative = (asset: SendAsset) => {
      setCrossChainSession(null)
      selectAssetFromPublicZcash(asset)
    }
    const cached = assets.find(({ asset }) => isNativeAsset(asset))
    if (cached) {
      applyNative(cached)
      return
    }
    await refresh(false, { chainIds: [chainId] })
    const latest = await readLatest()
    if (!isPortfolioModelForScope(latest, effectiveWalletId, effectiveAccountId)) return
    const chain = latest?.chains.find(item => item.chain.id === chainId)
    const asset = chain?.assets.find(isNativeAsset)
    if (!asset || !chain) throw new Error('Unable to load the asset for this network.')
    applyNative({ asset, chain })
  }

  const selectReturnedSource = (
    asset: SendAsset | null,
    zcashSource: FundingSource = defaultZcashFundingSource
  ) => {
    const draft = currentAssetPicker?.draft
    if (!draft || !effectiveWalletId || !effectiveAccountId) {
      if (asset) {
        setSelection(asset)
        setAssetPickerOpen(false)
      } else {
        selectZcash(zcashSource)
      }
      return
    }
    if (
      !currentAssetPicker.resumeCrossChain &&
      asset?.chain.chain.family === 'near' &&
      asset.asset.asset.id === selection?.asset.asset.id &&
      asset.chain.chain.id === selection.chain.chain.id
    ) {
      setAssetPickerOpen(false)
      return
    }

    const sourceAssetId = asset?.asset.asset.id ?? ZEC_ZCASH_ASSET
    const requestedDestinationChainId = draft.destinationChainId
    const destinationSupport =
      asset && requestedDestinationChainId
        ? readEvmSendDestinationSupport({
            sourceAssetId,
            destinationChainId: requestedDestinationChainId,
            capabilities: crossChainCapabilities
          })
        : null
    const destinationChainId =
      destinationSupport?.status === 'unavailable'
        ? asset?.chain.chain.id
        : requestedDestinationChainId
    const routeChains = listPublicSendRouteChains(storageV2Account?.networks ?? [])
    const returnedDestinationCandidates =
      asset && currentNetwork === 'mainnet'
        ? getCrossChainSendDestinationCandidates({
            sourceChainId: asset.chain.chain.id,
            chains: routeChains,
            enabledChainIds: routeChains.map(network => network.chain.id),
            capabilities: crossChainCapabilities,
            enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
          })
        : []
    const destinationCandidate = returnedDestinationCandidates.find(
      item => item.chain.chain.id === destinationChainId
    )
    const destinationChain = destinationCandidate?.chain ?? null
    const group = asset ? getCrossChainSendAssetGroup(asset.asset.asset) : null
    const matchingDestinationAssetId =
      destinationChainId === requestedDestinationChainId &&
      destinationSupport?.status === 'available'
        ? destinationSupport.destinationAssetId
        : destinationChainId && group
          ? getCrossChainSendDestinationAssetId(destinationChainId, group)
          : null
    const validDestinationChain =
      currentNetwork === 'mainnet' &&
      asset &&
      destinationChainId &&
      storageV2Account?.networks.some(network => network.chain.id === asset.chain.chain.id) &&
      destinationCandidate
        ? destinationCandidate.chain
        : null
    const previousDestination = routeChains.find(
      network => network.chain.id === requestedDestinationChainId
    )
    const recipient =
      requestedDestinationChainId !== destinationChainId &&
      previousDestination?.chain.family !== destinationChain?.chain.family
        ? ''
        : (draft.recipient ?? requestedRecipient ?? '')
    const amount = draft?.amount ?? requestedAmount
    if (!asset) {
      selectZcash(zcashSource)
      return
    }
    setSelection(asset)
    setDomainSession({ ...currentSession, source: 'main', publicVisited: true, publicZcash: false })
    if (validDestinationChain && asset.chain.chain.id !== destinationChainId) {
      startCrossChainSend({
        sourceAssetId,
        destinationChainId: validDestinationChain.chain.id,
        destinationAssetId: matchingDestinationAssetId,
        recipient,
        amount
      })
      return
    }
    setAssetPickerOpen(false)
    applyReturnedDraft({
      sourceAssetId,
      destinationAssetId: sourceAssetId,
      destinationChainId: asset.chain.chain.id,
      recipient: previousDestination?.chain.family === asset.chain.chain.family ? recipient : '',
      amount
    })
  }

  const selectedChainId = selection?.chain.chain.id
  const intentTransfer =
    selection && privateIdentityPolicy(selection.chain.chain)?.transfer === 'intent'
  const canFundPrivate = incognito.transferNetworks.some(item => item.chain.id === selectedChainId)
  const canSpendPrivate =
    entryScopeValid &&
    !contextChanging &&
    incognito.transactionNetworks.some(item => item.chain.id === selectedChainId)
  const privateWithdraw =
    requestedSourceMode === 'private' &&
    !nearPrivateSource &&
    (searchParams.has('sourceMode') || !intentTransfer)
  const canWithdrawToShield =
    privateWithdraw &&
    canSpendPrivate &&
    selectedChainId !== undefined &&
    getShieldTransferChainIds(storageV2Account, currentNetwork === 'mainnet').includes(
      selectedChainId
    )
  useEffect(() => {
    if (!selection || !canWithdrawToShield) return
    replace(
      `/transfer?${new URLSearchParams({
        assetId: selection.asset.asset.id,
        from: 'private',
        to: 'shield',
        mode: 'private',
        intent: 'withdraw'
      })}`
    )
  }, [replace, canWithdrawToShield, selection])

  const leaveOnchainResult = useCallback(
    (activityPath: string | null, submitted: boolean) => {
      const graph = submission?.value.graph
      const recipient = graph?.root.intent?.recipient
      const sender = graph?.root.intent?.sender
      const chain = selection?.chain.chain
      const retryPath = selection
        ? `/send?${new URLSearchParams({ assetId: selection.asset.asset.id, sourceMode: 'main' })}`
        : '/send'
      setSubmission(null)
      if (!activityPath && canReturnToOriginHistory) goBack()
      else navigate(activityPath ?? originPath ?? (submitted ? '/' : retryPath), { replace: true })
      if (
        !submitted ||
        !recipient ||
        !chain ||
        (chain.family !== 'evm' && chain.family !== 'bitcoin') ||
        (chain.network.kind !== 'mainnet' && chain.network.kind !== 'testnet')
      ) {
        return
      }
      void offerSaveRecipient({
        chainId: chain.id,
        chainFamily: chain.family,
        network: chain.network.kind,
        networkName: chain.displayName,
        address: recipient.address,
        name: 'Recipient',
        selfTransfer:
          graph?.root.intent?.direction === 'self' ||
          (sender?.address.toLowerCase() === recipient.address.toLowerCase() &&
            sender.chainId === recipient.chainId)
      })
    },
    [canReturnToOriginHistory, goBack, navigate, originPath, selection, submission]
  )

  useEffect(() => {
    if (
      shieldActive ||
      currentSession.publicZcash ||
      !selectedAssetId ||
      !visibleModel ||
      appliedRequestedAssetRef.current === `${sendEntryKey}:${selectedAssetId}`
    ) {
      return
    }
    const requested = visibleModel.assets.find(asset => asset.asset.id === selectedAssetId)
    if (!requested) {
      if (loadStatus !== 'loading')
        appliedRequestedAssetRef.current = `${sendEntryKey}:${selectedAssetId}`
      return
    }
    const chain = visibleModel.chains.find(item => item.chain.id === requested.asset.chainId)
    appliedRequestedAssetRef.current = `${sendEntryKey}:${selectedAssetId}`
    if (chain?.chain.family === 'zcash') {
      const source = zecShieldEntry ? publicZcashSource : currentSession.zcashInitialFundingSource
      if (source) selectZcash(source)
    }
  }, [
    loadStatus,
    visibleModel,
    selectedAssetId,
    shieldActive,
    zecShieldEntry,
    publicZcashSource,
    currentSession.publicZcash,
    sendEntryKey
  ])

  const nearPicker = nearSourceOptions?.key === sendEntryKey ? nearSourceOptions.value : null
  const shieldPickerRows = useMemo((): readonly ShieldTokenPickerItem[] => {
    if (!sourcePicker) return []
    const confidential = confidentialEnabled ? (nearPicker?.items ?? []) : []
    return [
      ...(shieldedZcash
        ? [
            {
              ...getZcashTokenPickerChain(currentNetwork),
              key: 'zcash:shielded',
              assetId: zecAssetId,
              symbol: 'ZEC',
              nativeIconChain: 'zcash',
              zcashFundingSource: 'shielded' as const,
              decimals: ZEC_DECIMALS,
              displayBalance: shieldedZcash.available,
              priceUsd: zecPrice
            }
          ]
        : []),
      ...(zecShieldEntry ? selectZecSendAlternatives(confidential, zecAssetId) : confidential)
    ]
  }, [
    sourcePicker,
    zecShieldEntry,
    zecAssetId,
    shieldedZcash,
    currentNetwork,
    zecPrice,
    confidentialEnabled,
    nearPicker?.items
  ])

  const publicPrivateDraft =
    selection && !currentReturnedDraft && effectiveWalletId && effectiveAccountId
      ? parsePublicPrivateSendDraft(searchParams, {
          walletId: effectiveWalletId,
          accountId: effectiveAccountId,
          network: currentNetwork,
          assetId: selection.asset.asset.id
        })
      : null
  const preparingRequestedAsset = Boolean(
    !assetPickerOpen && requestedAssetId && !formSelection && loadingSendAssets
  )
  const showPublicAssetPicker =
    !shieldActive &&
    !sourcePicker &&
    (assetPickerOpen || (!formSelection && !currentSession.publicZcash && !preparingRequestedAsset))
  const assetSelectionProps = {
    accountScope: effectiveAccount,
    assets,
    zcashSources,
    zcashEnabled,
    zcashNetwork: currentNetwork,
    zecPrice,
    prices: assetPrices,
    loadingAdditional: loadingSendAssets,
    additionalError: sendAssetsError,
    onRetry: retrySendAssets
  }
  const dismissAssetPicker = () => {
    if (currentAssetPicker?.resumeCrossChain) {
      startCrossChainSend(currentAssetPicker.resumeCrossChain)
    } else if (selection || currentSession.publicZcash) {
      setAssetPickerOpen(false)
    } else {
      returnToEntry()
    }
  }
  const dismissSourcePicker = () => {
    if (sourcePicker?.initial) returnToEntry()
    else setSourcePicker(null)
  }
  const switchSource = (
    sourceMode: 'main' | 'shield',
    assetId: string | null,
    recipient: string,
    networkId?: string,
    amount = '',
    selectedAsset?: SendAsset
  ) => {
    setAssetPickerOpen(false)
    if (selectedAsset) setSelection(selectedAsset)
    else if (sourceMode === 'main' && assetId)
      setSelection(assets.find(item => item.asset.asset.id === assetId) ?? null)
    setDomainSession({
      ...currentSession,
      source: sourceMode,
      publicVisited: currentSession.publicVisited || sourceMode === 'main',
      publicZcash:
        sourceMode === 'main' && assetId && assetId !== ZEC_ZCASH_ASSET
          ? false
          : currentSession.publicZcash,
      shieldProvider:
        sourceMode === 'shield' && currentSession.source === 'main'
          ? (availableShieldProviders[0] ?? currentSession.shieldProvider)
          : currentSession.shieldProvider,
      publicRecipient:
        sourceMode === 'main' && !currentSession.publicVisited
          ? recipient
          : currentSession.publicRecipient,
      publicAmount:
        sourceMode === 'main' && !currentSession.publicVisited
          ? amount
          : currentSession.publicAmount,
      shieldEntry:
        currentSession.shieldEntry ??
        (sourceMode === 'shield'
          ? {
              assetId,
              recipient,
              amount,
              networkId: networkId ?? null,
              provider: 'near-confidential'
            }
          : null)
    })
  }
  const switchMode = (mode: 'public' | 'private' | 'shield') => {
    if (mode === 'private' || (mode === 'shield') === shieldActive) return
    if (mode === 'shield') {
      if ((zcashActive || !confidentialEnabled) && shieldedZcashAvailable) {
        selectZcash('shielded')
      } else if (selection?.chain.chain.family === 'evm' && !currentSession.publicZcash) {
        requestShieldMode(value => value + 1)
      } else {
        switchSource('shield', selection?.asset.asset.id ?? null, '', undefined, '')
      }
    } else if (zcashActive && publicZcashSource) {
      selectZcash(publicZcashSource)
    } else if (nearActive) {
      requestPublicMode(value => value + 1)
    } else if (zcashActive) {
      setDomainSession({
        ...currentSession,
        source: 'main',
        publicVisited: true,
        publicZcash: false
      })
    } else {
      switchSource('main', null, '', undefined, '')
    }
  }
  const hardwareWalletTab = needsHardwareWalletTab(
    usesWalletSigning(storageV2Account?.walletSource)
  )
  const showOnchainResult = Boolean(
    submission && formSelection && submission.family === formSelection.chain.chain.family
  )
  const showPrivateWithdraw = Boolean(
    privateWithdraw || (nearPrivateSource && (!canSpendPrivate || !intentTransfer))
  )
  const handleCrossChainReturn = (
    draft: CrossChainSendDraft,
    action: 'network' | 'asset' | 'shield'
  ) => {
    setCrossChainSession(null)
    applyReturnedDraft(draft)
    if (action === 'asset') {
      setAssetPickerState({ key: sendEntryKey, open: true, draft, resumeCrossChain: draft })
    } else if (action === 'shield') {
      const asset = assets.find(item => item.asset.asset.id === draft.sourceAssetId)
      switchSource(
        'shield',
        draft.sourceAssetId,
        draft.recipient,
        draft.destinationChainId,
        draft.amount,
        asset
      )
    }
  }

  return {
    t,
    searchParams,
    hardwareWalletTab,
    showOnchainResult,
    showPrivateWithdraw,
    submission,
    formSelection,
    leaveOnchainResult,
    returnToEntry,
    loadingSendAssets,
    canWithdrawToShield,
    activeCrossChainSend,
    originPath,
    zcashNetworkOption,
    openPublicZcash,
    handleCrossChainReturn,
    shell: {
      t,
      nearActive,
      shieldReviewing,
      zcashActive,
      zcashReviewing,
      shieldActive,
      availableShieldProviders,
      switchMode,
      shieldBusy,
      zcashBusy,
      returnToEntry,
      sourcePicker,
      dismissSourcePicker,
      sendEntryKey,
      shieldPickerRows,
      zecShieldEntry,
      nearPicker,
      currentSession,
      selectZcash,
      setDomainSession,
      preferenceScope,
      zecAssetId,
      setSourcePicker,
      loadingSendAssets,
      assets,
      visibleModel,
      handleShieldStateChange,
      publicModeRequest,
      switchSource,
      startCrossChainSend,
      effectiveWalletId,
      effectiveAccountId,
      handleNearSourceOptions,
      confidentialEnabled,
      zcashFundingSelection,
      handleZcashStateChange,
      zcashNetworkOption,
      zcashDestinationNetworks,
      selectNativePublicNetwork,
      assetSelectionProps,
      selectAssetFromPublicZcash,
      accountLoading,
      contextChanging,
      requestedZcashProvider,
      formSelection,
      assetPickerOpen,
      formCatalogAccount,
      accountCatalog,
      setAssetPickerState,
      shieldModeRequest,
      requestDestinationCache,
      destinationNetworks,
      selectDestinationNetwork,
      assetPrices,
      canFundPrivate,
      navigate,
      returnDraft,
      publicPrivateDraft,
      setSubmission,
      accountCatalogLoading,
      refreshAccountCatalog,
      currentReturnedDraft,
      onchainFormKey,
      entryScopeValid,
      requestedAssetId,
      requestedSourceMode,
      searchParamsMode: searchParams.get('mode'),
      showPublicAssetPicker,
      dismissAssetPicker,
      selectReturnedSource,
      preparingRequestedAsset
    }
  }
}
