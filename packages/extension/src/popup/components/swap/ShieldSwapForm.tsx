import { useTranslation } from '@/i18n'
import { localizedQuoteAction, quoteAcceptanceLabelFor } from '@/popup/components/swap/swap-copy'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import { getZcashChainId } from '@/core/chains/registry'
import { findCatalogPrice, resolveCatalogPriceAssetId } from '@/core/prices/catalog-price-identity'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SwapSessionAction } from '@/popup/services/swap-page-model'
import { Icon } from '@iconify/react'
import type { SwapToken } from '@/core/services/intents-api'
import {
  CONFIDENTIAL_SESSION_REQUIRED_ERROR,
  type ConfidentialFundingReview
} from '@/core/services/confidential-funding'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { RheaSwapToken } from '@/core/services/rhea-swap'

import type { FundingSource } from '@/types'
import type { FundingSourceOption } from '@/core/wallet/funding-source'
import { confidentialDestinationFormToken } from '@/popup/services/swap-page-model'
import {
  formatBaseUnitAmount,
  formatBaseUnitDecimalAmount,
  isAmountDraft
} from '@/lib/number-format'
import { classifyError } from '@/lib/errors'
import { signingFailureMessage } from '@/popup/services/signing-error'
import { formatShieldSymbol, formatSymbol } from '@/lib/format'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { useSwapPreferences, type SavedSwapTokenSelection } from '@/store/swap-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useConfidentialFundingPreview } from '@/popup/hooks/useConfidentialFundingPreview'
import { areEvmFeeSelectionsEqual, type EvmFeeSelection } from '@/infrastructure/chains/evm'
import { useQuoteReview, useQuoteReviewTimer } from '@/popup/hooks/useQuoteReview'
import { useShieldBalances } from '@/popup/hooks/useShieldBalances'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { canAuthorizeNearConfidentialShield } from '@/popup/services/shield-login'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import { getEvmNetworkConfigs } from '@/config/networks'
import { useNavigate } from '@/popup/provider/Router'
import {
  SwapAssetCard,
  SwapDestinationPanel,
  SwapProviderCard
} from '@/popup/components/swap/SwapInputView'
import { getSwapAmountValues } from '@/popup/services/swap-estimate'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { ShieldHardwareTabNotice } from '@/popup/components/transaction/ShieldHardwareTabNotice'
import { needsShieldHardwareTab } from '@/popup/services/shield-hardware-tab'
import { usesWalletSigning, runWalletConfirm } from '@/popup/services/wallet-signing'
import { ShieldTokenPicker } from '@/popup/components/tokens/ShieldTokenPicker'
import { useTokenSelectorReady } from '@/popup/hooks/useTokenSelectorWindow'
import { TokenSelectorDialog } from '@/popup/components/tokens/TokenSelectorDialog'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import {
  TransactionReviewExchangeSummary,
  TransactionReviewView
} from '@/popup/components/transaction/TransactionReviewView'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import { QuoteReviewChanges } from '@/popup/components/transaction/QuoteReviewChanges'
import { RouteProviderLabel } from '@/popup/components/transaction/RouteProviderLabel'
import {
  ConfidentialActivityView,
  type ConfidentialActivityDisplay,
  type ConfidentialActivityTarget
} from '@/popup/components/transaction/ConfidentialActivitySheet'
import { Button } from '@/popup/components/ui/button'
import {
  clusterNetworkFeeDetails,
  confidentialFundingClient,
  previewClusterFeeTier,
  previewClusterNetworkFeeTiers,
  type PrepareConfidentialFundingRequest
} from '@/popup/services/confidential-funding-client'
import { resolveManagedIntentsCatalog } from '@/popup/services/intents-asset-manager-client'
import { findSavedSwapToken, isSameSwapAsset } from '@/popup/services/swap-token-selection'
import {
  getSwapQuoteFailureMessage,
  getSwapQuoteNotice,
  NO_SWAP_ROUTE_NOTICE
} from '@/popup/services/swap-quote-error-message'
import { NearAccessKeyUnavailableNotice } from '@/popup/components/transaction/NearAccessKeyUnavailableNotice'
import { isNearAccessKeyUnavailableMessage } from '@/popup/services/near-access-key-unavailable'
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
import {
  canOpenShieldActivity,
  formatShieldQuoteTime,
  isUnsignedShieldTerminal,
  getZcashTokenPickerChain,
  listShieldFundingAssets,
  selectDefaultShieldWithdrawSource,
  shieldPortfolioBalances,
  shieldFundingSources,
  nearConfidentialHoldingSearchTerms,
  shieldFundingAvailableRaw,
  type ShieldFundingAsset,
  type ShieldTokenPickerItem
} from '@/popup/services/shield-transfer'
import {
  buildShieldDestinationPickerRows,
  buildShieldSwapRequest,
  buildShieldSwapPreviewRequest,
  formatShieldSwapPreviewRate,
  matchesShieldSwapReview,
  nativeZecDestinationKey,
  resolveShieldFormDisplayToken,
  shieldFormDisplaySymbol,
  shieldSwapFormAmountError,
  shieldSwapFormBalance,
  shieldSwapPickerChain
} from '@/popup/services/shield-swap-form'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import {
  buildShieldSwapZecSourceOption,
  type NativeZecSwapRow
} from '@/popup/services/shield-swap-zec-sources'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { confidentialQuoteTerms, shieldSwapPreviewTerms } from '@/popup/services/quote-review'

interface ShieldSwapProps {
  readonly amount: string
  readonly onChange: (action: SwapSessionAction) => void
  readonly nativeZecDestination: FundingSource | null
  readonly portfolio: PortfolioReadModel | null
  readonly portfolioLoading: boolean
  readonly rankingPrices: AssetPriceReadModel | null
  readonly tokens: readonly SwapToken[]
  readonly sharedPair?: SavedSwapTokenSelection

  readonly onRefreshPortfolio: () => Promise<void>
  readonly amountFocusToken?: number
  readonly onStateChange: (state: { readonly reviewing: boolean; readonly busy: boolean }) => void
  readonly onSelectNativeZecSwap: (
    source: FundingSource,
    destination?: RheaSwapToken,
    address?: string
  ) => void
  readonly nativeZecDestinations?: readonly FundingSourceOption[]
  readonly nativeZecSourceRows: readonly NativeZecSwapRow[]
}

export function ShieldSwapForm({
  amount: amountDraft,
  onChange,
  nativeZecDestination,
  portfolio: model,
  portfolioLoading,
  rankingPrices,
  tokens,
  sharedPair,

  onRefreshPortfolio,
  amountFocusToken,
  onStateChange,
  onSelectNativeZecSwap,
  nativeZecDestinations,
  nativeZecSourceRows
}: ShieldSwapProps) {
  const { t } = useTranslation()
  const amountErrorId = useId()
  const { navigate } = useNavigate()
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  const { activeAccount } = useActiveAccountNetworks()
  const account = resolveEffectiveActiveAccountIdentity({
    currentWalletId: walletId,
    currentAccountId: accountId,
    nativeAccount: activeAccount
  })
  const nearMessageKey = useNearMessageKeyFacts(activeAccount)
  const canManageNear = canAuthorizeNearConfidentialShield(
    activeAccount,
    network === 'mainnet',
    nearMessageKey
  )
  const zcashAccountEnabled =
    activeAccount?.networks.some(item => item.chain.family === 'zcash') ?? false
  const scopeKey = `${network}:${account?.walletId ?? ''}:${account?.accountId ?? ''}`
  const latestScope = useRef(scopeKey)
  latestScope.current = scopeKey
  const mounted = useRef(false)
  const status = model ? 'ready' : portfolioLoading ? 'loading' : 'error'
  const hidden = useSettingsStore(state => state.balancesHidden)
  const [evmMoveFee, setEvmMoveFee] = useState<EvmFeeSelection>({
    kind: 'tier',
    tier: 'standard'
  })
  const [displayFeeSelection, setDisplayFeeSelection] = useState<EvmFeeSelection>({
    kind: 'tier',
    tier: 'standard'
  })
  const slippage = useSwapPreferences(state => state.slippage)
  const slippageBps = Math.round(slippage * 100)
  const [picker, setPicker] = useState<'from' | 'to' | null>(null)
  const fromPickerReady = useTokenSelectorReady(picker === 'from')
  const toPickerReady = useTokenSelectorReady(picker === 'to')
  const managedAssets = useMemo(() => resolveManagedIntentsCatalog(tokens), [tokens])
  const [prepared, setPrepared] = useState<Readonly<{
    review: ConfidentialFundingReview
    request: PrepareConfidentialFundingRequest
    from: ShieldFundingAsset
    to: ShieldFundingAsset
    amount: string
    nativeZecFundingSource: FundingSource | null
  }> | null>(null)
  const [stationDraft, setStationDraft] = useState<Readonly<{
    request: PrepareConfidentialFundingRequest
    from: ShieldFundingAsset
    to: ShieldFundingAsset
    amount: string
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
  const [activeActivity, setActiveActivity] = useState<Readonly<{
    plan: ConfidentialActivityTarget
    display?: ConfidentialActivityDisplay
  }> | null>(null)
  const quoteReview = useQuoteReview()
  const [refreshingReview, setRefreshingReview] = useState(false)
  const [showReviewMore, setShowReviewMore] = useState(false)
  const cancelledPlanId = useRef<string | null>(null)
  const [busy, setBusy] = useState(false)
  const reviewRequestId = useRef(0)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const confirmationAttempt = useRef<string | null>(null)
  const hardware = activeAccount?.walletSource.kind === 'hardware'
  const {
    balances: heldBalances,
    spendableBalances: trustedBalances,
    loading: loadingBalances,
    connecting,
    error: balanceError,
    errorCode: balanceErrorCode,
    needsHardwareAuthorization,
    refreshBalances: loadBalances
  } = useShieldBalances({
    hardware,
    active: true,
    enabled: canManageNear,
    scope: account ? { network, keyDomainId: account.walletId, accountId: account.accountId } : null
  })

  useLayoutEffect(() => {
    onStateChange({
      reviewing: Boolean(prepared || stationDraft || activeActivity),
      busy
    })
  }, [prepared, stationDraft, activeActivity, busy, onStateChange])

  useLayoutEffect(() => () => onStateChange({ reviewing: false, busy: false }), [onStateChange])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const options = useMemo(
    () => listShieldFundingAssets(model, managedAssets, tokens, network, { swapCatalog: true }),
    [model, managedAssets, tokens, network]
  )
  const portfolioSpendableBalances = useMemo(
    () => shieldPortfolioBalances(model, 'spendableRaw'),
    [model]
  )
  const portfolioHeldBalances = useMemo(() => shieldPortfolioBalances(model), [model])
  const displayBalances = trustedBalances ?? portfolioSpendableBalances
  const destinationBalances = heldBalances ?? portfolioHeldBalances
  const balanceLoading = !displayBalances && loadingBalances
  const connectShieldRequired =
    hardware && (needsHardwareAuthorization || error === CONFIDENTIAL_SESSION_REQUIRED_ERROR)
  const actionError = error === CONFIDENTIAL_SESSION_REQUIRED_ERROR && hardware ? null : error
  const balanceNotice = !trustedBalances && !connectShieldRequired ? balanceError : null
  const sourceChoices = useMemo(() => {
    const funded = shieldFundingSources(options, displayBalances)
    const fundedIds = new Set(funded.map(asset => asset.asset.asset.id))
    return [...funded, ...options.filter(asset => !fundedIds.has(asset.asset.asset.id))]
  }, [options, displayBalances])
  const zecSourceOption = useMemo(
    () =>
      buildShieldSwapZecSourceOption({
        network,
        sources: sourceChoices,
        balances: displayBalances
      }),
    [network, sourceChoices, displayBalances]
  )
  const preferredSourceId = sharedPair?.tokenInId ?? null
  const preferredDestinationId = sharedPair?.tokenOutId ?? null
  const matchesAsset = (asset: ShieldFundingAsset, id: string) =>
    isSameSwapAsset(asset.asset.asset.id, id) || isSameSwapAsset(asset.managed.protocolAssetId, id)
  const defaultSource = selectDefaultShieldWithdrawSource(
    options,
    displayBalances,
    rankingPrices,
    network
  )
  const from = preferredSourceId
    ? (sourceChoices.find(asset => matchesAsset(asset, preferredSourceId)) ?? null)
    : balanceLoading || (!displayBalances && portfolioLoading)
      ? null
      : (sourceChoices.find(
          asset =>
            asset.asset.asset.id === defaultSource?.asset.asset.id &&
            asset.asset.asset.id !== preferredDestinationId
        ) ??
        sourceChoices.find(asset => asset.asset.asset.id !== preferredDestinationId) ??
        null)
  const ethereumUsdcContract = getEvmNetworkConfigs(network)
    .find(config => config.chainId === 'eip155:1')
    ?.usdcContract?.toLowerCase()
  const to = nativeZecDestination
    ? (options.find(asset => asset.managed.protocolAssetId === ZEC_ZCASH_ASSET) ?? null)
    : preferredDestinationId
      ? (options.find(asset => matchesAsset(asset, preferredDestinationId)) ?? null)
      : (options.find(
          asset =>
            asset.asset.asset.chainId === 'eip155:1' &&
            asset.asset.asset.namespace === 'erc20' &&
            asset.asset.asset.reference.toLowerCase() === ethereumUsdcContract &&
            asset.asset.asset.id !== from?.asset.asset.id
        ) ??
        options.find(
          asset =>
            asset.asset.asset.chainId === 'eip155:1' &&
            asset.asset.asset.kind === 'native' &&
            asset.asset.asset.id !== from?.asset.asset.id
        ) ??
        options.find(asset => asset.asset.asset.id !== from?.asset.asset.id) ??
        null)
  const fromToken = resolveShieldFormDisplayToken(tokens, from)
  const toToken = resolveShieldFormDisplayToken(tokens, to)
  const fromDisplaySymbol = shieldFormDisplaySymbol(from)
  const toDisplaySymbol = shieldFormDisplaySymbol(to)
  const decimals = from?.asset.metadata.decimals ?? fromToken?.decimals
  const amount = isAmountDraft(amountDraft, decimals) ? amountDraft : ''
  const fromPriceId = fromToken
    ? resolveCatalogPriceAssetId(fromToken, network, 'confidential')
    : from?.asset.asset.id
  const toPriceId = nativeZecDestination
    ? `${getZcashChainId(network)}/slip44:133`
    : toToken
      ? resolveCatalogPriceAssetId(toToken, network, 'confidential')
      : to?.asset.asset.id
  const prices = useAssetPrices(network, true, { kind: 'swap', assetIds: [fromPriceId, toPriceId] })
  const nativeZecRecipient =
    nativeZecDestination && zcashAccountEnabled
      ? nativeZecDestinations?.find(option => option.type === nativeZecDestination)?.address
      : undefined
  const sameAssetNativeDestination =
    nativeZecDestination !== null &&
    from !== null &&
    to !== null &&
    from.managed.protocolAssetId === to.managed.protocolAssetId
  const balance = shieldSwapFormBalance(from, displayBalances)
  const reference = (asset: ShieldFundingAsset) => ({
    assetId: asset.managed.protocolAssetId,
    symbol: shieldFormDisplaySymbol(asset) ?? asset.asset.metadata.symbol
  })
  const changeAmount = (value: string) => {
    if (!preferredSourceId && from)
      onChange({
        type: 'pair',
        from: reference(from),
        to: to && reference(to),
        selection: { kind: 'confidential', destination: nativeZecDestination }
      })
    onChange({ type: 'amount', value })
    setError(null)
  }
  const maximum = useMaximumSelection({
    scope: JSON.stringify([scopeKey, from?.asset.asset.id]),
    reserve: from
      ? {
          availableRaw: trustedBalances ? shieldFundingAvailableRaw(from, trustedBalances) : null,
          decimals: from.asset.metadata.decimals,
          payFeeFromAsset: false
        }
      : undefined,
    amount,
    onAmountChange: changeAmount
  })
  const amountError = shieldSwapFormAmountError(amount, from, trustedBalances ?? displayBalances, t)
  const visibleAmountError = balanceLoading ? null : amountError
  const validAmount = Boolean(amount && from && trustedBalances && !amountError)
  const draftKey = JSON.stringify([
    scopeKey,
    from?.asset.asset.id,
    to?.asset.asset.id,
    nativeZecDestination,
    nativeZecRecipient,
    amount,
    slippageBps,
    evmMoveFee,
    sameAssetNativeDestination ? canManageNear && validAmount : null
  ])
  const latestDraft = useRef({ key: draftKey, revision: 0 })
  if (latestDraft.current.key !== draftKey)
    latestDraft.current = { key: draftKey, revision: latestDraft.current.revision + 1 }
  const draftRevision = latestDraft.current.revision
  const reverseUnavailableReason =
    nativeZecDestination && !nativeZecRecipient ? t('swap.zcashAddressUnavailable') : null
  const nativeReverseSource = nativeZecDestination
    ? nativeZecSourceRows.find(
        row =>
          row.zcashFundingSource === nativeZecDestination &&
          row.option.address === nativeZecRecipient
      )
    : undefined
  const nativeReverseDestination =
    nativeReverseSource && from && fromToken
      ? confidentialDestinationFormToken(from, fromToken)
      : null
  const canReverseFromPicker = Boolean(
    !nativeZecDestination &&
    from &&
    to &&
    from.managed.protocolAssetId !== to.managed.protocolAssetId &&
    sourceChoices.some(asset => asset.asset.asset.id === to.asset.asset.id)
  )
  const canReverse = nativeZecDestination
    ? Boolean(nativeReverseSource && nativeReverseDestination)
    : canReverseFromPicker
  const canSelectConfidentialZec =
    nativeZecDestination !== null ||
    to?.managed.protocolAssetId !== ZEC_ZCASH_ASSET ||
    canReverseFromPicker
  const previewRequest = useMemo(() => {
    if (
      !account ||
      !canManageNear ||
      !from ||
      !to ||
      !amount ||
      (nativeZecDestination && !nativeZecRecipient)
    )
      return null
    try {
      return buildShieldSwapPreviewRequest({
        network,
        keyDomainId: account.walletId,
        accountId: account.accountId,
        from,
        to,
        amount,
        balances: trustedBalances,
        nativeZecRecipient,
        nativeZecFundingSource: nativeZecDestination ?? undefined,
        slippageBps
      })
    } catch {
      return null
    }
  }, [
    network,
    account?.walletId,
    account?.accountId,
    canManageNear,
    from,
    to,
    trustedBalances,
    amount,
    slippageBps,
    nativeZecDestination,
    nativeZecRecipient
  ])
  const {
    preview,
    loading: previewLoading,
    error: previewError,
    retry: retryPreview
  } = useConfidentialFundingPreview(previewRequest, scopeKey)
  const noRoute = Boolean(
    Number(amount) > 0 &&
    !portfolioLoading &&
    model &&
    tokens.length > 0 &&
    (!from || !to || (validAmount && !previewRequest && !reverseUnavailableReason))
  )
  const previewFailure = noRoute ? NO_SWAP_ROUTE_NOTICE : previewError
  const previewNotice = getSwapQuoteNotice(previewFailure, t)
  const errorMessage = getSwapQuoteNotice(error, t) ?? error
  const previewOutput =
    preview && to
      ? formatBaseUnitDecimalAmount(preview.amountOutRaw, to.asset.metadata.decimals)
      : null
  const switchAssets = () => {
    if (!from || !to || !canReverse) return
    if (nativeZecDestination) {
      if (nativeReverseSource && nativeReverseDestination) {
        onSelectNativeZecSwap(
          nativeReverseSource.zcashFundingSource,
          nativeReverseDestination,
          nativeReverseSource.option.address
        )
      }
      return
    }
    onChange({
      type: 'reverse',
      from: reference(from),
      to: reference(to),
      selection: { kind: 'confidential', destination: null }
    })
    setError(null)
  }
  const fromPrice = fromToken
    ? findCatalogPrice(prices, fromToken, network, 'confidential')?.priceUsd
    : undefined
  const toPrice = toToken
    ? findCatalogPrice(prices, toToken, network, 'confidential')?.priceUsd
    : undefined
  const { fromFiat, toFiat } = getSwapAmountValues({
    amountIn: amount,
    amountOut: previewOutput ?? '',
    tokenInPrice: fromPrice ? Number(fromPrice) : undefined,
    tokenOutPrice: toPrice ? Number(toPrice) : undefined
  })
  const fromPickerItems = useMemo((): readonly ShieldTokenPickerItem[] => {
    if (!fromPickerReady) return []
    const zecPrice = findAssetPrice(prices, `${getZcashChainId(network)}/slip44:133`)?.priceUsd
    const zecRows =
      canSelectConfidentialZec && zecSourceOption
        ? [
            {
              ...zecSourceOption,
              availableRaw: displayBalances ? zecSourceOption.availableRaw : undefined,
              displayBalance: displayBalances ? undefined : '—',
              priceUsd: zecPrice
            }
          ]
        : []
    const nonZecRows = sourceChoices
      .filter(
        asset =>
          asset.managed.protocolAssetId !== ZEC_ZCASH_ASSET &&
          (asset.managed.protocolAssetId !== to?.managed.protocolAssetId || canReverseFromPicker)
      )
      .map(asset =>
        Object.freeze({
          key: asset.asset.asset.id,
          assetId: asset.asset.asset.id,
          symbol: asset.asset.metadata.symbol,
          contractAddress: asset.asset.asset.reference,
          searchTerms: [
            asset.asset.metadata.name,
            asset.asset.asset.reference,
            ...nearConfidentialHoldingSearchTerms(asset.asset.asset.id)
          ],
          iconUrl: asset.asset.metadata.iconUrl,
          ...shieldSwapPickerChain(asset),
          availableRaw: displayBalances
            ? shieldFundingAvailableRaw(asset, displayBalances)
            : undefined,
          displayBalance: displayBalances ? undefined : '—',
          decimals: asset.asset.metadata.decimals,
          priceUsd: findAssetPrice(prices, asset.asset.asset.id)?.priceUsd ?? null
        })
      )
    return [...nativeZecSourceRows, ...zecRows, ...nonZecRows]
  }, [
    network,
    fromPickerReady,
    sourceChoices,
    to?.managed.protocolAssetId,
    canReverseFromPicker,
    canSelectConfidentialZec,
    zecSourceOption,
    displayBalances,
    prices,
    nativeZecSourceRows
  ])
  const fromPickerChain = from ? shieldSwapPickerChain(from) : undefined
  const toPickerChain = to ? shieldSwapPickerChain(to) : undefined
  const nativeDestinationChain = nativeZecDestination
    ? getZcashTokenPickerChain(network)
    : undefined
  const toPickerRows = useMemo(
    () =>
      toPickerReady
        ? buildShieldDestinationPickerRows({
            options,
            prices,
            balances: destinationBalances,
            network,
            source: from,
            nativeZecDestinations: zcashAccountEnabled ? nativeZecDestinations : undefined,
            nativeZecSourceRows
          })
        : [],
    [
      toPickerReady,
      options,
      prices,
      destinationBalances,
      network,
      from,
      zcashAccountEnabled,
      nativeZecDestinations,
      nativeZecSourceRows
    ]
  )
  const scopeStillCurrent = () => {
    const state = useWalletStore.getState()
    return (
      mounted.current &&
      latestScope.current === scopeKey &&
      state.currentWalletId === walletId &&
      state.currentAccountId === accountId &&
      state.currentNetwork === network
    )
  }
  const draftStillCurrent = () =>
    scopeStillCurrent() &&
    latestDraft.current.revision === draftRevision &&
    (previewRequest?.purpose !== 'same-asset-zec-swap' ||
      useWalletStore.getState().getCurrentAccount()?.addresses.shielded ===
        previewRequest.externalRecipient)
  const openActivity = (transactionId: string) => {
    if (!scopeStillCurrent() || !account) return
    const display: ConfidentialActivityDisplay | undefined = prepared
      ? {
          operation: 'swap',
          amount: prepared.amount,
          symbol: formatShieldSymbol(prepared.from.asset.metadata.symbol),
          receiveAmount: formatBaseUnitDecimalAmount(
            prepared.review.expectedOutputRaw,
            prepared.to.asset.metadata.decimals
          ),
          receiveSymbol: formatShieldSymbol(prepared.to.asset.metadata.symbol),
          network: prepared.request.externalRecipient
            ? 'NEAR Confidential → Zcash'
            : 'NEAR Confidential',
          recipient: prepared.request.externalRecipient
        }
      : undefined
    setPrepared(null)
    quoteReview.reset()
    onChange({ type: 'amount', value: '' })
    setUncertain(false)
    setError(null)
    setActiveActivity({
      plan: {
        network,
        keyDomainId: account.walletId,
        accountId: account.accountId,
        transactionId
      },
      display
    })
  }
  const connectShield = async () => {
    if (!connectShieldRequired || connecting || !scopeStillCurrent()) return
    setError(CONFIDENTIAL_SESSION_REQUIRED_ERROR)
    if ((await loadBalances(true)) && scopeStillCurrent()) {
      setError(current => (current === CONFIDENTIAL_SESSION_REQUIRED_ERROR ? null : current))
    }
  }
  const gasStationSupported = useGasStationSupport({
    chainId: from?.chain.chain.id,
    family: from?.chain.chain.family,
    sourceDomain: previewRequest?.sourceDomain ?? 'shield'
  })
  const nativeFeeAsset = from
    ? (model?.assets.find(
        asset => asset.asset.chainId === from.chain.chain.id && asset.asset.kind === 'native'
      ) ?? null)
    : null
  const sourceFeeSelectable = from?.chain.chain.family === 'evm'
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
    from &&
    (activeAccount?.networks
      .find(item => item.chain.id === from.chain.chain.id)
      ?.addresses.find(address => address.preferredForReceive)?.value ??
      '')
  const gas = useGasStationPayment({
    active: Boolean(prepared || stationDraft),
    intentKey: previewRequest ? JSON.stringify(previewRequest) : '',
    chainId: from?.chain.chain.id ?? ''
  })
  const stationFee = useGasStationFormFeeBalance({
    enabled: gasStationSupported && Boolean(displayedNetworkFee) && !busy,
    walletId: account?.walletId ?? null,
    networkMode: network,
    chainId: from?.chain.chain.id ?? '',
    feeAmountRaw:
      from?.chain.chain.family === 'near' && displayedNetworkFee
        ? nearGasStationPreviewFundingAmount({
            nativeBalance: nativeFeeRaw,
            nativePrincipal:
              from.asset.asset.kind === 'native' ? (previewRequest?.source.amountRaw ?? '0') : '0',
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
    from?.asset.asset.kind === 'token' &&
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
      !from ||
      !to ||
      !previewRequest ||
      !preview ||
      !nativeFeeAsset ||
      !sourceAddress ||
      busy
    )
      return
    setBusy(true)
    setError(null)
    try {
      const built = buildShieldSwapRequest({
        network,
        keyDomainId: account.walletId,
        accountId: account.accountId,
        from,
        to,
        amount,
        balances: trustedBalances,
        nativeZecRecipient,
        nativeZecFundingSource: nativeZecDestination ?? undefined,
        slippageBps
      })
      const request = gasStationSupported ? { ...built, feeSelection, stationPaysGas: true } : built
      const fee = cachedFee ?? (await confidentialFundingClient.previewSourceNetworkFee(request))
      if (!fee) {
        setBusy(false)
        await prepare()
        return
      }
      if (!areEvmFeeSelectionsEqual(feeSelection, evmMoveFee)) setEvmMoveFee(feeSelection)
      setDisplayFeeSelection(feeSelection)
      const reviewDraftKey = JSON.stringify([
        scopeKey,
        from?.asset.asset.id,
        to?.asset.asset.id,
        nativeZecDestination,
        nativeZecRecipient,
        amount,
        slippageBps,
        feeSelection,
        sameAssetNativeDestination ? canManageNear && validAmount : null
      ])
      const intentKey = JSON.stringify(request)
      const opened = gas.openReview(
        from.chain.chain.id.startsWith('near:')
          ? nearGasStationReviewDraft({
              intentKey,
              sourceAddress,
              nativeBalance: nativeFeeRaw,
              nativePrincipal: from.asset.asset.kind === 'native' ? request.source.amountRaw : '0',
              maximumNetworkFee: fee.raw,
              storageReserve: fee.storageReserveRaw,
              attachedDeposits: fee.attachedDepositsRaw,
              scope: JSON.stringify([
                network,
                account.walletId,
                account.accountId,
                from.chain.chain.id,
                sourceAddress
              ]),
              chainId: from.chain.chain.id,
              feeKey: `${intentKey}:${fee.raw}`
            })
          : {
              intentKey,
              sourceAddress,
              nativeBalance: nativeFeeRaw,
              nativePrincipal: from.asset.asset.kind === 'native' ? request.source.amountRaw : '0',
              maximumNetworkFee: fee.raw,
              l1FeeWei: fee.l1FeeWei,
              scope: JSON.stringify([
                network,
                account.walletId,
                account.accountId,
                from.chain.chain.id,
                sourceAddress
              ]),
              chainId: from.chain.chain.id,
              feeKey: `${intentKey}:${fee.raw}`
            }
      )
      if (!opened.ok) {
        setError(opened.error)
        return
      }
      quoteReview.begin(reviewDraftKey, shieldSwapPreviewTerms(preview, request.operation))
      quoteReview.stage(reviewDraftKey, {
        id: `station:${intentKey}:${fee.raw}`,
        terms: shieldSwapPreviewTerms(preview, request.operation),
        expiresAt: preview.expiresAt
      })
      setStationDraft({
        request,
        from,
        to,
        amount,
        preview,
        sourceNetworkFee: fee
      })
    } catch (cause) {
      setError(getSwapQuoteFailureMessage(cause))
    } finally {
      if (scopeStillCurrent()) setBusy(false)
    }
  }
  const prepare = async (feeSelection: EvmFeeSelection = displayFeeSelection) => {
    if (
      !account ||
      !canManageNear ||
      !from ||
      !to ||
      !trustedBalances ||
      !validAmount ||
      !previewRequest ||
      !preview ||
      preview.expiresAt <= Date.now() + 5_000 ||
      connectShieldRequired ||
      busy ||
      !draftStillCurrent()
    )
      return
    const requestId = ++reviewRequestId.current
    setBusy(true)
    setError(null)
    quoteReview.reset()
    try {
      const built = buildShieldSwapRequest({
        network,
        keyDomainId: account.walletId,
        accountId: account.accountId,
        from,
        to,
        amount,
        balances: trustedBalances,
        nativeZecRecipient,
        nativeZecFundingSource: nativeZecDestination ?? undefined,
        slippageBps
      })
      const request =
        gasStationSupported || from.chain.chain.family === 'evm'
          ? {
              ...built,
              feeSelection,
              ...(gasStationSupported ? { stationPaysGas: true } : {})
            }
          : built
      quoteReview.begin(draftKey, shieldSwapPreviewTerms(preview, request.operation))
      const review = await confidentialFundingClient.prepare(request)
      if (!draftStillCurrent()) {
        if (review.phase === 'prepared')
          void confidentialFundingClient.cancel(review.planId).catch(() => {})
        return
      }
      if (review.phase !== 'prepared') {
        openActivity(review.transactionId)
        return
      }
      if (!matchesShieldSwapReview(review, request)) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        throw new Error('Swap review changed. Try again.')
      }
      confirmationAttempt.current = null
      setUncertain(false)
      if (
        !quoteReview.stage(draftKey, {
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
        from,
        to,
        amount,
        nativeZecFundingSource: nativeZecDestination
      }
      setPrepared(pending)
      return pending
    } catch (cause) {
      if (draftStillCurrent()) {
        quoteReview.reset()
        setError(getSwapQuoteFailureMessage(cause))
      }
    } finally {
      if (scopeStillCurrent() && reviewRequestId.current === requestId) setBusy(false)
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
      setPrepared(null)
      quoteReview.reset()
      setUncertain(false)
      setError(t('swap.notStarted'))
      return 'failed'
    }
    return plan.phase === 'prepared' ? 'prepared' : 'pending'
  }
  const reviewRequest = prepared?.request ?? stationDraft?.request ?? null
  const reviewMatchesDraft =
    reviewRequest !== null &&
    previewRequest !== null &&
    (reviewRequest.purpose !== 'same-asset-zec-swap' || validAmount) &&
    JSON.stringify(fundingRequest ?? previewRequest) === JSON.stringify(reviewRequest)
  const refreshReview = async () => {
    if (!prepared || busy || uncertain || !canManageNear || !scopeStillCurrent()) return
    if (!reviewMatchesDraft || !draftStillCurrent()) {
      setError(t('swap.detailsChanged'))
      return
    }
    const requestId = ++reviewRequestId.current
    setBusy(true)
    setRefreshingReview(true)
    setError(null)
    const current = prepared
    try {
      if (
        confirmationAttempt.current === current.review.planId &&
        (await inspectPlan(current.review.planId)) !== 'prepared'
      )
        return
      if (!draftStillCurrent()) return
      if (cancelledPlanId.current !== current.review.planId) {
        await confidentialFundingClient.cancel(current.review.planId)
        cancelledPlanId.current = current.review.planId
      }
      if (!draftStillCurrent()) {
        setPrepared(previous =>
          previous?.review.planId === current.review.planId ? null : previous
        )
        if (reviewRequestId.current === requestId) {
          quoteReview.reset()
        }
        return
      }
      const review = await confidentialFundingClient.prepare(current.request)
      if (!draftStillCurrent()) {
        if (review.phase === 'prepared')
          void confidentialFundingClient.cancel(review.planId).catch(() => {})
        setPrepared(previous =>
          previous?.review.planId === current.review.planId ? null : previous
        )
        if (reviewRequestId.current === requestId) {
          quoteReview.reset()
        }
        return
      }
      if (review.phase !== 'prepared') {
        openActivity(review.transactionId)
        return
      }
      if (!matchesShieldSwapReview(review, current.request)) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        throw new Error('Swap review changed. Try again.')
      }
      if (
        !quoteReview.stage(draftKey, {
          id: JSON.stringify([review.planId, review.payloadFingerprint]),
          terms: confidentialQuoteTerms(review),
          expiresAt: review.expiresAt
        })
      ) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        setPrepared(previous =>
          previous?.review.planId === current.review.planId ? null : previous
        )
        if (reviewRequestId.current === requestId) quoteReview.reset()
        return
      }
      cancelledPlanId.current = null
      setPrepared({ ...current, review })
    } catch (cause) {
      if (draftStillCurrent()) {
        if (cancelledPlanId.current === current.review.planId) {
          setPrepared(null)
          quoteReview.reset()
        }
        setError(getSwapQuoteFailureMessage(cause))
      }
    } finally {
      if (scopeStillCurrent() && reviewRequestId.current === requestId) {
        setBusy(false)
        setRefreshingReview(false)
      }
    }
  }

  const changeShieldSwapFee = async (next: EvmFeeSelection) => {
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
    if (!prepared) {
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
        ...prepared.request,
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
      if (!matchesShieldSwapReview(review, request)) {
        void confidentialFundingClient.cancel(review.planId).catch(() => {})
        throw new Error('Swap review changed. Try again.')
      }
      const nextDraftKey = JSON.stringify([
        scopeKey,
        from?.asset.asset.id,
        to?.asset.asset.id,
        nativeZecDestination,
        nativeZecRecipient,
        amount,
        slippageBps,
        next,
        sameAssetNativeDestination ? canManageNear && validAmount : null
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
      setPrepared({ ...prepared, review, request })
    } catch (cause) {
      if (scopeStillCurrent()) {
        setPrepared(null)
        setError(getSwapQuoteFailureMessage(cause))
      }
    } finally {
      if (scopeStillCurrent()) setBusy(false)
    }
  }
  const changeShieldSwapPayer = async (next: 'token' | 'station') => {
    if (next === gas.payer || busy) return
    gas.setPayer(next)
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
    active: Boolean(prepared || stationDraft),
    refresh:
      reviewAccepted && reviewMatchesDraft && !busy && !uncertain && !error
        ? () => void refreshReview()
        : undefined,
    autoRefreshMs: 60_000
  })
  const cancelReview = async () => {
    if (stationDraft && !prepared) {
      gas.dismiss()
      setStationDraft(null)
      return
    }
    if (!prepared || busy || !scopeStillCurrent()) return
    setBusy(true)
    try {
      if (
        confirmationAttempt.current === prepared.review.planId &&
        (await inspectPlan(prepared.review.planId)) !== 'prepared'
      )
        return
      if (cancelledPlanId.current !== prepared.review.planId)
        await confidentialFundingClient.cancel(prepared.review.planId)
      if (!scopeStillCurrent()) return
      setPrepared(null)
      quoteReview.reset()
      setUncertain(false)
    } catch (cause) {
      if (scopeStillCurrent()) setError(classifyError(cause).userMessage)
    } finally {
      if (scopeStillCurrent()) setBusy(false)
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
          draft: stationConfirmSource.from.chain.chain.id.startsWith('near:')
            ? nearGasStationReviewDraft({
                intentKey,
                sourceAddress,
                nativeBalance: nativeFeeRaw,
                nativePrincipal:
                  stationConfirmSource.from.asset.asset.kind === 'native'
                    ? stationRequest.source.amountRaw
                    : '0',
                maximumNetworkFee: stationConfirmFee.raw,
                storageReserve: stationConfirmFee.storageReserveRaw ?? '0',
                attachedDeposits: stationConfirmFee.attachedDepositsRaw ?? '0',
                scope: JSON.stringify([
                  network,
                  account.walletId,
                  account.accountId,
                  stationConfirmSource.from.chain.chain.id,
                  sourceAddress
                ]),
                chainId: stationConfirmSource.from.chain.chain.id,
                feeKey
              })
            : {
                intentKey,
                sourceAddress,
                nativeBalance: nativeFeeRaw,
                nativePrincipal:
                  stationConfirmSource.from.asset.asset.kind === 'native'
                    ? stationRequest.source.amountRaw
                    : '0',
                maximumNetworkFee: stationConfirmFee.raw,
                l1FeeWei: 'l1FeeWei' in stationConfirmFee ? stationConfirmFee.l1FeeWei : undefined,
                scope: JSON.stringify([
                  network,
                  account.walletId,
                  account.accountId,
                  stationConfirmSource.from.chain.chain.id,
                  sourceAddress
                ]),
                chainId: stationConfirmSource.from.chain.chain.id,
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
            kind: 'swap',
            senderAddress: sourceAddress,
            recipientAddress: sourceAddress,
            recipientChainId: stationConfirmSource.to.chain.chain.id,
            assetId: stationConfirmSource.from.asset.asset.id,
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
      (!draftStillCurrent() ||
        !quoteReview.isAccepted(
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
          setError(t('swap.reviewAndRetry'))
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
      try {
        const state = await inspectPlan(currentPrepared.review.planId)
        if (!scopeStillCurrent()) return
        if (state === 'prepared') {
          setUncertain(false)
          setError(signingFailureMessage(cause) ?? classifyError(cause).userMessage)
        } else if (state === 'pending') {
          setUncertain(true)
          setError(t('swap.statusPending'))
        }
      } catch {
        if (scopeStillCurrent()) {
          setUncertain(true)
          setError(t('swap.statusUnavailable'))
        }
      }
    } finally {
      if (scopeStillCurrent()) setBusy(false)
    }
  }

  const finishActivity = useCallback(() => {
    setActiveActivity(null)
  }, [])
  const viewActivity = useCallback(() => {
    const transactionId = activeActivity?.plan.transactionId
    setActiveActivity(null)
    if (transactionId)
      navigate(`/?domain=shield&tab=activity&transactionId=${encodeURIComponent(transactionId)}`)
  }, [activeActivity?.plan.transactionId, navigate])

  if (activeActivity) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <ConfidentialActivityView
          plan={activeActivity.plan}
          display={activeActivity.display}
          onDone={finishActivity}
          onViewActivity={viewActivity}
        />
      </div>
    )
  }

  if (activeAccount && !canManageNear) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <TransactionNotice
          className="mx-4 mt-6"
          tone="muted"
          message={t('send.shieldUnavailable')}
        />
      </div>
    )
  }

  if (canManageNear && needsShieldHardwareTab(activeAccount?.walletSource.kind === 'hardware')) {
    const query = new URLSearchParams({
      balanceDomain: 'shield',
      provider: 'near-confidential',
      shieldZecSource: 'intents'
    })
    if (account) {
      query.set('sourceWalletId', account.walletId)
      query.set('sourceAccountId', account.accountId)
    }
    if (preferredSourceId) query.set('source', preferredSourceId)
    if (preferredDestinationId) query.set('destination', preferredDestinationId)
    if (nativeZecDestination) query.set('nativeZecDestination', nativeZecDestination)
    return <ShieldHardwareTabNotice path={`/swap?${query}`} />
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
            requiresDeposit: true,
            sourceAmountRaw: stationDraft.request.source.amountRaw,
            expectedOutputRaw: stationDraft.preview.amountOutRaw,
            minimumOutputRaw: stationDraft.preview.minimumOutputRaw,
            sourceAddress: sourceAddress || '',
            destinationAddress: '',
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
          from: stationDraft.from,
          to: stationDraft.to,
          amount: stationDraft.amount,
          nativeZecFundingSource: nativeZecDestination
        }
      : null)

  if (reviewPrepared) {
    const prepared = reviewPrepared
    const acceptLabel = quoteAcceptanceLabelFor(t, reviewDescription)
    const needsNewQuote = !uncertain && reviewExpired
    const confirmLabel =
      prepared.request.purpose === 'same-asset-zec-swap' ? t('send.confirm') : t('portfolio.swap')
    const primaryAction = localizedQuoteAction(t, {
      confirmLabel: uncertain ? t('send.checkStatus') : confirmLabel,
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
        !uncertain && reviewMatchesDraft && !error && !needsNewQuote && acceptLabel
          ? { label: acceptLabel, onClick: () => void quoteReview.accept(draftKey, reviewId) }
          : undefined
    })
    const output = formatBaseUnitDecimalAmount(
      prepared.review.expectedOutputRaw,
      prepared.to.asset.metadata.decimals
    )
    const minimum = formatBaseUnitAmount(
      prepared.review.minimumOutputRaw,
      prepared.to.asset.metadata.decimals
    )
    const quoteWithdrawFeeRaw =
      'quoteWithdrawFeeRaw' in prepared.review ? prepared.review.quoteWithdrawFeeRaw : undefined
    const feeAmount =
      !quoteWithdrawFeeRaw || quoteWithdrawFeeRaw === '0'
        ? null
        : formatBaseUnitDecimalAmount(quoteWithdrawFeeRaw, prepared.to.asset.metadata.decimals)
    const appFeeBps = prepared.review.quoteAppFeeBps ?? 0
    const currentRate = formatShieldSwapPreviewRate(
      prepared.amount,
      prepared.review.expectedOutputRaw,
      prepared.to.asset.metadata.decimals
    )
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <TransactionReviewView
          variant="figma"
          title={t('swap.confirmAction', { action: t('portfolio.swap') })}
          asset={{
            assetId: prepared.from.asset.asset.id,
            symbol: formatShieldSymbol(prepared.from.asset.metadata.symbol),
            icon: prepared.from.asset.metadata.iconUrl
          }}
          amount={prepared.amount}
          amountPrefix="−"
          network=""
          submissionDestination={{
            label: t('activity.expected'),
            content: (
              <AmountDisplay
                value={output}
                symbol={formatShieldSymbol(prepared.to.asset.metadata.symbol)}
              />
            )
          }}
          summary={
            <TransactionReviewExchangeSummary
              presentation="exchange"
              source={{
                asset: {
                  assetId: prepared.from.asset.asset.id,
                  symbol: formatShieldSymbol(prepared.from.asset.metadata.symbol),
                  icon: prepared.from.asset.metadata.iconUrl,
                  blockchain: shieldSwapPickerChain(prepared.from).badgeBlockchain
                },
                amount: prepared.amount
              }}
              destination={{
                asset: {
                  assetId: prepared.to.asset.asset.id,
                  symbol: formatShieldSymbol(prepared.to.asset.metadata.symbol),
                  icon: prepared.to.asset.metadata.iconUrl,
                  blockchain: shieldSwapPickerChain(prepared.to).badgeBlockchain
                },
                amount: output
              }}
              destinationLoading={refreshingReview}
            />
          }
          rows={[
            {
              label: t('send.provider'),
              content: <RouteProviderLabel router="near-confidential" />
            },
            ...(prepared.request.externalRecipient && prepared.nativeZecFundingSource
              ? [
                  {
                    label: t('send.recipient'),
                    showDuringSubmission: true,
                    content: (
                      <TransactionReviewParty
                        address={prepared.request.externalRecipient}
                        chain={{ name: 'Zcash', icon: 'zcash' }}
                        badge={<ZcashFundingBadge address={prepared.request.externalRecipient} />}
                      />
                    )
                  }
                ]
              : []),
            {
              label: t('swap.rate'),
              content: (
                <span className="inline-flex max-w-full flex-col items-end gap-0.5 tabular-nums">
                  <span>
                    1 {formatShieldSymbol(prepared.from.asset.metadata.symbol)} = {currentRate}{' '}
                    {formatShieldSymbol(prepared.to.asset.metadata.symbol)}
                  </span>
                </span>
              )
            },
            ...(prepared.review.sourceNetworkFee
              ? [
                  {
                    label: 'Network fee',
                    content: (
                      <NetworkFee
                        chainId={prepared.from.chain.chain.id}
                        family={prepared.from.chain.chain.family}
                        sourceDomain={previewRequest?.sourceDomain ?? 'shield'}
                        preview={
                          nativeFeeAsset
                            ? createGasStationPreview({
                                walletId: account?.walletId ?? null,
                                accountId: account?.accountId ?? null,
                                networkMode: network,
                                chainId: prepared.from.chain.chain.id,
                                feeSelection: displayFeeSelection,
                                feePreview: {
                                  amountRaw:
                                    displayedNetworkFee?.raw ??
                                    prepared.review.sourceNetworkFee.raw,
                                  loading: busy,
                                  details: clusterNetworkFeeDetails(
                                    displayedNetworkFee ?? prepared.review.sourceNetworkFee
                                  )
                                },
                                nativeDecimals: nativeFeeAsset.metadata.decimals,
                                nativeSymbol: formatSymbol(nativeFeeAsset.metadata.symbol),
                                payer: gas.payer,
                                onPayerChange: next => void changeShieldSwapPayer(next),
                                onSelectSpeed: tier =>
                                  void changeShieldSwapFee({ kind: 'tier', tier }),
                                onFeeSelectionChange: changeShieldSwapFee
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
                        onTierChange={tier => void changeShieldSwapFee({ kind: 'tier', tier })}
                        onSelectionChange={changeShieldSwapFee}
                        loadTierPreviews={() =>
                          fundingRequest
                            ? previewClusterNetworkFeeTiers(
                                fundingRequest,
                                evmMoveFee.kind === 'tier' ? evmMoveFee.tier : undefined
                              )
                            : Promise.resolve({})
                        }
                        fallback={
                          prepared.from.chain.chain.family === 'evm' ? (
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
                                void changeShieldSwapFee({ kind: 'tier', tier })
                              }
                              onSelectionChange={changeShieldSwapFee}
                            />
                          ) : undefined
                        }
                      />
                    )
                  }
                ]
              : []),
            {
              label: t('swap.minimumTransfer'),
              content: refreshingReview ? (
                <span className="inline-block h-4 w-24 animate-pulse rounded bg-card" />
              ) : (
                <AmountDisplay
                  value={minimum}
                  symbol={formatShieldSymbol(prepared.to.asset.metadata.symbol)}
                />
              )
            },
            ...(showReviewMore
              ? [
                  ...(appFeeBps > 0 || feeAmount !== null
                    ? [
                        {
                          label: t('send.fee'),
                          content: (
                            <>
                              {appFeeBps > 0 && (
                                <QuoteFeeAmount
                                  sourceAmountRaw={prepared.review.sourceAmountRaw}
                                  decimals={prepared.from.asset.metadata.decimals}
                                  symbol={prepared.from.asset.metadata.symbol}
                                  bps={appFeeBps}
                                />
                              )}
                              {appFeeBps > 0 && feeAmount !== null && ' + '}
                              {feeAmount !== null && (
                                <AmountDisplay
                                  value={feeAmount}
                                  symbol={formatShieldSymbol(prepared.to.asset.metadata.symbol)}
                                  profile="fee"
                                />
                              )}
                            </>
                          )
                        }
                      ]
                    : []),
                  {
                    label: t('swap.slippage'),
                    content: `${(prepared.request.slippageBps / 100).toString()}%`
                  },
                  {
                    label: t('swap.usedAccount'),
                    content: activeAccount?.accountDisplayName ?? '—'
                  },
                  ...(prepared.review.quoteTimeEstimateSeconds === undefined
                    ? []
                    : [
                        {
                          label: t('swap.estimatedTime'),
                          content: formatShieldQuoteTime(
                            prepared.review.quoteTimeEstimateSeconds,
                            t
                          )
                        }
                      ])
                ]
              : [])
          ]}
          quoteChanges={
            !refreshingReview && !needsNewQuote && !error && !uncertain ? (
              <QuoteReviewChanges
                changes={reviewDescription.changes}
                output={{
                  decimals: prepared.to.asset.metadata.decimals,
                  symbol: formatShieldSymbol(prepared.to.asset.metadata.symbol)
                }}
              />
            ) : undefined
          }
          afterRows={
            <div className="pt-3">
              <div className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setShowReviewMore(value => !value)}
                  aria-expanded={showReviewMore}
                  className="inline-flex min-h-8 items-center gap-1 text-sm text-muted hover:text-foreground"
                >
                  {showReviewMore ? t('swap.showLess') : t('swap.showMore')}
                  <Icon
                    icon={showReviewMore ? 'lucide:chevron-up' : 'lucide:chevron-down'}
                    width={14}
                  />
                </button>
              </div>
            </div>
          }
          error={
            isNearAccessKeyUnavailableMessage(error) ? (
              <NearAccessKeyUnavailableNotice message={error} className="mt-3" />
            ) : error || (needsNewQuote && !refreshingReview) ? (
              <TransactionNotice
                className="mt-3"
                message={errorMessage || t('swap.quoteExpired')}
                tone={error ? 'error' : 'muted'}
              />
            ) : gasBalanceNotice ? (
              <TransactionNotice className="mt-3" message={gasBalanceNotice} tone="warning" />
            ) : undefined
          }
          {...primaryAction}
          confirming={busy}
          submitting={
            busy &&
            !refreshingReview &&
            (confirmationAttempt.current === prepared.review.planId ||
              gas.fundingPhase === 'funding')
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

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-2">
        <SwapAssetCard
          direction="From"
          token={fromToken}
          fallbackAssetId={preferredSourceId ?? undefined}
          fallbackSymbol={
            findSavedSwapToken(tokens, preferredSourceId)?.symbol ?? sharedPair?.tokenInSymbol
          }
          displaySymbol={fromDisplaySymbol}
          tokenBadgeBlockchain={fromPickerChain?.badgeBlockchain}
          tokenNetworkLabel="NEAR Confidential"
          amount={amountDraft}
          decimals={decimals}
          fiatValue={fromPrice ? fromFiat : ''}
          balance={hidden ? '••••' : (balance ?? '—')}
          balanceLoading={!hidden && balanceLoading}
          tokenSelectDisabled={tokens.length === 0}
          onTokenSelect={() => setPicker('from')}
          tokenSelectLocked={busy}
          amountFocusToken={amountFocusToken}
          autoFocusAmount
          onAmountChange={changeAmount}
          amountErrorId={visibleAmountError ? amountErrorId : undefined}
          onMaxClick={maximum.selectMaximum}
          maxDisabled={busy || connecting || maximum.selectableAmount === null}
          maxDisabledReason={!trustedBalances ? t('swap.refreshShield') : t('swap.noBalance')}
        />
        <SwapDestinationPanel
          canSwitchAssets={Boolean(!busy && from && to && canReverse)}
          reverseUnavailableReason={
            canReverse ? undefined : (reverseUnavailableReason ?? t('swap.reverseUnavailable'))
          }
          onSwitchAssets={switchAssets}
          token={toToken}
          fallbackAssetId={preferredDestinationId ?? undefined}
          fallbackSymbol={
            findSavedSwapToken(tokens, preferredDestinationId)?.symbol ?? sharedPair?.tokenOutSymbol
          }
          displaySymbol={toDisplaySymbol}
          tokenBadgeBlockchain={
            nativeDestinationChain?.badgeBlockchain ?? toPickerChain?.badgeBlockchain
          }
          tokenNetworkLabel={nativeDestinationChain?.chainName ?? 'NEAR Confidential'}
          zcashFundingSource={nativeZecDestination ?? undefined}
          accountAddress={nativeZecRecipient}
          amount={previewOutput ?? ''}
          fiatValue={toPrice ? toFiat : ''}
          onTokenSelect={() => setPicker('to')}
          tokenSelectDisabled={tokens.length === 0}
          tokenSelectLocked={busy}
          isAmountLoading={previewLoading}
        />
        {preview && from && to && previewOutput && (
          <SwapProviderCard
            slippage={slippage}
            providerName="near-confidential"
            outputAmount={previewOutput}
            outputSymbol={to.asset.metadata.symbol}
            details={
              preview.appFeeBps !== undefined || preview.timeEstimateSeconds !== undefined ? (
                <div className="mt-1.5 space-y-1.5 text-muted">
                  {preview.appFeeBps !== undefined && previewRequest && (
                    <div className="flex items-center justify-between gap-2">
                      <span>{t('send.fee')}</span>
                      <span className="text-right text-foreground">
                        <QuoteFeeAmount
                          sourceAmountRaw={previewRequest.source.amountRaw}
                          decimals={from.asset.metadata.decimals}
                          symbol={from.asset.metadata.symbol}
                          bps={preview.appFeeBps}
                        />
                      </span>
                    </div>
                  )}
                  {preview.timeEstimateSeconds !== undefined && (
                    <div className="flex items-center justify-between gap-2">
                      <span>{t('send.estimatedTime')}</span>
                      <span className="text-foreground">
                        {formatShieldQuoteTime(preview.timeEstimateSeconds, t)}
                      </span>
                    </div>
                  )}
                </div>
              ) : undefined
            }
          />
        )}
        {balanceErrorCode === 'access_key_unavailable' ? (
          <NearAccessKeyUnavailableNotice message={balanceError} className="mt-3" />
        ) : isNearAccessKeyUnavailableMessage(actionError) ? (
          <NearAccessKeyUnavailableNotice message={actionError} className="mt-3" />
        ) : actionError || balanceNotice ? (
          <TransactionNotice
            className="mt-3"
            tone={
              actionError === NO_SWAP_ROUTE_NOTICE ? 'muted' : actionError ? 'error' : 'warning'
            }
            message={
              getSwapQuoteNotice(actionError, t) ??
              classifyError(actionError || balanceNotice, { source: from?.asset.metadata.symbol })
                .userMessage
            }
            onRetry={!actionError && balanceNotice ? () => void loadBalances() : undefined}
            retrying={connecting}
          />
        ) : status === 'error' && tokens.length === 0 && trustedBalances ? (
          <TransactionNotice
            className="mt-3"
            message={t('swap.shieldAssetsUnavailable')}
            onRetry={() => void onRefreshPortfolio()}
          />
        ) : visibleAmountError ? (
          <TransactionNotice
            id={amountErrorId}
            className="mt-3"
            tone="warning"
            role="alert"
            message={visibleAmountError}
          />
        ) : isNearAccessKeyUnavailableMessage(previewError) ? (
          <NearAccessKeyUnavailableNotice message={previewError} className="mt-3" />
        ) : !previewLoading && (noRoute || previewError) ? (
          <TransactionNotice
            className="mt-3"
            tone={previewNotice ? 'muted' : 'warning'}
            message={
              previewNotice ??
              classifyError(previewError, { source: from?.asset.metadata.symbol }).userMessage
            }
            onRetry={previewFailure === NO_SWAP_ROUTE_NOTICE ? undefined : retryPreview}
          />
        ) : null}
      </div>
      <div className="page-footer">
        <Button
          size="wallet"
          className="w-full disabled:bg-card disabled:text-muted disabled:opacity-100"
          isLoading={
            connectShieldRequired
              ? connecting
              : busy || (validAmount && Boolean(previewRequest) && previewLoading)
          }
          disabled={
            connectShieldRequired
              ? connecting || busy
              : !canManageNear ||
                !trustedBalances ||
                !from ||
                !to ||
                !validAmount ||
                !previewRequest ||
                !preview ||
                previewLoading ||
                busy
          }
          onClick={() => {
            void (connectShieldRequired
              ? connectShield()
              : gasStationSupported && gas.payer === 'station'
                ? openStationReview()
                : prepare())
          }}
        >
          {connectShieldRequired ? t('dapp.connect') : t('portfolio.swap')}
        </Button>
      </div>
      {picker === 'to' && (
        <TokenSelectorDialog open onOpenChange={open => !open && setPicker(null)}>
          <ShieldTokenPicker
            rows={toPickerRows}
            spotPriceNetwork={network}
            policy="grouped"
            balancesHidden={hidden}
            loading={!toPickerReady}
            emptyMessage={t('common.noTokens')}
            selectedKey={
              nativeZecDestination
                ? nativeZecDestinationKey(nativeZecDestination)
                : to?.asset.asset.id
            }
            onSelect={row => {
              const target = options.find(asset =>
                row.kind === 'native-zec'
                  ? asset.managed.protocolAssetId === ZEC_ZCASH_ASSET
                  : asset.asset.asset.id === row.key
              )
              if (!target) return
              onChange({
                type: 'pair',
                from: from && reference(from),
                to: reference(target),
                keepAmount: true,
                selection: {
                  kind: 'confidential',
                  destination: row.kind === 'native-zec' ? row.fundingSource : null
                }
              })
              setError(null)
              setPicker(null)
            }}
          />
        </TokenSelectorDialog>
      )}
      <TokenSelectorDialog open={picker === 'from'} onOpenChange={open => !open && setPicker(null)}>
        {picker === 'from' && (
          <ShieldTokenPicker
            rows={fromPickerItems}
            spotPriceNetwork={network}
            policy="grouped"
            balancesHidden={hidden}
            loading={!fromPickerReady || status === 'loading'}
            selectedKey={from?.asset.asset.id}
            onSelect={({ key }) => {
              const target = nativeZecDestination ? from : to
              const targetToken = nativeZecDestination ? fromToken : toToken
              const nativeDestination =
                target && targetToken
                  ? (confidentialDestinationFormToken(target, targetToken) ?? undefined)
                  : undefined
              const nativeSource = nativeZecSourceRows.find(row => row.key === key)
              if (nativeSource) {
                onSelectNativeZecSwap(
                  nativeSource.zcashFundingSource,
                  nativeDestination,
                  nativeSource.option.address
                )
              } else {
                if (canReverseFromPicker && key === to?.asset.asset.id) {
                  switchAssets()
                  setPicker(null)
                  return
                }
                const source = sourceChoices.find(asset => asset.asset.asset.id === key)
                if (!source) return
                onChange({
                  type: 'pair',
                  from: reference(source),
                  to: to && reference(to),
                  selection: { kind: 'confidential', destination: nativeZecDestination }
                })
                setError(null)
              }
              setPicker(null)
            }}
          />
        )}
      </TokenSelectorDialog>
    </div>
  )
}
