import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { RheaSwapToken } from '@/services/swap/rhea'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { ZEC_DECIMALS } from '@/config/wallet'
import { findAssetPrice } from '@/core/prices'
import { findCatalogPrice } from '@/services/tokens/catalog-price-identity'
import {
  formatBaseUnitDecimalAmount,
  isAmountDraft,
  parseDisplayUnitAmount
} from '@/lib/number-format'
import { useSwapPreferences } from '@/store/swap-store'
import { useSettingsStore } from '@/store/settings-store'
import {
  resolveNativeShieldDestination,
  presentSharedSwapPair,
  resolveSharedSwapPair
} from '@/services/swap/swap-token-selection'
import { isSameSwapAsset } from '@/core/transactions/rhea-swap-asset-identity'
import { useSwapState } from '@/popup/hooks/useSwapState'
import { useSwapPageSession } from '@/popup/pages/swap/hooks/use-swap-page-session'
import { useNativeZecSwapQuote } from '@/popup/hooks/useNativeZecSwapQuote'
import { useQuoteOutput } from '@/popup/hooks/useRheaSwapQuote'
import type { PrepareNativeZecIntentsSwapInput } from '@/core/transactions/native-zec-intents-swap'
import { useSwapDepositFee } from '@/popup/hooks/useFeeEstimate'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { useConfidentialFundingPreview } from '@/popup/hooks/useConfidentialFundingPreview'
import { useShieldBalances } from '@/popup/hooks/useShieldBalances'
import { shieldProviders } from '@/services/shield/provider-registry'
import { buildAccountKey } from '@/core/wallet/account-scope'
import { isPortfolioModelForScope } from '@/core/portfolio/recovery'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import {
  confidentialDestinationFormToken,
  resolveNativeZecIntentsDestination
} from '@/services/workflows/shield-swap'
import { type SwapSession } from '@/services/swap/swap-page-model'
import { swapTokenCatalogClient } from '@/services/tokens/swap-token-catalog-client'
import { resolveManagedIntentsCatalog } from '@/services/tokens/intents-asset-manager-client'
import {
  listShieldFundingAssets,
  shieldFundingSources,
  shieldPortfolioBalances,
  shieldFundingAvailableRaw,
  nearConfidentialHoldingSearchTerms,
  type ShieldTokenPickerItem
} from '@/services/shield/transfer'
import {
  buildShieldSwapPreviewRequest,
  buildShieldDestinationPickerRows,
  nativeZecDestinationKey,
  resolveConfidentialSwapPair,
  resolveShieldFormDisplayToken,
  shieldSwapFormAmountError,
  shieldSwapFormBalance,
  shieldSwapPickerChain,
  shieldSwapReference
} from '@/services/shield/swap-form'
import {
  buildShieldSwapZecSourceOption,
  buildZcashSwapRows
} from '@/services/shield/swap-zec-sources'
import {
  canAuthorizeNearConfidentialShield,
  nearShieldKeyUnsupported
} from '@/services/shield/login'
import { needsShieldHardwareTab } from '@/popup/lib/wallet-tab'
import { getSwapAmountValues } from '@/services/swap/swap-estimate'
import { CONFIDENTIAL_SESSION_REQUIRED_ERROR } from '@/services/shield'
import { createInitialProductChainRegistry, getZcashChainId } from '@/core/chains/registry'
import { useTranslation } from '@/i18n'
import { useSwapAccount, useSwapWorkflowState } from '@/popup/pages/swap/swap-state'
import { useBalanceTransferEstimate } from '@/popup/hooks/useBalanceTransferEstimate'
import {
  clusterNetworkFeeDetails,
  confidentialFundingClient,
  previewClusterFeeTier
} from '@/services/shield/funding/client'
import { nearGasStationPreviewFundingAmount } from '@/services/gas-station/requirement'
import {
  resolveGasPayerBalanceNotice,
  useGasStationFormFeeBalance,
  useGasStationSupport
} from '@/popup/pages/gas-station/gas-panel'
import { getTransferDomainBalanceRaw } from '@/services/portfolio/asset-domains'
import { formatBaseUnitAmount } from '@/lib/number-format'
import { formatSymbol } from '@/lib/format'
import { previewFeeZats, selectDepositFee } from '@/core/zcash/fee-policy'
import { resolveZcashTransferAvailability } from '@/services/send/transfer-availability'
import { getFundingAmountError } from '@/core/wallet/funding-balance'
import { getFundingAmountErrorCopy } from '@/services/send/zcash-send-validation'
import { isOrdinaryZcashSwapAmountInsufficient } from '@/services/swap/swap-page-model'
import type { FundingSource } from '@/types'

export function usePrivateSwap(
  entry: SwapSession | null,
  active: boolean,
  shieldSource: FundingSource | 'intents' | null
) {
  const { t } = useTranslation()
  const patch = useSwapWorkflowState(state => state.patch)
  const privatePath = useSwapWorkflowState(state => state.privatePath)
  const viewStep = useSwapWorkflowState(state => state.viewStep)
  const picker = useSwapWorkflowState(state => state.picker)
  const amountDraft = useSwapWorkflowState(state => state.amountDraft)
  const slippagePref = useSwapPreferences(state => state.slippage)
  const feeTier = useSettingsStore(state => state.feeTier)
  const {
    currentNetwork,
    activeAccount,
    accountError,
    walletId,
    accountId,
    preferenceScope,
    walletSourcesScope,
    portfolioSnapshot,
    portfolio,
    zcashBalance,
    enabledChains,
    depositCapabilities,
    nearMessageKey,
    zcashOptions
  } = useSwapAccount()
  const nativeActive = active && privatePath === 'native-zec'
  const confidentialActive = active && privatePath === 'confidential'
  const session = useSwapPageSession(active ? preferenceScope : null)
  const scopeKey = useSwapWorkflowState(state => state.scopeKey)
  useEffect(() => {
    if (!active) return
    if (session.state.domain !== 'shield') session.dispatch({ type: 'domain', domain: 'shield' })
    if (entry?.selection && !session.state.selection) {
      session.dispatch({ type: 'funding', selection: entry.selection })
    }
  }, [
    active,
    entry?.selection,
    scopeKey,
    session.dispatch,
    session.state.domain,
    session.state.selection
  ])
  const sequence = useRef(0)
  const [catalog, setCatalog] = useState<readonly RheaSwapToken[]>([])
  const [settledCatalogScope, setSettledCatalogScope] = useState<string | null>(null)
  const catalogLoading = !walletSourcesScope || settledCatalogScope !== walletSourcesScope
  const [catalogTick, setCatalogTick] = useState(0)
  const [refreshTick, setRefreshTick] = useState(0)
  const [params] = useSearchParams()
  const requestedAssetId = params.get('assetId') ?? params.get('source')
  const requestedDestinationAssetId = params.get('destination')
  const entryNativeZecDestination =
    entry?.selection?.kind === 'confidential' ? entry.selection.destination : null
  const [nativeZecDestination, setNativeZecDestination] = useState<FundingSource | null>(
    entryNativeZecDestination
  )
  const [fromId, setFromId] = useState<string | null>(requestedAssetId)
  const [toId, setToId] = useState<string | null>(requestedDestinationAssetId)
  useEffect(() => {
    if (!active) return
    setNativeZecDestination(entryNativeZecDestination)
    setFromId(requestedAssetId)
    setToId(requestedDestinationAssetId)
  }, [
    active,
    entryNativeZecDestination,
    preferenceScope,
    requestedAssetId,
    requestedDestinationAssetId,
    scopeKey
  ])

  useEffect(() => {
    if (!active || !walletSourcesScope) {
      setSettledCatalogScope(null)
      setCatalog([])
      return
    }
    let cancelled = false
    let refreshed = false
    setSettledCatalogScope(null)
    void swapTokenCatalogClient
      .readCached()
      .then(tokens => {
        if (!cancelled && !refreshed && tokens.length > 0) {
          setCatalog(tokens as readonly RheaSwapToken[])
        }
      })
      .catch(() => {})
    void swapTokenCatalogClient
      .refresh()
      .then(tokens => {
        refreshed = true
        if (!cancelled) setCatalog(tokens as readonly RheaSwapToken[])
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSettledCatalogScope(walletSourcesScope)
      })
    return () => {
      cancelled = true
    }
  }, [active, catalogTick, walletSourcesScope])

  const nativeChains = useMemo(
    () => createInitialProductChainRegistry(currentNetwork).list(),
    [currentNetwork]
  )
  const swap = useSwapState(
    nativeActive && session.hydrated ? preferenceScope : null,
    {
      catalogScope: walletSourcesScope,
      allowSameZecAssetPair: nativeActive,
      sourceAssetId: requestedAssetId,
      destinationAssetId: requestedDestinationAssetId,
      enabledChains: nativeActive ? nativeChains : enabledChains,
      defaultSourceChainId: nativeActive ? getZcashChainId(currentNetwork) : undefined,
      enabledChainsError: accountError
    },
    currentNetwork,
    nativeActive,
    session
  )

  const prices = useAssetPrices(currentNetwork, active)
  const walletZecPrice = findAssetPrice(
    prices,
    `${getZcashChainId(currentNetwork)}/slip44:133`
  )?.priceUsd
  const { sources: zecSourceRows } = useMemo(
    () => buildZcashSwapRows(zcashOptions, zcashBalance, currentNetwork, walletZecPrice),
    [currentNetwork, walletZecPrice, zcashBalance, zcashOptions]
  )
  const fundingSource =
    session.state.selection?.kind === 'native-zec'
      ? session.state.selection.fundingSource
      : shieldSource && shieldSource !== 'intents'
        ? shieldSource
        : ('shielded' as const)
  const sourceContext = {
    account: activeAccount,
    network: currentNetwork,
    facts: nearMessageKey,
    scope:
      walletId && accountId
        ? { walletId, accountId, accountKey: buildAccountKey(currentNetwork, walletId, accountId) }
        : null
  }
  const selectedOption = nativeActive
    ? shieldProviders['zcash-shield'].selectSwapSource(
        {
          ...sourceContext,
          enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__
        },
        zecSourceRows.map(row => row.option),
        fundingSource,
        session.state.selection?.kind === 'native-zec' ? session.state.selection.address : undefined
      )
    : null
  const selectedZecSource = zecSourceRows.find(row => row.option === selectedOption)
  const managedAssets = useMemo(() => resolveManagedIntentsCatalog(catalog), [catalog])
  const nativeConfidentialDestinations = useMemo(
    () =>
      nativeActive
        ? listShieldFundingAssets(portfolio, managedAssets, catalog, currentNetwork, {
            confidentialDestination: true,
            swapCatalog: true
          })
        : [],
    [catalog, managedAssets, nativeActive, currentNetwork, portfolio]
  )
  const nativeDestinationTokens = useMemo(() => {
    const byId = new Map(catalog.map(token => [token.assetId, token]))
    return nativeConfidentialDestinations.flatMap(asset => {
      const token = byId.get(asset.managed.protocolAssetId)
      const formToken = token ? confidentialDestinationFormToken(asset, token) : null
      return formToken ? [formToken] : []
    })
  }, [catalog, nativeConfidentialDestinations])

  const nativeDestinationScope =
    nativeActive && preferenceScope
      ? JSON.stringify([preferenceScope, requestedDestinationAssetId])
      : null
  const [initializedDestinationScope, setInitializedDestinationScope] = useState<string | null>(
    null
  )
  const restoringDestination = initializedDestinationScope !== nativeDestinationScope
  const awaitingDestination =
    !session.hydrated ||
    !swap.selectionReady ||
    (restoringDestination &&
      (catalogLoading || !portfolioSnapshot.settled || nativeDestinationTokens.length > 0))
  useEffect(() => {
    if (!nativeDestinationScope) {
      setInitializedDestinationScope(null)
      return
    }
    if (!session.hydrated || !swap.selectionReady) return
    if (!swap.isZecSource) {
      const zec = swap.getNativeZecSource()
      if (zec) swap.selectTokenIn(zec, false)
      return
    }
    if (!nativeDestinationTokens.length) return
    const current =
      swap.tokenOut &&
      resolveNativeZecIntentsDestination(
        swap.tokenOut,
        portfolio,
        currentNetwork,
        managedAssets,
        catalog,
        nativeConfidentialDestinations
      )
    const selected = resolveNativeShieldDestination({
      tokens: nativeDestinationTokens,
      currentAssetId: current?.assetId,
      requestedAssetId: requestedDestinationAssetId,
      savedAssetId: session.saved?.tokenOutId,
      restoring: restoringDestination,
      catalogSettled: !catalogLoading,
      portfolioSettled: portfolioSnapshot.settled,
      restrictedDestinations: depositCapabilities.zcash.restrictedDestinations
    })
    if (!selected) return
    setInitializedDestinationScope(nativeDestinationScope)
    if (
      swap.tokenOut?.assetId !== selected.assetId ||
      (swap.tokenOut.isDisplaySeed && !selected.isDisplaySeed)
    )
      swap.selectTokenOutForFlow(selected)
  }, [
    nativeDestinationScope,
    session.hydrated,
    swap,
    nativeDestinationTokens,
    portfolio,
    currentNetwork,
    managedAssets,
    catalog,
    nativeConfidentialDestinations,
    requestedDestinationAssetId,
    session.saved?.tokenOutId,
    restoringDestination,
    catalogLoading,
    portfolioSnapshot.settled,
    depositCapabilities.zcash.restrictedDestinations
  ])

  const nativeRequest = useMemo(() => {
    if (
      !nativeActive ||
      awaitingDestination ||
      !swap.selectionReady ||
      !swap.isZecSource ||
      !swap.tokenOut ||
      !swap.amountIn ||
      !walletId ||
      !accountId ||
      !selectedZecSource ||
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
        managedAssets,
        catalog,
        nativeConfidentialDestinations
      )
      if (!destination || !selectedZecSource.refundAddress) return null
      const input: PrepareNativeZecIntentsSwapInput = {
        network: currentNetwork,
        walletId: walletId,
        accountId: accountId,
        amountZats,
        destination,
        refundAddress: selectedZecSource.refundAddress,
        slippageBps: Math.round(swap.slippage * 100),
        recipientType: 'CONFIDENTIAL_INTENTS',
        userAction: 'swap',
        fundingSource,
        ...(selectedZecSource.quoteSourceAddress
          ? { sourceAddress: selectedZecSource.quoteSourceAddress }
          : {})
      }
      return {
        scope: JSON.stringify([walletSourcesScope, input]),
        key: JSON.stringify([walletSourcesScope, input, refreshTick]),
        input
      }
    } catch {
      return null
    }
  }, [
    awaitingDestination,
    catalog,
    fundingSource,
    managedAssets,
    nativeActive,
    nativeConfidentialDestinations,
    portfolio,
    refreshTick,
    selectedZecSource,
    currentNetwork,
    walletId,
    accountId,
    walletSourcesScope,
    swap.amountIn,
    swap.isZecSource,
    swap.selectionReady,
    swap.slippage,
    swap.tokenOut
  ])

  const updateQuote = useQuoteOutput(swap, patch)
  const nativeQuoteState = useNativeZecSwapQuote({
    active: nativeActive && swap.isZecSource,
    request: nativeRequest ? { key: nativeRequest.key, input: nativeRequest.input } : null,
    outputDecimals: swap.tokenOut?.decimals,
    effectiveWalletId: walletId,
    effectiveAccountId: accountId,
    quoteRequestSequence: sequence,
    update: updateQuote,
    isSending: viewStep === 'review',
    onExpire: () => setRefreshTick(value => value + 1)
  })

  const depositReview = nativeQuoteState.quote?.review
  const { feeEstimate } = useSwapDepositFee(
    nativeActive,
    selectedZecSource?.option,
    fundingSource,
    feeTier,
    {
      amountIn: depositReview?.amountZec ?? swap.amountIn,
      depositAddress: depositReview?.depositAddress ?? ''
    },
    {
      refreshOnExpiry: false,
      scopeKey: JSON.stringify([
        depositReview?.quoteId,
        depositReview?.depositAddress,
        depositReview?.amountZec
      ])
    }
  )

  const canManageNear = canAuthorizeNearConfidentialShield(
    activeAccount,
    currentNetwork === 'mainnet',
    nearMessageKey
  )
  const hardware = activeAccount?.walletSource.kind === 'hardware'
  const shieldBalances = useShieldBalances({
    hardware,
    active: confidentialActive,
    enabled: canManageNear,
    scope:
      walletId && accountId
        ? { network: currentNetwork, keyDomainId: walletId, accountId: accountId }
        : null
  })
  const confidentialOptions = useMemo(
    () =>
      listShieldFundingAssets(portfolio, managedAssets, catalog, currentNetwork, {
        swapCatalog: true
      }),
    [catalog, managedAssets, currentNetwork, portfolio]
  )
  const portfolioSpendable = useMemo(
    () => shieldPortfolioBalances(portfolio, 'spendableRaw'),
    [portfolio]
  )
  const displayBalances = shieldBalances.spendableBalances ?? portfolioSpendable
  const sourceChoices = useMemo(() => {
    const funded = shieldFundingSources(confidentialOptions, displayBalances)
    const fundedIds = new Set(funded.map(asset => asset.asset.asset.id))
    return [...funded, ...confidentialOptions.filter(asset => !fundedIds.has(asset.asset.asset.id))]
  }, [confidentialOptions, displayBalances])
  const sharedPair = useMemo(() => {
    if (session.state.pair) return session.state.pair
    if (!session.hydrated || requestedAssetId || requestedDestinationAssetId) return undefined
    return presentSharedSwapPair(resolveSharedSwapPair(session.saved, enabledChains), true)
  }, [
    session.state.pair,
    session.hydrated,
    session.saved,
    enabledChains,
    requestedAssetId,
    requestedDestinationAssetId
  ])
  const { from, to } = resolveConfidentialSwapPair({
    context: sourceContext,
    choices: isPortfolioModelForScope(portfolio, walletId, accountId) ? sourceChoices : [],
    options: confidentialOptions,
    balances: displayBalances,
    prices,
    sourceId: sharedPair?.tokenInId ?? fromId,
    destinationId: sharedPair?.tokenOutId ?? toId,
    nativeZecDestination,
    loading: !displayBalances && (shieldBalances.loading || portfolioSnapshot.status === 'loading')
  })
  const fromToken = resolveShieldFormDisplayToken(catalog, from)
  const decimals = from?.asset.metadata.decimals ?? fromToken?.decimals
  const amountIn = isAmountDraft(amountDraft, decimals) ? amountDraft : ''
  const updateConfidentialAmount = (value: string) => {
    patch({ amountDraft: value, amountOut: '' })
  }
  const toToken = resolveShieldFormDisplayToken(catalog, to)
  const slippageBps = Math.round(slippagePref * 100)
  const nativeZecRecipient = nativeZecDestination
    ? zcashOptions.find(option => option.type === nativeZecDestination)?.address
    : undefined
  const trustedBalances = shieldBalances.spendableBalances
  const amountError = confidentialActive
    ? shieldSwapFormAmountError(amountIn, from, trustedBalances ?? displayBalances, t)
    : null
  const previewRequest = useMemo(() => {
    if (
      !confidentialActive ||
      !walletId ||
      !accountId ||
      !canManageNear ||
      !from ||
      !to ||
      !amountIn ||
      (nativeZecDestination && !nativeZecRecipient)
    )
      return null
    try {
      return buildShieldSwapPreviewRequest({
        network: currentNetwork,
        keyDomainId: walletId,
        accountId: accountId,
        from,
        to,
        amount: amountIn,
        balances: trustedBalances,
        nativeZecRecipient,
        nativeZecFundingSource: nativeZecDestination ?? undefined,
        slippageBps
      })
    } catch {
      return null
    }
  }, [
    amountIn,
    canManageNear,
    confidentialActive,
    from,
    nativeZecDestination,
    nativeZecRecipient,
    accountId,
    currentNetwork,
    walletId,
    slippageBps,
    to,
    trustedBalances
  ])
  const previewState = useConfidentialFundingPreview(
    previewRequest,
    `${currentNetwork}:${walletId ?? ''}:${accountId ?? ''}`
  )
  const previewOutput =
    previewState.preview && to
      ? formatBaseUnitDecimalAmount(previewState.preview.amountOutRaw, to.asset.metadata.decimals)
      : ''
  const gasStationSupported = useGasStationSupport({
    chainId: from?.chain.chain.id,
    family: from?.chain.chain.family,
    sourceDomain: previewRequest?.sourceDomain ?? 'shield'
  })
  const gasFeeSelection = useSwapWorkflowState(state => state.gasFeeSelection) ?? {
    kind: 'tier' as const,
    tier: 'standard' as const
  }
  const gasPayer = useSwapWorkflowState(state => state.gasPayer)
  const nativeFeeAsset =
    from && portfolio
      ? (portfolio.assets.find(
          asset => asset.asset.chainId === from.chain.chain.id && asset.asset.kind === 'native'
        ) ?? null)
      : null
  const formFeeRequest =
    previewRequest && (gasStationSupported || from?.chain.chain.family === 'evm')
      ? {
          ...previewRequest,
          feeSelection:
            gasFeeSelection.kind === 'tier'
              ? { kind: 'tier' as const, tier: 'standard' as const }
              : gasFeeSelection,
          ...(gasStationSupported ? { stationPaysGas: true } : {})
        }
      : previewRequest
  const formNetworkFee = useBalanceTransferEstimate({
    enabled: Boolean(
      confidentialActive && formFeeRequest && previewState.preview && !previewState.loading
    ),
    requestKey: JSON.stringify(formFeeRequest),
    estimate: () => confidentialFundingClient.previewSourceNetworkFee(formFeeRequest!)
  })
  const selectedFormFee = previewClusterFeeTier(formNetworkFee.value, gasFeeSelection)
  const currentFormFee =
    formNetworkFee.loading || !previewState.preview || previewState.loading ? null : selectedFormFee
  const nativeFeeRaw = nativeFeeAsset
    ? (getTransferDomainBalanceRaw(nativeFeeAsset, 'public') ??
      getTransferDomainBalanceRaw(nativeFeeAsset, 'private') ??
      '0')
    : '0'
  const confidentialSourceAddress =
    from &&
    (activeAccount?.networks
      .find(item => item.chain.id === from.chain.chain.id)
      ?.addresses.find(address => address.preferredForReceive)?.value ??
      '')
  const stationFeeAmountRaw =
    from?.chain.chain.family === 'near' && currentFormFee
      ? nearGasStationPreviewFundingAmount({
          nativeBalance: nativeFeeRaw,
          nativePrincipal:
            from.asset.asset.kind === 'native' ? (previewRequest?.source.amountRaw ?? '0') : '0',
          maximumNetworkFee: currentFormFee.raw,
          storageReserve: currentFormFee.storageReserveRaw,
          attachedDeposits: currentFormFee.attachedDepositsRaw
        })
      : (currentFormFee?.raw ?? null)
  const stationFee = useGasStationFormFeeBalance({
    enabled: confidentialActive && gasStationSupported && Boolean(currentFormFee),
    walletId,
    networkMode: currentNetwork,
    chainId: from?.chain.chain.id ?? '',
    feeAmountRaw: stationFeeAmountRaw,
    standardFeeAmountRaw: formNetworkFee.value?.tierMaximumFeeWei?.standard ?? null,
    nativeDecimals: nativeFeeAsset?.metadata.decimals,
    feeLoading: formNetworkFee.loading,
    l1FeeWei: formNetworkFee.value?.l1FeeWei,
    payer: gasPayer
  })
  const confidentialGasNotice =
    confidentialActive &&
    from?.asset.asset.kind === 'token' &&
    nativeFeeAsset &&
    previewRequest &&
    !formNetworkFee.loading &&
    currentFormFee !== null
      ? resolveGasPayerBalanceNotice(
          {
            payer: gasStationSupported ? gasPayer : 'token',
            nativeSymbol: formatSymbol(nativeFeeAsset.metadata.symbol),
            nativeAvailableRaw: nativeFeeRaw,
            feeRaw: currentFormFee.raw,
            l1FeeWei: formNetworkFee.value?.l1FeeWei,
            stationAvailable: stationFee.available,
            stationFreezeUsd: stationFee.freezeUsd
          },
          t
        )
      : null
  const confidentialStationPayment =
    confidentialActive &&
    gasStationSupported &&
    previewRequest &&
    previewState.preview &&
    currentFormFee &&
    from &&
    to &&
    confidentialSourceAddress &&
    nativeFeeAsset
      ? {
          request: {
            ...previewRequest,
            feeSelection: gasFeeSelection,
            stationPaysGas: true
          },
          feeRaw: currentFormFee.raw,
          storageReserveRaw: currentFormFee.storageReserveRaw ?? '0',
          attachedDepositsRaw: currentFormFee.attachedDepositsRaw ?? '0',
          l1FeeWei: formNetworkFee.value?.l1FeeWei ?? null,
          sourceAddress: confidentialSourceAddress,
          nativeBalanceRaw: nativeFeeRaw,
          nativeFeeAssetId: nativeFeeAsset.asset.id,
          nativePrincipal:
            from.asset.asset.kind === 'native' ? previewRequest.source.amountRaw : '0',
          expiresAt: previewState.preview.expiresAt,
          chainId: from.chain.chain.id,
          family: from.chain.chain.family === 'near' ? ('near' as const) : ('evm' as const),
          assetId: from.asset.asset.id,
          recipientChainId: to.chain.chain.id
        }
      : null
  const fromPrice = fromToken
    ? findCatalogPrice(prices, fromToken, currentNetwork, 'confidential')?.priceUsd
    : undefined
  const toPrice = toToken
    ? findCatalogPrice(prices, toToken, currentNetwork, 'confidential')?.priceUsd
    : undefined
  const confidentialFiat = getSwapAmountValues({
    amountIn,
    amountOut: previewOutput,
    tokenInPrice: fromPrice ? Number(fromPrice) : undefined,
    tokenOutPrice: toPrice ? Number(toPrice) : undefined
  })
  const connectRequired = Boolean(
    confidentialActive &&
    hardware &&
    (shieldBalances.needsHardwareAuthorization ||
      previewState.error === CONFIDENTIAL_SESSION_REQUIRED_ERROR)
  )
  const zecSourceOption = useMemo(
    () =>
      buildShieldSwapZecSourceOption({
        network: currentNetwork,
        sources: sourceChoices,
        balances: displayBalances
      }),
    [displayBalances, currentNetwork, sourceChoices]
  )
  const confidentialSourceRows = useMemo((): readonly ShieldTokenPickerItem[] => {
    const zecPrice = findAssetPrice(
      prices,
      `${getZcashChainId(currentNetwork)}/slip44:133`
    )?.priceUsd
    const zecRows = zecSourceOption ? [{ ...zecSourceOption, priceUsd: zecPrice }] : []
    const nonZecRows = sourceChoices
      .filter(asset => asset.managed.protocolAssetId !== ZEC_ZCASH_ASSET)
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
          decimals: asset.asset.metadata.decimals
        })
      )
    return [...zecSourceRows, ...zecRows, ...nonZecRows]
  }, [displayBalances, prices, currentNetwork, sourceChoices, zecSourceOption, zecSourceRows])
  const nativeDestinationRows = useMemo(() => {
    if (!nativeActive || picker !== 'out') return []
    return buildShieldDestinationPickerRows({
      options: nativeConfidentialDestinations,
      prices,
      balances: shieldPortfolioBalances(portfolio),
      network: currentNetwork
    })
  }, [nativeActive, picker, nativeConfidentialDestinations, prices, portfolio, currentNetwork])
  const confidentialDestinationRows = useMemo(
    () =>
      buildShieldDestinationPickerRows({
        options: confidentialOptions,
        prices,
        balances: shieldBalances.balances ?? shieldPortfolioBalances(portfolio),
        network: currentNetwork,
        source: from,
        nativeZecDestinations: zcashOptions,
        nativeZecSourceRows: zecSourceRows
      }),
    [
      confidentialOptions,
      from,
      prices,
      currentNetwork,
      portfolio,
      shieldBalances.balances,
      zcashOptions,
      zecSourceRows
    ]
  )
  const nativeStandardFeeZats = previewFeeZats('standard', feeEstimate.feeByTier.standard)
  const nativeSelectedFeeZats = previewFeeZats(feeTier, feeEstimate.feeByTier[feeTier])
  const nativeZcashAvailability = resolveZcashTransferAvailability({
    availableBalance: selectedZecSource?.option.available ?? '0',
    feeAlreadyReservedZats: 0,
    selectedFeeZats: nativeSelectedFeeZats,
    standardFeeZats: nativeStandardFeeZats
  })
  const nativeMaximum = useMaximumSelection({
    scope: walletSourcesScope ?? currentNetwork,
    reserve: {
      family: 'zcash',
      availableRaw: selectedZecSource
        ? parseDisplayUnitAmount(nativeZcashAvailability.amount, ZEC_DECIMALS)
        : null,
      decimals: ZEC_DECIMALS
    },
    amount: swap.amountIn,
    onAmountChange: amount => swap.updateAmountIn(amount)
  })

  const confidentialMaximum = useMaximumSelection({
    scope: JSON.stringify([walletSourcesScope, from?.asset.asset.id]),
    reserve: from
      ? {
          availableRaw: trustedBalances ? shieldFundingAvailableRaw(from, trustedBalances) : null,
          decimals: from.asset.metadata.decimals,
          payFeeFromAsset: false
        }
      : undefined,
    amount: amountIn,
    onAmountChange: updateConfidentialAmount
  })

  const confidentialReverseUnavailableReason =
    nativeZecDestination && !nativeZecRecipient ? t('swap.zcashAddressUnavailable') : null
  const nativeReverseSource = nativeZecDestination
    ? zecSourceRows.find(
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
  const canReverseConfidential = nativeZecDestination
    ? Boolean(nativeReverseSource && nativeReverseDestination)
    : canReverseFromPicker

  useEffect(() => {
    if (!nativeActive) return
    const spendable = nativeZcashAvailability.amount
    const insufficient = isOrdinaryZcashSwapAmountInsufficient({
      amount: swap.amountIn,
      available: selectedZecSource?.option.available ?? '0',
      pending: selectedZecSource?.option.pending ?? '0',
      spendable
    })
    const selectedFee = selectDepositFee(feeEstimate, feeTier)
    patch({
      tokenIn: swap.tokenIn,
      tokenOut: awaitingDestination ? null : swap.tokenOut,
      displayPair: undefined,
      sourceTokens: swap.sourceTokens,
      destinationTokens: nativeDestinationTokens,
      amountIn: swap.amountIn,
      amountDraft: swap.amountDraft,
      amountDecimals: swap.tokenIn?.decimals,
      amountOut: swap.amountOut,
      fromFiat: swap.fromFiat,
      toFiat: swap.toFiat,
      rate: swap.rate,
      slippage: swap.slippage,
      isZecSource: true,
      isZecDestination: false,
      sourceBadge: fundingSource,
      destinationBadge: 'Confidential',
      destinationIsConfidential: true,
      spendableBalance: spendable,
      availableBalance: selectedZecSource?.option.available ?? spendable,
      pendingBalance: selectedZecSource?.option.pending ?? '0',
      fundingSource,
      insufficient,
      insufficientMessage:
        getFundingAmountErrorCopy(
          getFundingAmountError(
            swap.amountIn,
            {
              available: selectedZecSource?.option.available ?? '0',
              pending: selectedZecSource?.option.pending ?? '0'
            },
            spendable
          ),
          t
        ) ?? null,
      canGetQuote: Boolean(
        selectedZecSource &&
        nativeQuoteState.ready &&
        nativeQuoteState.quote &&
        !insufficient &&
        selectedFee.ready
      ),
      appFee:
        nativeQuoteState.quote?.review.appFeeBps && swap.tokenIn
          ? {
              sourceAmountRaw: nativeQuoteState.quote.review.amountZats,
              bps: nativeQuoteState.quote.review.appFeeBps
            }
          : null,
      feeIsApproximate:
        !feeEstimate.loading &&
        feeEstimate.feeByTier.standard === null &&
        feeEstimate.feeByTier.fast === null,
      maxDisabledReason: nativeMaximum.selectableAmount === null ? t('swap.noBalance') : null,
      canSwitchTokens: Boolean(
        swap.tokenIn && swap.tokenOut && swap.isZecSource && selectedZecSource
      ),
      reverseUnavailableReason:
        swap.tokenIn && swap.tokenOut && (!swap.isZecSource || !selectedZecSource)
          ? t('swap.confidentialSourceRequired')
          : null,
      quoting: swap.isQuoting,
      quoteError: swap.quoteError,
      catalogError: Boolean(swap.catalogError && !swap.tokenIn),
      tokensLoading: swap.areTokensLoading && swap.sourceTokens.length === 0,
      destinationLoading: swap.isZecSource
        ? awaitingDestination
        : swap.destinationTokensLoading && swap.destinationTokens.length === 0,
      providerName: nativeQuoteState.ready ? 'near-confidential' : undefined,
      pickerKind: 'shield',
      shieldPickerRows: picker === 'out' ? nativeDestinationRows : confidentialSourceRows,
      shieldPickerSelectedKey: picker === 'out' ? swap.tokenOut?.assetId : selectedZecSource?.key,
      zecSourceRows,
      selectedZecSource,
      connectRequired: false,
      nativeReview: nativeQuoteState.quote?.review ?? null,
      maxDisabled: nativeMaximum.selectableAmount === null
    })
  }, [
    awaitingDestination,
    confidentialSourceRows,
    feeEstimate,
    feeTier,
    fundingSource,
    nativeActive,
    nativeDestinationRows,
    nativeDestinationTokens,
    nativeQuoteState.quote,
    nativeQuoteState.ready,
    nativeMaximum.selectableAmount,
    nativeZcashAvailability.amount,
    patch,
    picker,
    selectedZecSource,
    swap,
    swap.areTokensLoading,
    swap.isZecSource,
    t,
    swap.catalogError,
    swap.destinationTokensLoading,
    zecSourceRows
  ])

  useEffect(() => {
    if (!confidentialActive) return
    const spendable = shieldSwapFormBalance(from, displayBalances) ?? '0'
    const insufficient = Boolean(amountError)
    const keyNotice =
      !canManageNear && nearShieldKeyUnsupported(activeAccount, nearMessageKey)
        ? t('nearAccessKey.setEd25519Primary')
        : null
    patch({
      tokenIn: fromToken,
      tokenOut: toToken,
      displayPair: undefined,
      amountIn,
      amountDecimals: decimals,
      amountOut: previewOutput,
      fromFiat: confidentialFiat.fromFiat,
      toFiat: confidentialFiat.toFiat,
      rate: confidentialFiat.rate,
      slippage: slippagePref,
      isZecSource: from?.managed.protocolAssetId === ZEC_ZCASH_ASSET,
      isZecDestination: Boolean(nativeZecDestination),
      sourceBadge: 'Confidential',
      destinationBadge: nativeZecDestination ?? 'Confidential',
      destinationIsConfidential: !nativeZecDestination,
      zecDestinationType: nativeZecDestination ?? 'shielded',
      spendableBalance: spendable,
      availableBalance: spendable,
      pendingBalance: '0',
      fundingSource: null,
      insufficient,
      insufficientMessage: amountError,
      canGetQuote: Boolean(
        canManageNear &&
        trustedBalances &&
        from &&
        to &&
        amountIn &&
        !amountError &&
        previewRequest &&
        previewState.preview &&
        !previewState.loading &&
        !formNetworkFee.loading &&
        !confidentialGasNotice
      ),
      canSwitchTokens: canReverseConfidential,
      reverseUnavailableReason: canReverseConfidential
        ? null
        : from && to
          ? (confidentialReverseUnavailableReason ?? t('swap.reverseUnavailable'))
          : null,
      quoting: previewState.loading || formNetworkFee.loading,
      quoteError: keyNotice ?? confidentialGasNotice ?? previewState.error,
      appFee:
        previewState.preview?.appFeeBps && previewRequest
          ? {
              sourceAmountRaw: previewRequest.source.amountRaw,
              bps: previewState.preview.appFeeBps
            }
          : null,
      sourceNetworkFee: currentFormFee
        ? {
            amount: formatBaseUnitAmount(currentFormFee.raw, currentFormFee.decimals),
            symbol: currentFormFee.symbol
          }
        : null,
      networkFee: currentFormFee
        ? `${formatBaseUnitAmount(currentFormFee.raw, currentFormFee.decimals)} ${currentFormFee.symbol}`
        : undefined,
      feeFamily:
        from?.chain.chain.family === 'evm' || from?.chain.chain.family === 'near'
          ? from.chain.chain.family
          : null,
      feeUnavailable: Boolean(formFeeRequest && !currentFormFee && !formNetworkFee.loading),
      feeError: formNetworkFee.error,
      gasStationSupported,
      gasChainId: from?.chain.chain.id ?? '',
      gasFamily:
        from?.chain.chain.family === 'evm' || from?.chain.chain.family === 'near'
          ? from.chain.chain.family
          : null,
      gasFeeAmountRaw: stationFeeAmountRaw,
      gasFeeLoading: formNetworkFee.loading,
      gasNativeDecimals: nativeFeeAsset?.metadata.decimals ?? 18,
      gasNativeSymbol: nativeFeeAsset?.metadata.symbol ?? '',
      gasFeeSelection,
      gasFeeDetails: clusterNetworkFeeDetails(formNetworkFee.value),
      confidentialIntentKey: previewRequest ? JSON.stringify(previewRequest) : '',
      confidentialStationPayment,
      maxDisabledReason: confidentialMaximum.selectableAmount === null ? t('swap.noBalance') : null,
      catalogError: false,
      tokensLoading: catalogLoading && !fromToken,
      destinationLoading: catalogLoading && !toToken,
      providerName: previewOutput ? 'near-confidential' : undefined,
      pickerKind: 'shield',
      shieldPickerRows: picker === 'out' ? confidentialDestinationRows : confidentialSourceRows,
      shieldPickerSelectedKey:
        picker === 'in'
          ? from?.asset.asset.id
          : nativeZecDestination
            ? nativeZecDestinationKey(nativeZecDestination)
            : to?.asset.asset.id,
      zecSourceRows,
      selectedZecSource: undefined,
      connectRequired,
      actionLabel: connectRequired ? 'Connect' : '',
      maxDisabled: confidentialMaximum.selectableAmount === null
    })
  }, [
    activeAccount,
    amountError,
    amountIn,
    decimals,
    canManageNear,
    confidentialGasNotice,
    confidentialStationPayment,
    currentFormFee,
    formFeeRequest,
    formNetworkFee.error,
    formNetworkFee.loading,
    formNetworkFee.value,
    gasFeeSelection,
    gasStationSupported,
    nativeFeeAsset,
    nearMessageKey,
    stationFeeAmountRaw,
    catalogLoading,
    confidentialActive,
    confidentialDestinationRows,
    canReverseConfidential,
    confidentialFiat,
    confidentialMaximum.selectableAmount,
    confidentialReverseUnavailableReason,
    confidentialSourceRows,
    connectRequired,
    displayBalances,
    from,
    fromToken,
    hardware,
    nativeZecDestination,
    t,
    patch,
    picker,
    previewOutput,
    previewRequest,
    previewState.error,
    previewState.loading,
    previewState.preview,
    slippagePref,
    to,
    toToken,
    trustedBalances,
    zecSourceRows
  ])

  const switchAssets = useCallback(() => {
    if (confidentialActive) {
      if (!from || !to || !canReverseConfidential) return
      if (nativeZecDestination) {
        if (!nativeReverseSource || !nativeReverseDestination) return
        const zec = swap.getNativeZecSource()
        session.dispatch({
          type: 'pair',
          from: zec ?? {
            assetId: nativeReverseSource.assetId,
            symbol: nativeReverseSource.symbol
          },
          to: nativeReverseDestination,
          selection: {
            kind: 'native-zec',
            fundingSource: nativeReverseSource.zcashFundingSource,
            address: nativeReverseSource.option.address
          }
        })
        if (zec) swap.selectTokenPair(zec, nativeReverseDestination)
        setNativeZecDestination(null)
        patch({
          privatePath: 'native-zec',
          amountIn: '',
          amountDraft: '',
          amountOut: '',
          quote: null,
          review: null,
          confidentialReview: null,
          nativeReview: null,
          quoteError: null,
          fundingSource: nativeReverseSource.zcashFundingSource
        })
        return
      }
      session.dispatch({
        type: 'reverse',
        from: shieldSwapReference(from),
        to: shieldSwapReference(to),
        selection: { kind: 'confidential', destination: null }
      })
      patch({
        amountIn: '',
        amountDraft: '',
        amountOut: '',
        quote: null,
        review: null,
        confidentialReview: null,
        quoteError: null
      })
      return
    }
    if (!nativeActive || !selectedZecSource || !swap.tokenIn || !swap.tokenOut || !swap.isZecSource)
      return
    const reversedSource = [...confidentialOptions, ...nativeConfidentialDestinations].find(
      asset =>
        isSameSwapAsset(asset.asset.asset.id, swap.tokenOut?.assetId) ||
        isSameSwapAsset(asset.managed.protocolAssetId, swap.tokenOut?.assetId)
    )
    if (!reversedSource) return
    const zec = confidentialOptions.find(asset => asset.managed.protocolAssetId === ZEC_ZCASH_ASSET)
    session.dispatch({
      type: 'reverse',
      from: swap.tokenIn,
      to: swap.tokenOut,
      selection: { kind: 'confidential', destination: fundingSource }
    })
    setFromId(reversedSource.asset.asset.id)
    if (zec) setToId(zec.asset.asset.id)
    setNativeZecDestination(fundingSource)
    patch({
      privatePath: 'confidential',
      amountIn: '',
      amountDraft: '',
      amountOut: '',
      quote: null,
      review: null,
      nativeReview: null,
      confidentialReview: null,
      quoteError: null,
      zecDestinationType: fundingSource
    })
  }, [
    canReverseConfidential,
    confidentialActive,
    confidentialOptions,
    from,
    fromToken,
    fundingSource,
    nativeActive,
    nativeConfidentialDestinations,
    nativeReverseDestination,
    nativeReverseSource,
    nativeZecDestination,
    patch,
    selectedZecSource,
    session,
    swap,
    to,
    toToken
  ])

  const applyShieldPickerKey = useCallback(
    (side: 'in' | 'out', key: string) => {
      if (side === 'in') {
        const native = zecSourceRows.find(row => row.key === key)
        if (native) {
          const zec = swap.getNativeZecSource()
          if (zec) swap.selectTokenIn(zec, false)
          session.dispatch({
            type: 'pair',
            from: zec ?? { assetId: native.assetId, symbol: native.symbol },
            to: swap.tokenOut,
            selection: {
              kind: 'native-zec',
              fundingSource: native.zcashFundingSource,
              address: native.option.address
            }
          })
          patch({
            privatePath: 'native-zec',
            picker: null,
            quote: null,
            review: null,
            nativeReview: null,
            amountOut: '',
            fundingSource: native.zcashFundingSource
          })
          return
        }
        const source = sourceChoices.find(item => item.asset.asset.id === key)
        if (!source) return
        session.dispatch({
          type: 'pair',
          from: shieldSwapReference(source),
          to: to && shieldSwapReference(to),
          selection: { kind: 'confidential', destination: nativeZecDestination }
        })
        patch({
          privatePath: 'confidential',
          picker: null,
          amountIn: '',
          amountDraft: '',
          amountOut: ''
        })
        return
      }
      if (nativeActive) {
        const token = nativeDestinationTokens.find(item => item.assetId === key)
        if (!token) return
        setInitializedDestinationScope(nativeDestinationScope)
        swap.selectTokenOut(token)
        patch({ picker: null, amountOut: '' })
        return
      }
      const nativeDestination = confidentialDestinationRows.find(
        row => row.key === key && 'kind' in row && row.kind === 'native-zec'
      )
      const destination =
        nativeDestination && 'fundingSource' in nativeDestination
          ? nativeDestination.fundingSource
          : null
      const target = confidentialOptions.find(item =>
        destination ? item.managed.protocolAssetId === ZEC_ZCASH_ASSET : item.asset.asset.id === key
      )
      if (!target) return
      setNativeZecDestination(destination)
      session.dispatch({
        type: 'pair',
        from: from && shieldSwapReference(from),
        to: shieldSwapReference(target),
        keepAmount: true,
        selection: { kind: 'confidential', destination }
      })
      patch({ picker: null, amountOut: '' })
    },
    [
      confidentialDestinationRows,
      confidentialOptions,
      from,
      nativeActive,
      nativeDestinationScope,
      nativeDestinationTokens,
      nativeZecDestination,
      patch,
      session,
      sourceChoices,
      swap,
      to,
      zecSourceRows
    ]
  )

  return {
    requiresHardwareTab: confidentialActive && canManageNear && needsShieldHardwareTab(hardware),
    nativeRequest,
    nativeQuote: nativeQuoteState.quote,
    nativeReady: nativeQuoteState.ready,
    feeEstimate,
    fundingSource,
    zcashSourceAddress: selectedZecSource?.option.address,
    applyShieldPickerKey,
    switchAssets,
    confidential: confidentialActive
      ? {
          from,
          to,
          amount: amountIn,
          trustedBalances,
          preview: previewState.preview,
          previewRequest,
          nativeZecRecipient,
          nativeZecDestination,
          slippageBps,
          stationPayment: confidentialStationPayment,
          draftKey: JSON.stringify([
            walletSourcesScope,
            from?.asset.asset.id,
            to?.asset.asset.id,
            nativeZecDestination,
            amountIn,
            slippageBps
          ])
        }
      : null,
    connect: () => {
      void shieldBalances.refreshBalances(true)
    },
    updateAmountIn: nativeActive ? swap.updateAmountIn : updateConfidentialAmount,
    selectMaximum: () => {
      if (confidentialActive) confidentialMaximum.selectMaximum()
      else if (nativeActive) nativeMaximum.selectMaximum()
    },
    refreshQuote: () => {
      if (nativeActive) {
        patch({ nativeReview: null, viewStep: 'input' })
        setRefreshTick(value => value + 1)
      } else previewState.retry()
    },
    retryCatalog: () => {
      swap.retryTokenCatalog()
      setCatalogTick(value => value + 1)
    },
    sequence
  }
}
