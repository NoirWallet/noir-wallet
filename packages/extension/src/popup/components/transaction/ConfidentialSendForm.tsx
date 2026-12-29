import { useTranslation } from '@/i18n'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PortfolioReadModel, PortfolioAssetView } from '@/core/portfolio'
import { resolveEvmChainIconAlias } from '@/config/icons'
import type { IntentsManagedAsset } from '@/core/services/intents-managed-assets'
import {
  CONFIDENTIAL_SESSION_REQUIRED_ERROR,
  type ConfidentialFundingReview
} from '@/core/services/confidential-funding'
import {
  formatBaseUnitAmount,
  formatBaseUnitDecimalAmount,
  formatSendFiatValue,
  isAmountDraft
} from '@/lib/number-format'
import { classifyError } from '@/lib/errors'
import { signingFailureMessage } from '@/popup/services/signing-error'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { formatShieldSymbol, formatSymbol } from '@/lib/format'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useConfidentialFundingPreview } from '@/popup/hooks/useConfidentialFundingPreview'
import { areEvmFeeSelectionsEqual, type EvmFeeSelection } from '@/infrastructure/chains/evm'
import { useQuoteReview, useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'
import { useShieldBalances } from '@/popup/hooks/useShieldBalances'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { findAssetPrice } from '@/core/prices'
import { canAuthorizeNearConfidentialShield } from '@/popup/services/shield-login'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import { useNavigate } from '@/popup/provider/Router'
import { useSwapPreferences } from '@/store/swap-store'
import { BALANCE_TRANSFER_AMOUNT_MAX_LENGTH } from '@/popup/services/balance-transfer-draft'
import { SendFormView, SendFormActions } from '@/popup/components/transaction/SendInputCards'
import { ConfidentialRouteDetails } from '@/popup/components/transaction/ConfidentialRouteDetails'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import {
  ConfidentialFeeCoverage,
  type ConfidentialFeeCoverageMode
} from '@/popup/components/transaction/ConfidentialFeeCoverage'
import { ChainSelector, type ChainSelectorOption } from '@/popup/components/common/ChainSelector'
import { SHIELD_PROVIDERS } from '@/popup/components/portfolio/shield-providers'
import type { ShieldTokenPickerItem } from '@/popup/services/shield-transfer'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { sortTokenSelectorNetworks } from '@/popup/services/token-selector-chain-order'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import {
  TransactionReviewExchangeSummary,
  TransactionReviewView
} from '@/popup/components/transaction/TransactionReviewView'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import { openConfidentialActivity } from '@/popup/components/transaction/ConfidentialActivitySheet'
import {
  TransactionNotice,
  type TransactionNoticeContent
} from '@/popup/components/transaction/TransactionNotice'
import { ShieldHardwareTabNotice } from '@/popup/components/transaction/ShieldHardwareTabNotice'
import { needsShieldHardwareTab } from '@/popup/services/shield-hardware-tab'
import { usesWalletSigning, runWalletConfirm } from '@/popup/services/wallet-signing'
import { buildShieldActionPath } from '@/popup/services/shield-action-selection'
import {
  getSwapQuoteNotice,
  getSwapQuoteFailureMessage,
  NO_SWAP_ROUTE_NOTICE
} from '@/popup/services/swap-quote-error-message'
import {
  NearAccessKeyUnavailableNotice,
  useNearAccessKeyUnavailableNotice
} from '@/popup/components/transaction/NearAccessKeyUnavailableNotice'
import { isNearAccessKeyUnavailableMessage } from '@/popup/services/near-access-key-unavailable'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/popup/components/ui/dialog'
import {
  clusterNetworkFeeDetails,
  confidentialFundingClient,
  previewClusterFeeTier,
  previewClusterNetworkFeeTiers,
  type PrepareConfidentialFundingRequest
} from '@/popup/services/confidential-funding-client'
import { resolveManagedIntentsCatalog } from '@/popup/services/intents-asset-manager-client'
import { swapTokenCatalogClient } from '@/popup/services/swap-token-catalog-client'
import {
  buildExternalShieldWithdrawRequest,
  canOpenShieldActivity,
  isUnsignedShieldTerminal,
  matchesExternalShieldWithdrawReview,
  listShieldFundingAssets,
  createShieldSendRoutes,
  estimateShieldSendRouteFee,
  isShieldWithdrawRecipient,
  shieldPortfolioBalances,
  shieldFundingAvailableRaw,
  shieldFundingSources,
  selectDefaultShieldWithdrawSource,
  resolveShieldManagedAsset,
  type ShieldFundingAsset
} from '@/popup/services/shield-transfer'
import { resolvePrivateBalanceTransferAmount } from '@/popup/services/private-balance-transfer'
import { estimateConfidentialSendTime } from '@/popup/services/send-time-estimate'
import {
  insufficientBalanceLabel,
  localizedQuoteAction,
  quoteAcceptanceLabelFor
} from '@/popup/components/swap/swap-copy'
import { confidentialQuoteTerms } from '@/popup/services/quote-review'
import {
  createGasStationPreview,
  NetworkFee,
  gasStationSubmissionCopy,
  resolveFormGasPayerBalanceNotice,
  useGasStationFormFeeBalance,
  useGasStationPayment,
  useGasStationSupport,
  nearGasStationReviewDraft,
  nearGasStationPreviewFundingAmount
} from '@/popup/pages/gas-station/gas-panel'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { getTransferDomainBalanceRaw } from '@/popup/services/private-balance-transfer'

function withdrawChainIconAlias(chain: ShieldFundingAsset['chain']['chain']): string {
  return chain.family === 'evm'
    ? resolveEvmChainIconAlias(chain.id)
    : resolveChainIconAlias(chain.family, chain.displayName)
}

export interface ShieldWithdrawEntry {
  readonly assetId: string | null
  readonly networkId: string | null
  readonly recipient: string
  readonly amount?: string
  readonly provider: string | null
}

export interface ShieldWithdrawSourcePickerState {
  readonly items: readonly ShieldTokenPickerItem[]
  readonly selectedAssetId?: string
  readonly balancesHidden: boolean
  readonly onSelect: (assetId: string) => void
}

export function ConfidentialSendForm({
  active,
  entry,
  onStateChange,
  model,
  initialAsset,
  onSelectPublic,
  onOpenSourcePicker,
  onSourcePickerState,
  publicModeRequest = 0,
  sourceSelectorActive = false
}: {
  readonly active: boolean
  readonly entry: Readonly<ShieldWithdrawEntry>
  readonly onStateChange: (state: { readonly reviewing: boolean; readonly busy: boolean }) => void
  readonly model: PortfolioReadModel | null
  readonly initialAsset: PortfolioAssetView | null
  readonly onSelectPublic: (
    assetId: string | null,
    recipient: string,
    amount: string,
    destinationAssetId: string | null
  ) => void
  readonly onOpenSourcePicker: () => void
  readonly onSourcePickerState?: (state: ShieldWithdrawSourcePickerState) => void
  readonly publicModeRequest?: number
  readonly sourceSelectorActive?: boolean
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const providerIsNear = entry.provider === null || entry.provider === 'near-confidential'
  const handledPublicModeRequest = useRef(publicModeRequest)
  const routeAssetId = entry.assetId ?? ''
  const routeNetworkId = entry.networkId
  const routeRecipient = entry.recipient
  const routeAmount = entry.amount ?? ''
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const { activeAccount } = useActiveAccountNetworks()
  const account = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const nearMessageKey = useNearMessageKeyFacts(activeAccount)
  const canManageNear =
    providerIsNear &&
    canAuthorizeNearConfidentialShield(activeAccount, network === 'mainnet', nearMessageKey)
  const scopeKey = `${network}:${account?.walletId ?? ''}:${account?.accountId ?? ''}`
  const latestScope = useRef(scopeKey)
  latestScope.current = scopeKey
  const entryKey = JSON.stringify([
    routeAssetId,
    routeNetworkId,
    routeRecipient,
    routeAmount,
    entry.provider
  ])
  const latestEntry = useRef(entryKey)
  latestEntry.current = entryKey
  const activeRef = useRef(active)
  activeRef.current = active
  const formRef = useRef<HTMLDivElement>(null)
  const mounted = useRef(false)
  const [catalogTokens, setCatalogTokens] = useState(swapTokenCatalogClient.getCachedTokens)
  const [managedAssets, setManagedAssets] = useState<readonly IntentsManagedAsset[]>(() =>
    resolveManagedIntentsCatalog(swapTokenCatalogClient.getCachedTokens())
  )
  const [catalogSettled, setCatalogSettled] = useState(false)
  const [routeSelection, setRouteSelection] = useState({
    sourceId: routeAssetId,
    destinationNetworkId: routeNetworkId,
    awaitingCatalog: false
  })
  const { sourceId, destinationNetworkId, awaitingCatalog } = routeSelection
  const [amountDraft, setAmount] = useState(routeAmount)
  const [recipient, setRecipient] = useState(routeRecipient)
  const [recipientPickerOpen, setRecipientPickerOpen] = useState(false)
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false)
  const [feeCoverage, setFeeCoverage] = useState<ConfidentialFeeCoverageMode>('cover')
  const [evmMoveFee, setEvmMoveFee] = useState<EvmFeeSelection>({
    kind: 'tier',
    tier: 'standard'
  })
  const [displayFeeSelection, setDisplayFeeSelection] = useState<EvmFeeSelection>({
    kind: 'tier',
    tier: 'standard'
  })
  const slippage = useSwapPreferences(state => state.slippage)
  const [prepared, setPrepared] = useState<Readonly<{
    review: ConfidentialFundingReview
    request: PrepareConfidentialFundingRequest
    source: ShieldFundingAsset
    destination: ShieldFundingAsset
    amount: string
    sourcePriceUsd: string | undefined
  }> | null>(null)
  const [stationDraft, setStationDraft] = useState<Readonly<{
    request: PrepareConfidentialFundingRequest
    source: ShieldFundingAsset
    destination: ShieldFundingAsset
    amount: string
    sourcePriceUsd: string | undefined
    preview: {
      amountOutRaw: string
      minimumOutputRaw: string
      expiresAt: number
      appFeeBps?: number
      timeEstimateSeconds?: number
    }
    sourceNetworkFee: {
      raw: string
      symbol: string
      decimals: number
      gasLimit?: string
      maxFeePerGasWei?: string | null
      maxPriorityFeePerGasWei?: string | null
      gasPriceWei?: string | null
      transactionType?: 'legacy' | 'eip1559'
      l1FeeWei?: string
      storageReserveRaw?: string
      attachedDepositsRaw?: string
    }
  }> | null>(null)
  const quoteReview = useQuoteReview()
  const preparedRef = useRef(prepared)
  preparedRef.current = prepared
  const [previewGeneration, setPreviewGeneration] = useState(0)
  const [recoveryPending, setRecoveryPending] = useState(false)
  const [refreshingReview, setRefreshingReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const draftKey = JSON.stringify([
    scopeKey,
    sourceId,
    destinationNetworkId,
    recipient,
    amountDraft,
    slippage,
    feeCoverage,
    evmMoveFee,
    entry.provider
  ])
  const latestDraftKey = useRef(draftKey)
  latestDraftKey.current = draftKey
  const confirmationAttempt = useRef<string | null>(null)
  const cancelledPlanId = useRef<string | null>(null)
  const reviewRequestId = useRef(0)
  const hardware = activeAccount?.walletSource.kind === 'hardware'
  const {
    spendableBalances,
    loading: loadingBalances,
    connecting,
    errorCode: balanceErrorCode,
    error: balanceErrorMessage,
    needsHardwareAuthorization,
    refreshBalances: loadBalances
  } = useShieldBalances({
    hardware,
    active,
    enabled: canManageNear,
    scope: account ? { network, keyDomainId: account.walletId, accountId: account.accountId } : null
  })

  useLayoutEffect(() => {
    onStateChange({ reviewing: active && Boolean(prepared || stationDraft), busy: active && busy })
  }, [active, prepared, stationDraft, busy, onStateChange])

  useLayoutEffect(() => () => onStateChange({ reviewing: false, busy: false }), [onStateChange])

  useLayoutEffect(() => {
    if (active || !formRef.current?.contains(document.activeElement)) return
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }, [active])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      const pending = preparedRef.current
      if (pending && confirmationAttempt.current !== pending.review.planId)
        void confidentialFundingClient.cancel(pending.review.planId).catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (active && !providerIsNear) navigate('/?domain=shield', { replace: true })
  }, [active, providerIsNear, navigate])

  useEffect(() => {
    if (!active) {
      setRecipientPickerOpen(false)
      setNetworkPickerOpen(false)
      setRecoveryPending(false)
    }
  }, [active])

  useEffect(() => {
    if (!active && prepared && confirmationAttempt.current) setUncertain(true)
  }, [active, prepared])

  useEffect(() => {
    reviewRequestId.current += 1
    const pending = preparedRef.current
    if (pending && confirmationAttempt.current !== pending.review.planId)
      void confidentialFundingClient.cancel(pending.review.planId).catch(() => {})
    preparedRef.current = null
    quoteReview.reset()
    cancelledPlanId.current = null
    setRouteSelection({
      sourceId: routeAssetId,
      destinationNetworkId: routeNetworkId,
      awaitingCatalog: false
    })
    setAmount(routeAmount)
    setRecipient(routeRecipient)
    setRecipientPickerOpen(false)
    setNetworkPickerOpen(false)
    setPrepared(null)
    setRecoveryPending(false)
    setRefreshingReview(false)
    setBusy(false)
    setUncertain(false)
    setError(null)
    confirmationAttempt.current = null
  }, [scopeKey, routeAssetId, routeNetworkId, routeRecipient, routeAmount, entry.provider])

  useEffect(() => {
    setError(null)
    setRecoveryPending(false)
  }, [draftKey])

  useEffect(() => {
    if (!active && !sourceSelectorActive) return
    let current = true
    setCatalogSettled(false)
    const load = async () => {
      try {
        const cached = await swapTokenCatalogClient.readCached()
        if (!current) return
        if (cached.length > 0 && catalogTokens.length === 0) {
          setCatalogTokens(cached)
          setManagedAssets(resolveManagedIntentsCatalog(cached))
        }
        if (
          !sourceSelectorActive &&
          !routeAssetId &&
          (cached.length > 0 || catalogTokens.length > 0)
        )
          return
        const refreshed = await swapTokenCatalogClient.refresh()
        if (current && refreshed.length) {
          setCatalogTokens(refreshed)
          setManagedAssets(resolveManagedIntentsCatalog(refreshed))
        }
      } catch {
        // Cached portfolio remains visible while the token catalog is unavailable.
      } finally {
        if (current) setCatalogSettled(true)
      }
    }
    void load()
    return () => {
      current = false
    }
  }, [active, sourceSelectorActive, network, routeAssetId])

  const options = useMemo(
    () =>
      listShieldFundingAssets(model, managedAssets, catalogTokens, network, { swapCatalog: true }),
    [model, managedAssets, catalogTokens, network]
  )
  const portfolioBalances = useMemo(() => shieldPortfolioBalances(model, 'spendableRaw'), [model])
  const displayBalances = spendableBalances ?? portfolioBalances
  const fundedSources = useMemo(
    () => shieldFundingSources(options, displayBalances),
    [options, displayBalances]
  )
  const pickerPrices = useAssetPrices(network, active || sourceSelectorActive)
  const sources = useMemo(() => {
    const fundedAssetIds = new Set(fundedSources.map(item => item.asset.asset.id))
    return [...fundedSources, ...options.filter(item => !fundedAssetIds.has(item.asset.asset.id))]
  }, [fundedSources, options])
  const sourcePickerItems = useMemo(() => {
    if (!sourceSelectorActive) return []
    return sources.map(item => ({
      key: item.asset.asset.id,
      assetId: item.asset.asset.id,
      contractAddress:
        item.asset.asset.namespace === 'erc20' ? item.asset.asset.reference : undefined,
      symbol: item.asset.metadata.symbol,
      iconUrl: item.asset.metadata.iconUrl,
      chainName: item.chain.chain.displayName,
      subtitle: SHIELD_PROVIDERS['near-confidential'].name,
      chainId: item.chain.chain.id,
      badgeBlockchain: resolveChainIconAlias(
        item.chain.chain.family,
        item.chain.chain.displayName,
        item.chain.chain.id
      ),
      nativeIconChain: item.asset.metadata.symbol.toUpperCase() === 'ZEC' ? 'zcash' : undefined,
      availableRaw: shieldFundingAvailableRaw(item, displayBalances),
      decimals: item.asset.metadata.decimals,
      priceUsd: findAssetPrice(pickerPrices, item.asset.asset.id)?.priceUsd
    }))
  }, [sourceSelectorActive, displayBalances, pickerPrices, sources])
  const routedPublicAsset = model?.assets.find(item => item.asset.id === sourceId)
  const routedManaged = routedPublicAsset
    ? resolveShieldManagedAsset(routedPublicAsset, managedAssets, catalogTokens, network)
    : null
  const source = sourceId
    ? (sources.find(item => item.asset.asset.id === sourceId) ??
      sources.find(item => item.managed.protocolAssetId === routedManaged?.protocolAssetId) ??
      null)
    : selectDefaultShieldWithdrawSource(options, displayBalances, pickerPrices, network)
  const selectedSourceAssetId = source?.asset.asset.id
  const decimals = source?.asset.metadata.decimals
  const amount = isAmountDraft(amountDraft, decimals, BALANCE_TRANSFER_AMOUNT_MAX_LENGTH)
    ? amountDraft
    : ''
  const routes = useMemo(() => createShieldSendRoutes(options, network), [options, network])
  const selectedDestinationNetworkId = destinationNetworkId ?? source?.chain.chain.id ?? null
  const destination = routes.getDestination(source, selectedDestinationNetworkId)
  const destinationNetwork = destination?.chain.chain
  const applyRouteSelection = useCallback(
    (nextSourceId: string, nextNetworkId: string | null, waitForCatalog = false) => {
      const networkChanged = nextNetworkId !== selectedDestinationNetworkId
      if (networkChanged) setRecipient('')
      if (networkChanged || nextSourceId !== selectedSourceAssetId) setAmount('')
      setRouteSelection({
        sourceId: nextSourceId,
        destinationNetworkId: nextNetworkId,
        awaitingCatalog: waitForCatalog
      })
    },
    [selectedDestinationNetworkId, selectedSourceAssetId]
  )
  const selectSource = useCallback(
    (assetId: string) => {
      const nextSource = sources.find(item => item.asset.asset.id === assetId)
      if (!nextSource || assetId === selectedSourceAssetId) return
      const keepsNetwork = Boolean(routes.getDestination(nextSource, selectedDestinationNetworkId))
      const waitForCatalog =
        !keepsNetwork && !catalogSettled && Boolean(selectedDestinationNetworkId)
      applyRouteSelection(
        assetId,
        keepsNetwork || waitForCatalog ? selectedDestinationNetworkId : nextSource.chain.chain.id,
        waitForCatalog
      )
    },
    [
      sources,
      selectedSourceAssetId,
      routes,
      selectedDestinationNetworkId,
      catalogSettled,
      applyRouteSelection
    ]
  )
  useEffect(() => {
    if (!sourceSelectorActive || !onSourcePickerState) return
    onSourcePickerState({
      items: sourcePickerItems,
      selectedAssetId: selectedSourceAssetId,
      balancesHidden,
      onSelect: selectSource
    })
  }, [
    sourceSelectorActive,
    onSourcePickerState,
    sourcePickerItems,
    selectedSourceAssetId,
    balancesHidden,
    selectSource
  ])
  const keepSelectedSource = () => {
    if (!sourceId && selectedSourceAssetId)
      setRouteSelection(selection => ({ ...selection, sourceId: selectedSourceAssetId }))
  }
  const networkOptions: ChainSelectorOption[] = useMemo(() => {
    if (!networkPickerOpen) return []
    const chains = new Map<string, ShieldFundingAsset['chain']['chain']>()
    for (const item of activeAccount?.networks ?? model?.chains ?? []) {
      chains.set(item.chain.id, item.chain)
    }
    for (const chain of routes.networks) chains.set(chain.id, chain)
    return sortTokenSelectorNetworks(
      [...chains.values()].map(chain => {
        const supported = Boolean(source && routes.getDestination(source, chain.id))
        const routeFamily =
          chain.family === 'evm' || chain.family === 'zcash' || chain.family === 'near'
        const checkingRoute = !supported && !catalogSettled && routeFamily
        return {
          id: chain.id,
          name: chain.displayName,
          icon: withdrawChainIconAlias(chain),
          disabled: !supported,
          priority: supported ? 0 : checkingRoute ? 1 : 2,
          note:
            supported || checkingRoute
              ? undefined
              : routeFamily
                ? t('send.noRoute')
                : t('send.noShieldSend')
        }
      }),
      option => option
    )
  }, [networkPickerOpen, activeAccount, model?.chains, routes, catalogSettled, source, t])
  useEffect(() => {
    if (!catalogSettled || !awaitingCatalog || !source) return
    applyRouteSelection(source.asset.asset.id, destination?.chain.chain.id ?? source.chain.chain.id)
  }, [catalogSettled, awaitingCatalog, source, destination, applyRouteSelection])
  const availableRaw = shieldFundingAvailableRaw(source, displayBalances)
  const maximum = useMaximumSelection({
    scope: JSON.stringify([scopeKey, entryKey, selectedSourceAssetId]),
    reserve: source
      ? {
          availableRaw: spendableBalances ? availableRaw : null,
          decimals: source.asset.metadata.decimals,
          payFeeFromAsset: false
        }
      : undefined,
    amount,
    onAmountChange: amount => {
      keepSelectedSource()
      setAmount(amount)
    }
  })
  const displayedAsset = source?.asset ?? initialAsset
  const amountState =
    source && displayBalances
      ? resolvePrivateBalanceTransferAmount({
          amount,
          decimals: source.asset.metadata.decimals,
          availableRaw,
          symbol: source.asset.metadata.symbol
        })
      : null
  const feeCoverageAmount =
    amountState?.amountRaw && source
      ? formatBaseUnitDecimalAmount(amountState.amountRaw, source.asset.metadata.decimals)
      : null
  const feeCoverageSymbol = displayedAsset
    ? formatShieldSymbol(displayedAsset.metadata.symbol)
    : null
  const recipientValid = isShieldWithdrawRecipient(recipient.trim(), destination, network)
  const recipientError =
    recipient && destination && !recipientValid
      ? destinationNetwork?.family === 'near'
        ? t('transaction.invalidNearAccount')
        : t('send.validAddress', {
            network: destinationNetwork?.family === 'zcash' ? 'Zcash' : 'EVM'
          })
      : null
  useEffect(() => {
    if (handledPublicModeRequest.current === publicModeRequest) return
    handledPublicModeRequest.current = publicModeRequest
    if (!active || busy || prepared) return
    const publicAssetId = [source?.asset, destination?.asset, initialAsset]
      .map(asset => asset?.asset.id)
      .find(id => model?.assets.some(item => item.asset.id === id))
    onSelectPublic(
      publicAssetId ?? null,
      recipientValid ? recipient : '',
      amount,
      destination?.asset.asset.id ?? null
    )
  }, [
    publicModeRequest,
    active,
    busy,
    prepared,
    source,
    destination,
    initialAsset,
    model,
    onSelectPublic,
    recipientValid,
    recipient,
    amount
  ])
  const previewAmountRaw = amountState?.amountRaw
  const previewRequest = useMemo(() => {
    if (
      !account ||
      !canManageNear ||
      !source ||
      !destination ||
      !previewAmountRaw ||
      !recipientValid
    )
      return null
    return buildExternalShieldWithdrawRequest({
      network,
      keyDomainId: account.walletId,
      accountId: account.accountId,
      amountRaw: previewAmountRaw,
      recipient: recipient.trim(),
      source,
      destination,
      slippageBps: Math.round(slippage * 100),
      swapType: feeCoverage === 'cover' ? 'EXACT_OUTPUT' : 'EXACT_INPUT'
    })
  }, [
    network,
    account?.walletId,
    account?.accountId,
    canManageNear,
    source,
    destination,
    previewAmountRaw,
    slippage,
    recipient,
    recipientValid,
    feeCoverage
  ])
  const {
    preview,
    loading: previewLoading,
    error: previewError,
    retry: retryPreview
  } = useConfidentialFundingPreview(
    active ? previewRequest : null,
    `${scopeKey}:${previewGeneration}`
  )
  const needsBalanceRefresh = previewError === CONFIDENTIAL_SESSION_REQUIRED_ERROR
  const connectShieldRequired =
    hardware &&
    (needsHardwareAuthorization ||
      error === CONFIDENTIAL_SESSION_REQUIRED_ERROR ||
      needsBalanceRefresh)
  const previewNotice = getSwapQuoteNotice(previewError, t)
  const errorNotice = getSwapQuoteNotice(error, t)
  const actionKeyNotice = useNearAccessKeyUnavailableNotice(error)
  const previewKeyNotice = useNearAccessKeyUnavailableNotice(previewError)
  const balanceKeyNotice = useNearAccessKeyUnavailableNotice(
    balanceErrorCode === 'access_key_unavailable' ? balanceErrorMessage : null
  )
  const previewInputRaw =
    previewRequest?.swapType === 'EXACT_OUTPUT' && preview?.amountInRaw
      ? preview.amountInRaw
      : previewRequest?.source.amountRaw
  const previewFee =
    source &&
    destination &&
    previewRequest &&
    preview &&
    previewInputRaw &&
    preview.expiresAt > Date.now()
      ? estimateShieldSendRouteFee(source, destination, previewInputRaw, preview.amountOutRaw)
      : null
  const coverInputExceedsBalance = Boolean(
    feeCoverage === 'cover' &&
    displayBalances &&
    preview?.amountInRaw &&
    BigInt(preview.amountInRaw) > BigInt(availableRaw)
  )
  const deductedReceiveAmount =
    feeCoverage === 'deduct' && preview?.amountOutRaw && destination
      ? formatBaseUnitDecimalAmount(preview.amountOutRaw, destination.asset.metadata.decimals)
      : null

  const scopeStillCurrent = () => {
    const wallet = useWalletStore.getState()
    return (
      activeRef.current &&
      mounted.current &&
      latestScope.current === scopeKey &&
      latestEntry.current === entryKey &&
      wallet.currentWalletId === currentWalletId &&
      wallet.currentAccountId === currentAccountId &&
      wallet.currentNetwork === network
    )
  }
  const openActivity = (transactionId: string) => {
    if (!scopeStillCurrent() || !account) return
    preparedRef.current = null
    setPrepared(null)
    quoteReview.reset()
    setAmount('')
    setUncertain(false)
    setError(null)
    void openConfidentialActivity(
      {
        network,
        keyDomainId: account.walletId,
        accountId: account.accountId,
        transactionId
      },
      () => {
        if (activeRef.current)
          navigate(
            `/?domain=shield&tab=activity&transactionId=${encodeURIComponent(transactionId)}`
          )
      },
      prepared
        ? {
            operation: 'send',
            perspective: {
              viewedDomain: 'shield',
              shieldProvider: 'near-confidential'
            },
            amount: prepared.amount,
            symbol: formatShieldSymbol(prepared.source.asset.metadata.symbol),
            from: 'Shield · NEAR Confidential',
            recipient: prepared.review.destinationAddress,
            network: prepared.destination.chain.chain.displayName
          }
        : undefined
    )
  }
  const retryingBalance = connecting || recoveryPending
  const refreshBalances = async () => {
    if (!account || !canManageNear || retryingBalance || !scopeStillCurrent()) return
    const requestedDraftKey = draftKey
    setRecoveryPending(true)
    try {
      const refreshed = await loadBalances(connectShieldRequired || !hardware)
      if (!scopeStillCurrent() || latestDraftKey.current !== requestedDraftKey) return
      if (refreshed) {
        setPreviewGeneration(value => value + 1)
        setError(null)
      }
    } catch {
      if (scopeStillCurrent() && latestDraftKey.current === requestedDraftKey)
        setError(t('send.shieldLoadFailed'))
    } finally {
      if (scopeStillCurrent() && latestDraftKey.current === requestedDraftKey)
        setRecoveryPending(false)
    }
  }
  const gasStationSupported = useGasStationSupport({
    chainId: source?.chain.chain.id,
    family: source?.chain.chain.family,
    sourceDomain: previewRequest?.sourceDomain ?? 'shield'
  })
  const nativeFeeAsset = source
    ? (model?.assets.find(
        asset => asset.asset.chainId === source.chain.chain.id && asset.asset.kind === 'native'
      ) ?? null)
    : null
  const sourceFeeSelectable = source?.chain.chain.family === 'evm'
  const fundingRequest = previewRequest
    ? {
        ...previewRequest,
        ...(sourceFeeSelectable || gasStationSupported ? { feeSelection: evmMoveFee } : {}),
        ...(gasStationSupported ? { stationPaysGas: true } : {})
      }
    : previewRequest
  const reviewNetworkFee =
    stationDraft?.sourceNetworkFee ?? prepared?.review.sourceNetworkFee ?? null
  const displayedNetworkFee =
    previewClusterFeeTier(reviewNetworkFee, displayFeeSelection) ?? reviewNetworkFee
  const nativeFeeRaw = nativeFeeAsset
    ? (getTransferDomainBalanceRaw(nativeFeeAsset, 'public') ??
      getTransferDomainBalanceRaw(nativeFeeAsset, 'private') ??
      '0')
    : '0'
  const sourceAddress =
    source &&
    (activeAccount?.networks
      .find(item => item.chain.id === source.chain.chain.id)
      ?.addresses.find(address => address.preferredForReceive)?.value ??
      '')
  const gas = useGasStationPayment({
    active: Boolean(prepared || stationDraft),
    intentKey: previewRequest ? JSON.stringify(previewRequest) : '',
    chainId: source?.chain.chain.id ?? ''
  })
  const stationFee = useGasStationFormFeeBalance({
    enabled: gasStationSupported && Boolean(displayedNetworkFee) && !busy,
    walletId: account?.walletId ?? null,
    networkMode: network,
    chainId: source?.chain.chain.id ?? '',
    feeAmountRaw:
      source?.chain.chain.family === 'near' && displayedNetworkFee
        ? nearGasStationPreviewFundingAmount({
            nativeBalance: nativeFeeRaw,
            nativePrincipal:
              source.asset.asset.kind === 'native'
                ? (previewRequest?.source.amountRaw ?? '0')
                : '0',
            maximumNetworkFee: displayedNetworkFee.raw,
            storageReserve: displayedNetworkFee.storageReserveRaw,
            attachedDeposits: displayedNetworkFee.attachedDepositsRaw
          })
        : (displayedNetworkFee?.raw ?? null),
    standardFeeAmountRaw:
      (reviewNetworkFee &&
      'tierMaximumFeeWei' in reviewNetworkFee &&
      reviewNetworkFee.tierMaximumFeeWei &&
      typeof reviewNetworkFee.tierMaximumFeeWei === 'object' &&
      'standard' in reviewNetworkFee.tierMaximumFeeWei &&
      typeof reviewNetworkFee.tierMaximumFeeWei.standard === 'string'
        ? reviewNetworkFee.tierMaximumFeeWei.standard
        : undefined) ??
      reviewNetworkFee?.raw ??
      null,
    nativeDecimals: nativeFeeAsset?.metadata.decimals,
    feeLoading: busy,
    l1FeeWei:
      reviewNetworkFee && 'l1FeeWei' in reviewNetworkFee ? reviewNetworkFee.l1FeeWei : undefined,
    payer: gas.payer
  })
  const gasBalanceNotice =
    Boolean(prepared || stationDraft) &&
    source?.asset.asset.kind === 'token' &&
    nativeFeeAsset &&
    previewRequest &&
    displayedNetworkFee
      ? resolveFormGasPayerBalanceNotice(
          {
            gasStationSupported,
            nativeSymbol: formatSymbol(nativeFeeAsset.metadata.symbol),
            nativeAvailableRaw: nativeFeeRaw,
            feeRaw: displayedNetworkFee.raw,
            l1FeeWei: 'l1FeeWei' in displayedNetworkFee ? displayedNetworkFee.l1FeeWei : undefined,
            stationAvailable: stationFee.available,
            stationFreezeUsd: stationFee.freezeUsd
          },
          t
        )
      : null
  const openStationReview = async (
    feeSelection: EvmFeeSelection = evmMoveFee,
    cachedFee?: {
      raw: string
      symbol: string
      decimals: number
      gasLimit?: string
      maxFeePerGasWei?: string | null
      maxPriorityFeePerGasWei?: string | null
      gasPriceWei?: string | null
      transactionType?: 'legacy' | 'eip1559'
      l1FeeWei?: string
      storageReserveRaw?: string
      attachedDepositsRaw?: string
    }
  ) => {
    if (
      !account ||
      !source ||
      !destination ||
      !previewRequest ||
      !preview ||
      !amountState?.amountRaw ||
      busy
    )
      return
    setBusy(true)
    setError(null)
    try {
      const request =
        gasStationSupported && previewRequest
          ? { ...previewRequest, feeSelection, stationPaysGas: true }
          : previewRequest
      const fee = cachedFee ?? (await confidentialFundingClient.previewSourceNetworkFee(request))
      if (!fee || !nativeFeeAsset || !sourceAddress) {
        setBusy(false)
        await prepare()
        return
      }
      if (!areEvmFeeSelectionsEqual(feeSelection, evmMoveFee)) setEvmMoveFee(feeSelection)
      setDisplayFeeSelection(feeSelection)
      const reviewDraftKey = JSON.stringify([
        scopeKey,
        sourceId,
        destinationNetworkId,
        recipient,
        amountDraft,
        slippage,
        feeCoverage,
        feeSelection,
        entry.provider
      ])
      const intentKey = JSON.stringify(request)
      const opened = gas.openReview(
        source.chain.chain.id.startsWith('near:')
          ? nearGasStationReviewDraft({
              intentKey,
              sourceAddress,
              nativeBalance: nativeFeeRaw,
              nativePrincipal:
                source.asset.asset.kind === 'native' ? request.source.amountRaw : '0',
              maximumNetworkFee: fee.raw,
              storageReserve: fee.storageReserveRaw,
              attachedDeposits: fee.attachedDepositsRaw,
              scope: JSON.stringify([
                network,
                account.walletId,
                account.accountId,
                source.chain.chain.id,
                sourceAddress
              ]),
              chainId: source.chain.chain.id,
              feeKey: `${intentKey}:${fee.raw}`
            })
          : {
              intentKey,
              sourceAddress,
              nativeBalance: nativeFeeRaw,
              nativePrincipal:
                source.asset.asset.kind === 'native' ? request.source.amountRaw : '0',
              maximumNetworkFee: fee.raw,
              l1FeeWei: fee.l1FeeWei,
              scope: JSON.stringify([
                network,
                account.walletId,
                account.accountId,
                source.chain.chain.id,
                sourceAddress
              ]),
              chainId: source.chain.chain.id,
              feeKey: `${intentKey}:${fee.raw}`
            }
      )
      if (!opened.ok) {
        setError(opened.error)
        return
      }
      quoteReview.begin(reviewDraftKey, confidentialQuoteTerms(preview))
      quoteReview.stage(reviewDraftKey, {
        id: `station:${intentKey}:${fee.raw}`,
        terms: confidentialQuoteTerms(preview),
        expiresAt: preview.expiresAt
      })
      setStationDraft({
        request,
        source,
        destination,
        amount,
        sourcePriceUsd: findAssetPrice(pickerPrices, source.asset.asset.id)?.priceUsd,
        preview,
        sourceNetworkFee: fee
      })
    } catch (cause) {
      setError(getSwapQuoteFailureMessage(cause))
    } finally {
      if (scopeStillCurrent()) setBusy(false)
    }
  }
  const preparationBlocked =
    connectShieldRequired ||
    coverInputExceedsBalance ||
    recoveryPending ||
    Boolean(error) ||
    Boolean(balanceErrorCode) ||
    busy
  const prepare = async (feeSelection: EvmFeeSelection = displayFeeSelection) => {
    if (
      !account ||
      !canManageNear ||
      !spendableBalances ||
      !source ||
      !destination ||
      !amountState?.amountRaw ||
      !recipientValid ||
      !previewRequest ||
      !preview ||
      preview.expiresAt <= Date.now() + 5_000 ||
      preparationBlocked ||
      !scopeStillCurrent()
    )
      return
    setBusy(true)
    setError(null)
    const submittedDraftKey = draftKey
    quoteReview.reset()
    quoteReview.begin(submittedDraftKey, confidentialQuoteTerms(preview))
    try {
      const request = {
        ...(fundingRequest ?? previewRequest),
        ...(sourceFeeSelectable || gasStationSupported ? { feeSelection } : {}),
        ...(gasStationSupported ? { stationPaysGas: true } : {})
      }
      const review = await confidentialFundingClient.prepare(request)
      if (!scopeStillCurrent() || latestDraftKey.current !== submittedDraftKey) {
        if (review.phase === 'prepared')
          void confidentialFundingClient.cancel(review.planId).catch(() => {})
        return
      }
      if (review.phase !== 'prepared') {
        openActivity(review.transactionId)
        return
      }
      if (
        !matchesExternalShieldWithdrawReview(review, request, {
          source: source.asset.metadata.decimals,
          destination: destination.asset.metadata.decimals
        }) ||
        review.purpose !== request.purpose
      ) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        throw new Error(t('send.reviewChanged'))
      }
      confirmationAttempt.current = null
      setUncertain(false)
      if (
        !quoteReview.stage(submittedDraftKey, {
          id: JSON.stringify([review.planId, review.payloadFingerprint]),
          terms: confidentialQuoteTerms(review),
          expiresAt: review.expiresAt
        })
      ) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        return
      }
      cancelledPlanId.current = null
      setEvmMoveFee(feeSelection)
      setDisplayFeeSelection(feeSelection)
      const pending = {
        review,
        request,
        source,
        destination,
        amount:
          request.swapType === 'EXACT_OUTPUT'
            ? formatBaseUnitDecimalAmount(review.sourceAmountRaw, source.asset.metadata.decimals)
            : amount,
        sourcePriceUsd: findAssetPrice(pickerPrices, source.asset.asset.id)?.priceUsd
      }
      preparedRef.current = pending
      setPrepared(pending)
    } catch (cause) {
      if (scopeStillCurrent() && latestDraftKey.current === submittedDraftKey) {
        quoteReview.reset()
        setError(getSwapQuoteFailureMessage(cause))
        setPreviewGeneration(value => value + 1)
        await loadBalances(false).catch(() => false)
      }
    } finally {
      if (mounted.current && latestScope.current === scopeKey && latestEntry.current === entryKey)
        setBusy(false)
    }
  }
  const inspectPlan = async (planId: string) => {
    const plan = await confidentialFundingClient.get(planId)
    if (!scopeStillCurrent()) return 'changed'
    if (canOpenShieldActivity(plan)) {
      openActivity(plan.transactionId)
      return 'started'
    }
    if (isUnsignedShieldTerminal(plan)) {
      preparedRef.current = null
      setPrepared(null)
      quoteReview.reset()
      setUncertain(false)
      setError(t('send.notStarted'))
      return 'failed'
    }
    return plan.phase === 'prepared' ? 'prepared' : 'pending'
  }
  const refreshReview = async () => {
    if (!prepared || busy || uncertain || !canManageNear || !scopeStillCurrent()) return
    if (
      !previewRequest ||
      JSON.stringify(fundingRequest ?? previewRequest) !== JSON.stringify(prepared.request)
    ) {
      setError(t('send.detailsChanged'))
      return
    }
    const current = prepared
    const submittedDraftKey = draftKey
    const requestId = ++reviewRequestId.current
    setBusy(true)
    setRefreshingReview(true)
    setError(null)
    try {
      if (
        confirmationAttempt.current === current.review.planId &&
        (await inspectPlan(current.review.planId)) !== 'prepared'
      )
        return
      if (!scopeStillCurrent() || latestDraftKey.current !== submittedDraftKey) return
      if (cancelledPlanId.current !== current.review.planId) {
        await confidentialFundingClient.cancel(current.review.planId)
        cancelledPlanId.current = current.review.planId
      }
      if (!scopeStillCurrent() || latestDraftKey.current !== submittedDraftKey) {
        if (reviewRequestId.current === requestId) {
          preparedRef.current = null
          setPrepared(previous =>
            previous?.review.planId === current.review.planId ? null : previous
          )
          quoteReview.reset()
        }
        return
      }
      const review = await confidentialFundingClient.prepare(current.request)
      if (!scopeStillCurrent() || latestDraftKey.current !== submittedDraftKey) {
        if (review.phase === 'prepared')
          void confidentialFundingClient.cancel(review.planId).catch(() => {})
        if (reviewRequestId.current === requestId) {
          preparedRef.current = null
          setPrepared(previous =>
            previous?.review.planId === current.review.planId ? null : previous
          )
          quoteReview.reset()
        }
        return
      }
      if (review.phase !== 'prepared') {
        openActivity(review.transactionId)
        return
      }
      if (
        !matchesExternalShieldWithdrawReview(review, current.request, {
          source: current.source.asset.metadata.decimals,
          destination: current.destination.asset.metadata.decimals
        }) ||
        review.purpose !== current.request.purpose
      ) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        throw new Error(t('send.reviewChanged'))
      }
      if (
        !quoteReview.stage(submittedDraftKey, {
          id: JSON.stringify([review.planId, review.payloadFingerprint]),
          terms: confidentialQuoteTerms(review),
          expiresAt: review.expiresAt
        })
      ) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        if (reviewRequestId.current === requestId) {
          preparedRef.current = null
          setPrepared(previous =>
            previous?.review.planId === current.review.planId ? null : previous
          )
          quoteReview.reset()
        }
        return
      }
      confirmationAttempt.current = null
      cancelledPlanId.current = null
      const pending = {
        ...current,
        review,
        amount:
          current.request.swapType === 'EXACT_OUTPUT'
            ? formatBaseUnitDecimalAmount(
                review.sourceAmountRaw,
                current.source.asset.metadata.decimals
              )
            : current.amount
      }
      preparedRef.current = pending
      setPrepared(pending)
    } catch (cause) {
      if (
        reviewRequestId.current === requestId &&
        scopeStillCurrent() &&
        latestDraftKey.current === submittedDraftKey
      ) {
        if (cancelledPlanId.current === current.review.planId) {
          preparedRef.current = null
          setPrepared(null)
          quoteReview.reset()
          retryPreview()
        }
        setError(getSwapQuoteFailureMessage(cause))
      }
    } finally {
      if (mounted.current && latestScope.current === scopeKey && latestEntry.current === entryKey) {
        setBusy(false)
        setRefreshingReview(false)
      }
    }
  }
  const reviewId = prepared
    ? JSON.stringify([prepared.review.planId, prepared.review.payloadFingerprint])
    : stationDraft
      ? `station:${JSON.stringify(stationDraft.request)}:${stationDraft.sourceNetworkFee.raw}`
      : null
  const reviewAccepted = quoteReview.isAccepted(draftKey, reviewId)
  const reviewDescription = quoteReview.describe(draftKey, reviewId)
  const reviewExpired = useQuoteReviewTimer({
    expiresAt: prepared?.review.expiresAt ?? stationDraft?.preview.expiresAt ?? null,
    active: active && Boolean(prepared || stationDraft),
    refresh:
      reviewAccepted && !busy && !uncertain && !error ? () => void refreshReview() : undefined,
    autoRefreshMs: 60_000
  })
  const cancelReview = async () => {
    if (stationDraft && !prepared) {
      gas.dismiss()
      setStationDraft(null)
      quoteReview.reset()
      return
    }
    if (!prepared || busy || !scopeStillCurrent()) return
    setBusy(true)
    try {
      if (confirmationAttempt.current === prepared.review.planId) {
        const state = await inspectPlan(prepared.review.planId)
        if (state !== 'prepared') return
      }
      if (cancelledPlanId.current !== prepared.review.planId)
        await confidentialFundingClient.cancel(prepared.review.planId)
      if (!mounted.current || latestScope.current !== scopeKey || latestEntry.current !== entryKey)
        return
      preparedRef.current = null
      setPrepared(null)
      quoteReview.reset()
      setUncertain(false)
    } catch (cause) {
      if (scopeStillCurrent()) setError(classifyError(cause).userMessage)
    } finally {
      if (mounted.current && latestScope.current === scopeKey && latestEntry.current === entryKey)
        setBusy(false)
    }
  }
  const confirm = async () => {
    const stationConfirmSource = prepared ?? stationDraft
    const stationConfirmFee = displayedNetworkFee
    if (
      gas.payer === 'station' &&
      gasStationSupported &&
      stationConfirmSource &&
      stationConfirmFee
    ) {
      if (busy || !account || !sourceAddress || !nativeFeeAsset) return
      setBusy(true)
      setError(null)
      if (prepared) {
        await confidentialFundingClient.cancel(prepared.review.planId).catch(() => {})
        preparedRef.current = null
        setPrepared(null)
      }
      const stationRequest = {
        ...stationConfirmSource.request,
        feeSelection: displayFeeSelection,
        stationPaysGas: true
      }
      const intentKey = JSON.stringify(stationRequest)
      const feeKey = `${intentKey}:${stationConfirmFee.raw}`
      try {
        const funded = await gas.confirm({
          feeKey,
          draft: stationConfirmSource.source.chain.chain.id.startsWith('near:')
            ? nearGasStationReviewDraft({
                intentKey,
                sourceAddress,
                nativeBalance: nativeFeeRaw,
                nativePrincipal:
                  stationConfirmSource.source.asset.asset.kind === 'native'
                    ? stationRequest.source.amountRaw
                    : '0',
                maximumNetworkFee: stationConfirmFee.raw,
                storageReserve: stationConfirmFee.storageReserveRaw ?? '0',
                attachedDeposits: stationConfirmFee.attachedDepositsRaw ?? '0',
                scope: JSON.stringify([
                  network,
                  account.walletId,
                  account.accountId,
                  stationConfirmSource.source.chain.chain.id,
                  sourceAddress
                ]),
                chainId: stationConfirmSource.source.chain.chain.id,
                feeKey
              })
            : {
                intentKey,
                sourceAddress,
                nativeBalance: nativeFeeRaw,
                nativePrincipal:
                  stationConfirmSource.source.asset.asset.kind === 'native'
                    ? stationRequest.source.amountRaw
                    : '0',
                maximumNetworkFee: stationConfirmFee.raw,
                l1FeeWei: 'l1FeeWei' in stationConfirmFee ? stationConfirmFee.l1FeeWei : undefined,
                scope: JSON.stringify([
                  network,
                  account.walletId,
                  account.accountId,
                  stationConfirmSource.source.chain.chain.id,
                  sourceAddress
                ]),
                chainId: stationConfirmSource.source.chain.chain.id,
                feeKey
              },
          describeError: cause => getSwapQuoteFailureMessage(cause),
          expiresAt: prepared?.review.expiresAt ?? stationDraft?.preview.expiresAt ?? Date.now(),
          continuation: {
            kind: 'confidential',
            request: stationRequest,
            planId: crypto.randomUUID()
          },
          activity: {
            kind:
              stationRequest.operation === 'deposit'
                ? 'shield'
                : stationRequest.operation === 'swap'
                  ? 'swap'
                  : 'withdraw',
            senderAddress: sourceAddress,
            recipientAddress: stationRequest.externalRecipient ?? sourceAddress,
            recipientChainId: stationConfirmSource.destination.chain.chain.id,
            assetId: stationConfirmSource.source.asset.asset.id,
            amountRaw: stationRequest.source.amountRaw,
            feeAssetId: nativeFeeAsset.asset.id,
            feeLimitRaw: stationConfirmFee.raw
          },
          continue: async task => {
            setStationDraft(null)
            if (task?.result?.kind === 'confidential') {
              const plan = await confidentialFundingClient.get(task.result.planId)
              if (canOpenShieldActivity(plan)) openActivity(plan.transactionId)
              else await inspectPlan(plan.planId)
            }
          }
        })
        if (funded.error) setError(funded.error)
      } finally {
        if (scopeStillCurrent()) setBusy(false)
      }
      return
    }
    let currentPrepared = prepared
    if (
      !currentPrepared ||
      !areEvmFeeSelectionsEqual(
        displayFeeSelection,
        currentPrepared.request.feeSelection ?? evmMoveFee
      )
    ) {
      if (stationDraft) {
        gas.dismiss()
        setStationDraft(null)
      }
      await prepare(displayFeeSelection)
      return
    }
    if (!currentPrepared || busy || !canManageNear || !scopeStillCurrent()) return
    if (!uncertain && currentPrepared.review.expiresAt <= Date.now()) return
    if (
      !uncertain &&
      (!quoteReview.isAccepted(
        draftKey,
        JSON.stringify([currentPrepared.review.planId, currentPrepared.review.payloadFingerprint])
      ) ||
        Boolean(error))
    )
      return
    setBusy(true)
    setError(null)
    try {
      if (uncertain) {
        const state = await inspectPlan(currentPrepared.review.planId)
        if (!scopeStillCurrent()) return
        if (state === 'prepared') {
          setUncertain(false)
          setError(t('send.reviewAgain'))
        }
        return
      }
      confirmationAttempt.current = currentPrepared.review.planId
      const plan = await runWalletConfirm(usesWalletSigning(activeAccount?.walletSource), () =>
        confidentialFundingClient.confirm(
          currentPrepared.review.planId,
          currentPrepared.review.payloadFingerprint
        )
      )
      if (canOpenShieldActivity(plan)) openActivity(plan.transactionId)
      else await inspectPlan(plan.planId)
    } catch (cause) {
      if (!scopeStillCurrent()) return
      try {
        const state = await inspectPlan(currentPrepared.review.planId)
        if (!scopeStillCurrent()) return
        if (state === 'prepared') {
          setUncertain(false)
          setError(signingFailureMessage(cause) ?? classifyError(cause).userMessage)
        } else if (state === 'pending') {
          setUncertain(true)
          setError(t('send.statusPending'))
        }
      } catch {
        if (scopeStillCurrent()) {
          setUncertain(true)
          setError(t('send.checkBeforeRetry'))
        }
      }
    } finally {
      if (mounted.current && latestScope.current === scopeKey && latestEntry.current === entryKey)
        setBusy(false)
    }
  }

  if (activeAccount && !canManageNear) {
    return (
      <div ref={formRef} className="flex min-h-0 flex-1 flex-col">
        <TransactionNotice
          className="mx-4 mt-6"
          tone="muted"
          message={t('send.shieldUnavailable')}
        />
      </div>
    )
  }

  if (
    active &&
    canManageNear &&
    needsShieldHardwareTab(activeAccount?.walletSource.kind === 'hardware')
  ) {
    const path = buildShieldActionPath('send', {
      account,
      assetId: entry.assetId,
      provider: 'near-confidential'
    })
    const query = new URLSearchParams(path.split('?')[1])
    if (entry.networkId) query.set('networkId', entry.networkId)
    return <ShieldHardwareTabNotice path={`/send?${query}`} />
  }

  const changeConfidentialFee = async (next: EvmFeeSelection) => {
    if (areEvmFeeSelectionsEqual(next, displayFeeSelection) || busy) return
    const previewedFee = next.kind === 'tier' ? previewClusterFeeTier(reviewNetworkFee, next) : null
    if (previewedFee) {
      if (stationDraft && !prepared) {
        await openStationReview(next, previewedFee)
        return
      }
      setDisplayFeeSelection(next)
      return
    }
    if (stationDraft && !prepared) {
      await openStationReview(next)
      return
    }
    if (!prepared || !previewRequest) {
      setEvmMoveFee(next)
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (cancelledPlanId.current !== prepared.review.planId) {
        await confidentialFundingClient.cancel(prepared.review.planId)
        cancelledPlanId.current = prepared.review.planId
      }
      const request = {
        ...previewRequest,
        feeSelection: next,
        ...(gasStationSupported ? { stationPaysGas: true } : {})
      }
      const review = await confidentialFundingClient.prepare(request)
      if (!scopeStillCurrent()) {
        if (review.phase === 'prepared')
          void confidentialFundingClient.cancel(review.planId).catch(() => {})
        return
      }
      if (review.phase !== 'prepared') {
        openActivity(review.transactionId)
        return
      }
      if (
        !matchesExternalShieldWithdrawReview(review, request, {
          source: prepared.source.asset.metadata.decimals,
          destination: prepared.destination.asset.metadata.decimals
        }) ||
        review.purpose !== request.purpose
      ) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        throw new Error(t('send.reviewChanged'))
      }
      const nextDraftKey = JSON.stringify([
        scopeKey,
        sourceId,
        destinationNetworkId,
        recipient,
        amountDraft,
        slippage,
        feeCoverage,
        next,
        entry.provider
      ])
      quoteReview.begin(nextDraftKey, confidentialQuoteTerms(prepared.review))
      if (
        !quoteReview.stage(nextDraftKey, {
          id: JSON.stringify([review.planId, review.payloadFingerprint]),
          terms: confidentialQuoteTerms(review),
          expiresAt: review.expiresAt
        })
      ) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        return
      }
      setEvmMoveFee(next)
      setDisplayFeeSelection(next)
      const pending = { ...prepared, review, request }
      preparedRef.current = pending
      setPrepared(pending)
    } catch (cause) {
      if (scopeStillCurrent()) {
        preparedRef.current = null
        setPrepared(null)
        setError(classifyError(cause).userMessage)
      }
    } finally {
      if (scopeStillCurrent()) setBusy(false)
    }
  }
  const changeConfidentialPayer = async (next: 'token' | 'station') => {
    if (next === gas.payer || busy) return
    gas.setPayer(next)
  }
  const reviewPrepared =
    prepared ??
    (stationDraft
      ? {
          review: {
            planId: 'station-preview',
            transactionId: 'station-preview',
            phase: 'prepared' as const,
            payloadFingerprint: 'station-preview',
            expiresAt: stationDraft.preview.expiresAt,
            requiresDeposit: false,
            sourceAmountRaw: stationDraft.request.source.amountRaw,
            expectedOutputRaw: stationDraft.preview.amountOutRaw,
            minimumOutputRaw: stationDraft.preview.minimumOutputRaw,
            sourceAddress: sourceAddress || '',
            destinationAddress: stationDraft.request.externalRecipient ?? '',
            withdrawCount: 1,
            sourceNetworkFee: stationDraft.sourceNetworkFee,
            ...(clusterNetworkFeeDetails(stationDraft.sourceNetworkFee)
              ? {
                  sourceEvmFee: {
                    transactionType: stationDraft.sourceNetworkFee.transactionType ?? 'eip1559',
                    gasLimit: stationDraft.sourceNetworkFee.gasLimit!,
                    ...(stationDraft.sourceNetworkFee.maxFeePerGasWei
                      ? { maxFeePerGasWei: stationDraft.sourceNetworkFee.maxFeePerGasWei }
                      : {}),
                    ...(stationDraft.sourceNetworkFee.maxPriorityFeePerGasWei
                      ? {
                          maxPriorityFeePerGasWei:
                            stationDraft.sourceNetworkFee.maxPriorityFeePerGasWei
                        }
                      : {}),
                    ...(stationDraft.sourceNetworkFee.gasPriceWei
                      ? { gasPriceWei: stationDraft.sourceNetworkFee.gasPriceWei }
                      : {})
                  }
                }
              : {}),
            ...(stationDraft.preview.appFeeBps === undefined
              ? {}
              : { quoteAppFeeBps: stationDraft.preview.appFeeBps }),
            ...(stationDraft.preview.timeEstimateSeconds === undefined
              ? {}
              : { quoteTimeEstimateSeconds: stationDraft.preview.timeEstimateSeconds })
          },
          request: stationDraft.request,
          source: stationDraft.source,
          destination: stationDraft.destination,
          amount: stationDraft.amount,
          sourcePriceUsd: stationDraft.sourcePriceUsd
        }
      : null)

  if (reviewPrepared) {
    const prepared = reviewPrepared
    const acceptLabel = quoteAcceptanceLabelFor(t, reviewDescription)
    const reviewMatchesDraft =
      previewRequest !== null &&
      JSON.stringify(fundingRequest ?? previewRequest) === JSON.stringify(prepared.request)
    const needsNewQuote = !uncertain && reviewExpired
    const primaryAction = localizedQuoteAction(t, {
      confirmLabel: uncertain ? t('send.checkStatus') : t('common.confirm'),
      onConfirm: () => void confirm(),
      confirmDisabled:
        !uncertain &&
        (Boolean(error) ||
          Boolean(gasBalanceNotice) ||
          needsNewQuote ||
          (!reviewAccepted && !acceptLabel) ||
          !reviewMatchesDraft),
      refresh:
        !uncertain && reviewMatchesDraft && (needsNewQuote || error)
          ? { onClick: () => void refreshReview(), retry: Boolean(error && !reviewExpired) }
          : undefined,
      accept:
        !uncertain && !error && !needsNewQuote && acceptLabel
          ? { label: acceptLabel, onClick: () => void quoteReview.accept(draftKey, reviewId) }
          : undefined
    })
    const output = formatBaseUnitDecimalAmount(
      prepared.review.expectedOutputRaw,
      prepared.destination.asset.metadata.decimals
    )
    const minimum = formatBaseUnitAmount(
      prepared.review.minimumOutputRaw,
      prepared.destination.asset.metadata.decimals
    )
    return (
      <div ref={formRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <TransactionReviewView
          variant="figma"
          title={t('send.confirmSend')}
          asset={{
            assetId: prepared.source.asset.asset.id,
            symbol: formatShieldSymbol(prepared.source.asset.metadata.symbol),
            icon: prepared.source.asset.metadata.iconUrl,
            blockchain: withdrawChainIconAlias(prepared.source.chain.chain)
          }}
          amount={prepared.amount}
          amountPrefix="-"
          fiatValue={formatSendFiatValue(prepared.amount, prepared.sourcePriceUsd)}
          network={prepared.destination.chain.chain.displayName}
          summary={
            <TransactionReviewExchangeSummary
              presentation="single"
              source={{
                asset: {
                  assetId: prepared.source.asset.asset.id,
                  symbol: formatShieldSymbol(prepared.source.asset.metadata.symbol),
                  icon: prepared.source.asset.metadata.iconUrl,
                  blockchain: withdrawChainIconAlias(prepared.source.chain.chain)
                },
                amount: prepared.amount
              }}
              destination={{
                asset: {
                  assetId: prepared.destination.asset.asset.id,
                  symbol: formatShieldSymbol(prepared.destination.asset.metadata.symbol),
                  icon: prepared.destination.asset.metadata.iconUrl,
                  blockchain: withdrawChainIconAlias(prepared.destination.chain.chain)
                },
                amount: output
              }}
            />
          }
          rows={[
            {
              label: t('send.from'),
              showDuringSubmission: true,
              content: (
                <TransactionReviewParty
                  accountName={activeAccount?.accountDisplayName}
                  domain="shield"
                  confidential
                />
              )
            },
            {
              label: t('send.recipient'),
              showDuringSubmission: true,
              content: (
                <TransactionReviewParty
                  address={prepared.review.destinationAddress}
                  chain={prepared.destination.chain.chain}
                  fullAddress
                />
              )
            },
            {
              label: t('activity.recipientReceives'),
              showDuringSubmission: true,
              content: (
                <AmountDisplay
                  value={output}
                  symbol={formatShieldSymbol(prepared.destination.asset.metadata.symbol)}
                />
              )
            },
            ...(prepared.request.swapType === 'EXACT_OUTPUT'
              ? []
              : [
                  {
                    label: t('swap.minimumReceive'),
                    content: (
                      <AmountDisplay
                        value={minimum}
                        symbol={formatShieldSymbol(prepared.destination.asset.metadata.symbol)}
                      />
                    )
                  }
                ]),
            ...(prepared.review.quoteTimeEstimateSeconds
              ? [
                  {
                    label: t('swap.estimatedTime'),
                    content: estimateConfidentialSendTime(
                      prepared.review.quoteTimeEstimateSeconds,
                      undefined,
                      t
                    )
                  }
                ]
              : []),
            ...(prepared.review.sourceNetworkFee
              ? [
                  {
                    label: t('send.networkFee'),
                    content: (
                      <NetworkFee
                        chainId={prepared.source.chain.chain.id}
                        family={prepared.source.chain.chain.family}
                        sourceDomain={previewRequest?.sourceDomain ?? 'shield'}
                        preview={
                          nativeFeeAsset
                            ? createGasStationPreview({
                                walletId: account?.walletId ?? null,
                                accountId: account?.accountId ?? null,
                                networkMode: network,
                                chainId: prepared.source.chain.chain.id,
                                feeSelection: displayFeeSelection,
                                feePreview: {
                                  amountRaw:
                                    displayedNetworkFee?.raw ??
                                    prepared.review.sourceNetworkFee.raw,
                                  fundingAmountRaw:
                                    prepared.source.chain.chain.family === 'near'
                                      ? nearGasStationPreviewFundingAmount({
                                          nativeBalance: nativeFeeRaw,
                                          nativePrincipal:
                                            prepared.source.asset.asset.kind === 'native'
                                              ? prepared.review.sourceAmountRaw
                                              : '0',
                                          maximumNetworkFee: prepared.review.sourceNetworkFee.raw,
                                          storageReserve:
                                            prepared.review.sourceNetworkFee.storageReserveRaw ??
                                            '0',
                                          attachedDeposits:
                                            prepared.review.sourceNetworkFee.attachedDepositsRaw ??
                                            '0'
                                        })
                                      : undefined,
                                  loading: busy,
                                  details: clusterNetworkFeeDetails(
                                    displayedNetworkFee ?? prepared.review.sourceNetworkFee
                                  )
                                },
                                nativeDecimals: prepared.review.sourceNetworkFee.decimals,
                                nativeSymbol: formatSymbol(prepared.review.sourceNetworkFee.symbol),
                                payer: gas.payer,
                                onPayerChange: next => void changeConfidentialPayer(next),
                                onSelectSpeed: tier =>
                                  void changeConfidentialFee({ kind: 'tier', tier }),
                                onFeeSelectionChange: changeConfidentialFee
                              })
                            : undefined
                        }
                        usd={stationFee.displayUsd}
                        amount={formatBaseUnitAmount(
                          displayedNetworkFee?.raw ?? prepared.review.sourceNetworkFee.raw,
                          prepared.review.sourceNetworkFee.decimals
                        )}
                        symbol={formatSymbol(prepared.review.sourceNetworkFee.symbol)}
                        feeSelection={displayFeeSelection}
                        details={clusterNetworkFeeDetails(
                          displayedNetworkFee ?? prepared.review.sourceNetworkFee
                        )}
                        loading={busy}
                        onTierChange={tier => void changeConfidentialFee({ kind: 'tier', tier })}
                        onSelectionChange={changeConfidentialFee}
                        loadTierPreviews={() =>
                          fundingRequest
                            ? previewClusterNetworkFeeTiers(
                                fundingRequest,
                                evmMoveFee.kind === 'tier' ? evmMoveFee.tier : undefined
                              )
                            : Promise.resolve({})
                        }
                        fallback={
                          prepared.source.chain.chain.family === 'evm' ? (
                            <NetworkFeeTierPicker
                              chainFamily="evm"
                              tier={evmMoveFee.kind === 'tier' ? evmMoveFee.tier : 'standard'}
                              selection={evmMoveFee}
                              amount={formatBaseUnitAmount(
                                prepared.review.sourceNetworkFee.raw,
                                prepared.review.sourceNetworkFee.decimals
                              )}
                              symbol={formatSymbol(prepared.review.sourceNetworkFee.symbol)}
                              disabled={busy}
                              onTierChange={tier =>
                                void changeConfidentialFee({ kind: 'tier', tier })
                              }
                              onSelectionChange={changeConfidentialFee}
                              loadTierPreviews={() =>
                                fundingRequest
                                  ? previewClusterNetworkFeeTiers(
                                      fundingRequest,
                                      evmMoveFee.kind === 'tier' ? evmMoveFee.tier : undefined
                                    )
                                  : Promise.resolve({})
                              }
                            />
                          ) : undefined
                        }
                      />
                    )
                  }
                ]
              : []),
            {
              label: t('send.fee'),
              content: (() => {
                const fee = estimateShieldSendRouteFee(
                  prepared.source,
                  prepared.destination,
                  prepared.review.sourceAmountRaw,
                  prepared.review.expectedOutputRaw
                )
                return fee || prepared.review.quoteAppFeeBps ? (
                  <QuoteFeeAmount
                    sourceAmountRaw={prepared.review.sourceAmountRaw}
                    decimals={prepared.source.asset.metadata.decimals}
                    symbol={prepared.source.asset.metadata.symbol}
                    bps={prepared.review.quoteAppFeeBps}
                    fallbackAmount={fee && formatBaseUnitDecimalAmount(fee.raw, fee.decimals)}
                  />
                ) : (
                  t('portfolio.unavailable')
                )
              })()
            }
          ]}
          quoteChanges={
            !refreshingReview && !needsNewQuote && !error && !uncertain ? (
              <QuoteReviewChanges
                changes={reviewDescription.changes}
                output={{
                  decimals: prepared.destination.asset.metadata.decimals,
                  symbol: formatShieldSymbol(prepared.destination.asset.metadata.symbol)
                }}
              />
            ) : undefined
          }
          error={
            isNearAccessKeyUnavailableMessage(error) ? (
              <NearAccessKeyUnavailableNotice message={error} className="mt-3" />
            ) : error || (needsNewQuote && !refreshingReview) ? (
              <TransactionNotice
                className="mt-3"
                message={errorNotice ?? error ?? t('swap.quoteExpired')}
                tone={error ? 'error' : 'muted'}
              />
            ) : gasBalanceNotice ? (
              <TransactionNotice className="mt-3" message={gasBalanceNotice} tone="warning" />
            ) : undefined
          }
          {...primaryAction}
          confirming={busy}
          submitting={
            (busy && confirmationAttempt.current === prepared.review.planId) ||
            gas.fundingPhase === 'funding'
          }
          submissionTitle={
            gasStationSubmissionCopy(gas.fundingPhase, gas.fundingStatus, t)?.submissionTitle
          }
          submissionDescription={
            gasStationSubmissionCopy(gas.fundingPhase, gas.fundingStatus, t)?.submissionDescription
          }
          cancelDisabled={false}
          preparing={refreshingReview}
          onCancel={() => void cancelReview()}
        />
      </div>
    )
  }

  const routeDetails = (
    <ConfidentialRouteDetails
      networkFee={
        preview && previewRequest && !previewLoading && !previewError ? (
          source && previewRequest && (previewFee || preview.appFeeBps) ? (
            <QuoteFeeAmount
              sourceAmountRaw={previewInputRaw ?? previewRequest.source.amountRaw}
              decimals={source.asset.metadata.decimals}
              symbol={source.asset.metadata.symbol}
              bps={preview.appFeeBps}
              fallbackAmount={
                previewFee && formatBaseUnitDecimalAmount(previewFee.raw, previewFee.decimals)
              }
            />
          ) : (
            t('portfolio.unavailable')
          )
        ) : undefined
      }
      estimatedTime={
        previewRequest && destination && !previewError && preview && preview.timeEstimateSeconds
          ? estimateConfidentialSendTime(preview.timeEstimateSeconds, undefined, t)
          : undefined
      }
      payAtMost={
        feeCoverage === 'cover' &&
        previewRequest?.swapType === 'EXACT_OUTPUT' &&
        preview &&
        !previewLoading &&
        !previewError &&
        preview.expiresAt > Date.now() &&
        preview.amountInRaw &&
        source ? (
          <AmountDisplay
            value={formatBaseUnitDecimalAmount(preview.amountInRaw, source.asset.metadata.decimals)}
            symbol={formatShieldSymbol(source.asset.metadata.symbol)}
          />
        ) : feeCoverage === 'cover' ? null : undefined
      }
    />
  )
  let globalNotice: TransactionNoticeContent | null = null
  if (balanceKeyNotice) {
    globalNotice = balanceKeyNotice
  } else if (balanceErrorCode && !connectShieldRequired) {
    globalNotice = {
      message: balanceErrorMessage ?? t('send.shieldLoadFailed'),
      tone: 'warning',
      onRetry: () => void refreshBalances(),
      retrying: retryingBalance,
      retryLabel: t('swap.refreshBalances')
    }
  } else if (!connectShieldRequired && !recipientError && !amountState?.error) {
    if (coverInputExceedsBalance) {
      globalNotice = {
        message: insufficientBalanceLabel(t, feeCoverageSymbol || undefined),
        tone: 'warning'
      }
    } else if (actionKeyNotice) {
      globalNotice = actionKeyNotice
    } else if (error) {
      globalNotice = {
        message: errorNotice ?? error,
        tone: error === NO_SWAP_ROUTE_NOTICE ? 'muted' : 'error',
        onRetry: error === NO_SWAP_ROUTE_NOTICE ? undefined : () => void refreshBalances(),
        retrying: retryingBalance || busy
      }
    } else if (previewKeyNotice) {
      globalNotice = previewKeyNotice
    } else if (!previewLoading && previewError) {
      globalNotice = {
        message: needsBalanceRefresh ? t('send.updateShield') : (previewNotice ?? previewError),
        tone: previewNotice ? 'muted' : 'warning',
        onRetry: needsBalanceRefresh
          ? () => void refreshBalances()
          : previewError === NO_SWAP_ROUTE_NOTICE
            ? undefined
            : retryPreview,
        retrying: retryingBalance,
        retryLabel: needsBalanceRefresh ? t('swap.refreshBalances') : undefined
      }
    }
  }
  return (
    <div ref={formRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <SendFormView
        adapter={{
          recipient: {
            id: 'shield-send-recipient',
            label: t('send.recipientAddress'),
            value: recipient,
            onChange: value => {
              keepSelectedSource()
              setRecipient(value)
            },
            placeholder: t('send.enterAddress'),
            disabled: busy || !destination,
            invalid: Boolean(recipientError),
            notice: recipientError ? { message: recipientError } : null,
            onSelectRecipient:
              busy || !destination
                ? undefined
                : () => {
                    keepSelectedSource()
                    setRecipientPickerOpen(true)
                  },
            network: {
              name: destinationNetwork?.displayName ?? t('common.selectNetwork'),
              icon: destinationNetwork ? withdrawChainIconAlias(destinationNetwork) : undefined,
              selectorLabel: t('send.destination', {
                network: destinationNetwork?.displayName ?? t('common.selectNetwork')
              }),
              disabled: busy || options.length === 0,
              onSelect: () => {
                keepSelectedSource()
                setNetworkPickerOpen(true)
              }
            }
          },
          amount: {
            ariaLabel: t('send.sendAmount'),
            maxLength: BALANCE_TRANSFER_AMOUNT_MAX_LENGTH,
            decimals,
            disabled: busy,
            value: amountDraft,
            invalid: Boolean(amountState?.error),
            onChange: value => {
              keepSelectedSource()
              setAmount(value)
            },
            notice: amountState?.error ? { message: amountState.error, tone: 'warning' } : null
          },
          asset: {
            assetId: displayedAsset?.asset.id,
            symbol: displayedAsset
              ? formatShieldSymbol(displayedAsset.metadata.symbol)
              : t('portfolio.token'),
            icon: displayedAsset?.metadata.iconUrl,
            networkName: source?.chain.chain.displayName ?? '',
            blockchain: source ? withdrawChainIconAlias(source.chain.chain) : undefined,
            onSelectAsset: onOpenSourcePicker,
            disabled: busy,
            ariaLabel: t('send.selectConfidential', {
              symbol: formatShieldSymbol(displayedAsset?.metadata.symbol)
            })
          },
          balance: {
            value:
              source && displayBalances
                ? formatBaseUnitDecimalAmount(availableRaw, source.asset.metadata.decimals)
                : null,
            hidden: balancesHidden,
            loading: !displayBalances && loadingBalances
          },
          maximum: {
            disabled: busy || maximum.selectableAmount === null,
            title:
              !source || !displayBalances
                ? t('swap.shieldBalanceUnavailable')
                : availableRaw === '0'
                  ? t('send.noShieldBalance')
                  : t('swap.useMax'),
            onClick: () => {
              setFeeCoverage('deduct')
              maximum.selectMaximum()
            }
          }
        }}
        globalNotice={globalNotice}
        footer={
          <SendFormActions
            continueLabel={connectShieldRequired ? t('dapp.connect') : undefined}
            loading={connectShieldRequired ? retryingBalance : busy || previewLoading}
            disabled={
              connectShieldRequired
                ? retryingBalance || busy
                : !canManageNear ||
                  !spendableBalances ||
                  !source ||
                  !destination ||
                  !amountState?.amountRaw ||
                  !recipientValid ||
                  !preview ||
                  previewLoading ||
                  preparationBlocked
            }
            onContinue={() => {
              void (connectShieldRequired
                ? refreshBalances()
                : gasStationSupported && gas.payer === 'station'
                  ? openStationReview()
                  : prepare())
            }}
          />
        }
      >
        <ConfidentialFeeCoverage
          value={feeCoverage}
          onValueChange={setFeeCoverage}
          disabled={busy}
          coveredAmount={feeCoverageAmount}
          deductedAmount={deductedReceiveAmount}
          symbol={feeCoverageSymbol}
        />
        {routeDetails}
      </SendFormView>
      <Dialog open={active && recipientPickerOpen} onOpenChange={setRecipientPickerOpen}>
        <DialogContent
          position="bottom"
          scroll="body"
          fixedHeight
          className="bg-wallet-surface p-4 pb-6"
        >
          <DialogTitle>{t('send.recipient')}</DialogTitle>
          <DialogDescription className="sr-only">{t('send.selectRecipient')}</DialogDescription>
          {destination && (
            <RecipientSelector
              chainId={destination.chain.chain.id}
              includeCurrentAccount
              onSelect={address => {
                setRecipient(address)
                setRecipientPickerOpen(false)
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      <ChainSelector
        open={active && networkPickerOpen}
        onOpenChange={setNetworkPickerOpen}
        options={networkOptions}
        enabledFirst
        selectedId={selectedDestinationNetworkId}
        onSelect={id => {
          if (!source || !routes.getDestination(source, id)) return
          applyRouteSelection(source.asset.asset.id, id)
        }}
      />
    </div>
  )
}
