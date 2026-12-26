import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { isZecToken } from '@/services/swap/intents/intents-api'
import type { RheaSwapToken } from '@/services/swap/rhea'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { ZEC_DECIMALS } from '@/config/wallet'
import { findAssetPrice } from '@/core/prices'
import { findCatalogPrice } from '@/core/prices/catalog-price-identity'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import { useSwapPreferences } from '@/store/swap-store'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import {
  usePortfolioSnapshot,
  useZcashBalance,
  useZcashFundingOptions
} from '@/popup/hooks/usePortfolioSnapshot'
import {
  createSwapTokenPreferenceScope,
  findSavedSwapToken,
  isSameSwapAsset
} from '@/services/swap/swap-token-selection'
import { useSwapState } from '@/popup/hooks/useSwapState'
import { useSwapPageSession } from '@/popup/pages/swap/hooks/use-swap-page-session'
import { useNativeZecSwapQuote } from '@/popup/hooks/useNativeZecSwapQuote'
import type { PrepareNativeZecIntentsSwapInput } from '@/services/swap/intents/native-zec-intents-swap'
import { useFeeEstimate } from '@/popup/hooks/useFeeEstimate'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { useConfidentialFundingPreview } from '@/popup/hooks/useConfidentialFundingPreview'
import { useShieldBalances } from '@/popup/hooks/useShieldBalances'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { getQuoteDepositCapabilities } from '@/services/swap/quote-deposit-transfer-client'
import {
  confidentialDestinationFormToken,
  resolveNativeZecIntentsDestination,
  type SwapSession
} from '@/services/swap/swap-page-model'
import { swapTokenCatalogClient } from '@/services/swap/swap-token-catalog-client'
import { resolveManagedIntentsCatalog } from '@/services/tokens/intents-asset-manager-client'
import {
  listShieldFundingAssets,
  shieldFundingSources,
  shieldPortfolioBalances,
  shieldFundingAvailableRaw,
  nearConfidentialHoldingSearchTerms,
  type ShieldTokenPickerItem
} from '@/services/confidential/shield-transfer'
import {
  buildShieldSwapPreviewRequest,
  buildShieldDestinationPickerRows,
  resolveShieldFormDisplayToken,
  shieldSwapFormAmountError,
  shieldSwapFormBalance,
  shieldSwapPickerChain
} from '@/services/confidential/shield-swap-form'
import {
  buildShieldSwapZecSourceOption,
  buildZcashSwapRows
} from '@/services/confidential/shield-swap-zec-sources'
import {
  canAuthorizeNearConfidentialShield,
  nearShieldKeyUnsupported
} from '@/services/confidential/shield-login'
import { needsShieldHardwareTab } from '@/services/confidential/shield-hardware-tab'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { getSwapAmountValues } from '@/services/swap/swap-estimate'
import { CONFIDENTIAL_SESSION_REQUIRED_ERROR } from '@/services/confidential'
import { getZcashChainId } from '@/core/chains/registry'
import { useTranslation } from '@/i18n'
import { useSwapPageStore } from '@/popup/pages/swap/store/swap-page-store'
import { useBalanceTransferEstimate } from '@/popup/hooks/useBalanceTransferEstimate'
import {
  clusterNetworkFeeDetails,
  confidentialFundingClient,
  previewClusterFeeTier
} from '@/services/confidential/confidential-funding-client'
import {
  nearGasStationPreviewFundingAmount,
  resolveGasPayerBalanceNotice,
  useGasStationFormFeeBalance,
  useGasStationSupport
} from '@/popup/pages/gas-station/gas-panel'
import { getTransferDomainBalanceRaw } from '@/services/confidential/private-balance-transfer'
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
  const patch = useSwapPageStore(state => state.patch)
  const privatePath = useSwapPageStore(state => state.privatePath)
  const viewStep = useSwapPageStore(state => state.viewStep)
  const picker = useSwapPageStore(state => state.picker)
  const amountIn = useSwapPageStore(state => state.amountIn)
  const slippagePref = useSwapPreferences(state => state.slippage)
  const feeTier = useSettingsStore(state => state.feeTier)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const { activeAccount, error: accountError } = useActiveAccountNetworks({
    retryOnError: true
  })
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const walletId = effective?.walletId ?? null
  const accountId = effective?.accountId ?? null
  const preferenceScope = createSwapTokenPreferenceScope(walletId, accountId, currentNetwork)
  const walletSourcesScope =
    walletId && accountId
      ? `${currentNetwork}:${walletId}:${accountId}:${chainEndpointRuntimeKey}`
      : null
  const portfolio = usePortfolioSnapshot(walletId, accountId).model
  const zcashBalance = useZcashBalance(currentNetwork, walletId, accountId)
  const enabledChains = useMemo(
    () => activeAccount?.networks.map(network => network.chain),
    [activeAccount]
  )
  const nativeActive = active && privatePath === 'native-zec'
  const confidentialActive = active && privatePath === 'confidential'
  const session = useSwapPageSession(active ? preferenceScope : null)
  const scopeKey = useSwapPageStore(state => state.scopeKey)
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
  const [catalogLoading, setCatalogLoading] = useState(true)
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
    if (!active) return
    let cancelled = false
    setCatalogLoading(true)
    void swapTokenCatalogClient
      .readCached()
      .then(tokens => {
        if (!cancelled && tokens.length > 0) {
          setCatalog(tokens as readonly RheaSwapToken[])
          setCatalogLoading(false)
        }
      })
      .catch(() => {})
    void swapTokenCatalogClient
      .refresh()
      .then(tokens => {
        if (!cancelled) setCatalog(tokens as readonly RheaSwapToken[])
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setCatalogLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [active, accountId, catalogTick, walletId])

  const swap = useSwapState(
    nativeActive && session.hydrated ? preferenceScope : null,
    {
      catalogScope: walletSourcesScope,
      allowSameZecAssetPair: nativeActive,
      sourceAssetId: requestedAssetId,
      destinationAssetId: requestedDestinationAssetId,
      enabledChains: enabledChains,
      enabledChainsError: accountError
    },
    currentNetwork,
    nativeActive,
    session
  )

  const depositCapabilities = getQuoteDepositCapabilities(activeAccount, currentNetwork)
  const zcashOptions = useZcashFundingOptions(
    zcashBalance,
    currentAccount?.addresses,
    depositCapabilities.zcash.keySource,
    currentNetwork,
    depositCapabilities.zcash.bonsai
  )
  const nativeZecPrices = useAssetPrices(currentNetwork, active)
  const walletZecPrice = findAssetPrice(
    nativeZecPrices,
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
  const selectedZecSource =
    zecSourceRows.find(
      row =>
        row.zcashFundingSource === fundingSource &&
        (session.state.selection?.kind !== 'native-zec' ||
          !session.state.selection.address ||
          row.option.address === session.state.selection.address)
    ) ?? zecSourceRows.find(row => row.zcashFundingSource === fundingSource)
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

  useEffect(() => {
    if (!nativeActive || !swap.selectionReady) return
    if (!swap.isZecSource) {
      const zec = swap.getNativeZecSource()
      if (zec) swap.selectTokenIn(zec, false)
      return
    }
    if (swap.tokenOut) return
    const savedDestination = findSavedSwapToken(nativeDestinationTokens, session.saved?.tokenOutId)
    const nextDestination = savedDestination ?? nativeDestinationTokens[0]
    if (nextDestination) swap.selectTokenOutForFlow(nextDestination)
  }, [nativeActive, nativeDestinationTokens, session.saved?.tokenOutId, swap])

  const nativeRequest = useMemo(() => {
    if (
      !nativeActive ||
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

  const nativeQuoteState = useNativeZecSwapQuote({
    active: nativeActive && swap.isZecSource,
    request: nativeRequest ? { key: nativeRequest.key, input: nativeRequest.input } : null,
    outputDecimals: swap.tokenOut?.decimals,
    effectiveWalletId: walletId,
    effectiveAccountId: accountId,
    quoteRequestSequence: sequence,
    setAmountOut: amount => {
      swap.setAmountOut(amount)
      patch({ amountOut: amount })
    },
    setDepositAddress: address => {
      swap.setDepositAddress(address)
      patch({ depositAddress: address })
    },
    setQuoteError: message => {
      swap.setQuoteError(message)
      patch({ quoteError: message })
    },
    setIsQuoting: quoting => {
      swap.setIsQuoting(quoting)
      patch({ quoting })
    },
    setQuoteRetryable: retryable => patch({ quoteRetryable: retryable }),
    isSending: viewStep === 'review',
    onExpire: () => setRefreshTick(value => value + 1)
  })

  const estimateDeposit = useCallback(
    (tier: typeof feeTier, to = swap.depositAddress, _debug?: string, amount = swap.amountIn) => {
      if (!selectedZecSource) throw new Error('Select a Zcash funding source.')
      return zcashWalletRuntimeClient.estimateDeposit({
        sourceAddress: selectedZecSource.option.address,
        fundingSource,
        amount,
        to,
        feeTier: tier
      })
    },
    [fundingSource, selectedZecSource, swap.amountIn, swap.depositAddress]
  )
  const feeEstimate = useFeeEstimate({
    type: 'send',
    to: swap.depositAddress,
    amount: swap.amountIn,
    fundingSource,
    feeTier,
    enabled: nativeActive && Boolean(selectedZecSource?.option.address && swap.depositAddress),
    estimate: estimateDeposit
  })

  const nearMessageKey = useNearMessageKeyFacts(activeAccount)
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
  const from =
    sourceChoices.find(asset => asset.asset.asset.id === fromId) ?? sourceChoices[0] ?? null
  const to = nativeZecDestination
    ? (confidentialOptions.find(asset => asset.managed.protocolAssetId === ZEC_ZCASH_ASSET) ?? null)
    : (confidentialOptions.find(asset => asset.asset.asset.id === toId) ??
      confidentialOptions.find(asset => asset.asset.asset.id !== from?.asset.asset.id) ??
      null)
  const fromToken = resolveShieldFormDisplayToken(catalog, from)
  const toToken = resolveShieldFormDisplayToken(catalog, to)
  const prices = useAssetPrices(currentNetwork, active)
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
  const gasFeeSelection = useSwapPageStore(state => state.gasFeeSelection) ?? {
    kind: 'tier' as const,
    tier: 'standard' as const
  }
  const gasPayer = useSwapPageStore(state => state.gasPayer)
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
    onAmountChange: amount => patch({ amountIn: amount })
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
      tokenOut: swap.tokenOut,
      sourceTokens: swap.sourceTokens,
      destinationTokens: nativeDestinationTokens,
      amountIn: swap.amountIn,
      amountOut: swap.amountOut,
      fromFiat: swap.fromFiat,
      toFiat: swap.toFiat,
      rate: swap.rate,
      slippage: swap.slippage,
      isZecSource: true,
      isZecDestination: isZecToken(swap.tokenOut),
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
        nativeQuoteState.ready && nativeQuoteState.quote && !insufficient && selectedFee.ready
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
      catalogError: Boolean(swap.catalogError),
      tokensLoading: swap.areTokensLoading,
      destinationLoading: swap.destinationTokensLoading,
      providerName: nativeQuoteState.ready ? 'near-confidential' : undefined,
      showProviderCard: true,
      pickerKind: picker === 'out' ? 'catalog' : 'shield',
      shieldPickerRows: confidentialSourceRows,
      zecSourceRows,
      connectRequired: false,
      nativeReview: nativeQuoteState.quote?.review ?? null,
      maxDisabled: nativeMaximum.selectableAmount === null
    })
  }, [
    confidentialSourceRows,
    feeEstimate,
    feeTier,
    fundingSource,
    nativeActive,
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
      amountIn,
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
      showProviderCard: Boolean(previewOutput),
      pickerKind: 'shield',
      shieldPickerRows: picker === 'out' ? confidentialDestinationRows : confidentialSourceRows,
      zecSourceRows,
      connectRequired,
      hardwareTabRequired: canManageNear && needsShieldHardwareTab(hardware),
      actionLabel: connectRequired ? 'Connect' : '',
      maxDisabled: confidentialMaximum.selectableAmount === null
    })
  }, [
    activeAccount,
    amountError,
    amountIn,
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
      setFromId(to.asset.asset.id)
      setToId(from.asset.asset.id)
      session.dispatch({
        type: 'reverse',
        from: {
          assetId: from.managed.protocolAssetId,
          symbol: fromToken?.symbol ?? from.asset.metadata.symbol
        },
        to: {
          assetId: to.managed.protocolAssetId,
          symbol: toToken?.symbol ?? to.asset.metadata.symbol
        },
        selection: { kind: 'confidential', destination: null }
      })
      patch({
        amountIn: '',
        amountOut: '',
        quote: null,
        review: null,
        confidentialReview: null,
        quoteError: null
      })
      return
    }
    if (!nativeActive || !swap.tokenIn || !swap.tokenOut || !swap.isZecSource) return
    const reversedSource = [...confidentialOptions, ...nativeConfidentialDestinations].find(
      asset =>
        isSameSwapAsset(asset.asset.asset.id, swap.tokenOut?.assetId) ||
        isSameSwapAsset(asset.managed.protocolAssetId, swap.tokenOut?.assetId)
    )
    const zec = confidentialOptions.find(asset => asset.managed.protocolAssetId === ZEC_ZCASH_ASSET)
    session.dispatch({
      type: 'reverse',
      from: swap.tokenIn,
      to: swap.tokenOut,
      selection: { kind: 'confidential', destination: fundingSource }
    })
    if (reversedSource) setFromId(reversedSource.asset.asset.id)
    if (zec) setToId(zec.asset.asset.id)
    setNativeZecDestination(fundingSource)
    patch({
      privatePath: 'confidential',
      amountIn: '',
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
        setFromId(key)
        session.dispatch({
          type: 'funding',
          selection: { kind: 'confidential', destination: nativeZecDestination }
        })
        patch({ privatePath: 'confidential', picker: null, amountOut: '' })
        return
      }
      if (nativeActive) {
        const token = nativeDestinationTokens.find(item => item.assetId === key)
        if (token) swap.selectTokenOut(token)
        patch({ picker: null, amountOut: '' })
        return
      }
      const nativeDestination = confidentialDestinationRows.find(
        row => row.key === key && 'kind' in row && row.kind === 'native-zec'
      )
      if (nativeDestination && 'fundingSource' in nativeDestination) {
        setNativeZecDestination(nativeDestination.fundingSource)
        const zec = confidentialOptions.find(
          asset => asset.managed.protocolAssetId === ZEC_ZCASH_ASSET
        )
        if (zec) setToId(zec.asset.asset.id)
        session.dispatch({
          type: 'funding',
          selection: { kind: 'confidential', destination: nativeDestination.fundingSource }
        })
      } else {
        setNativeZecDestination(null)
        setToId(key)
        session.dispatch({
          type: 'funding',
          selection: { kind: 'confidential', destination: null }
        })
      }
      patch({ picker: null, amountOut: '' })
    },
    [
      confidentialDestinationRows,
      confidentialOptions,
      nativeActive,
      nativeDestinationTokens,
      nativeZecDestination,
      patch,
      session,
      swap,
      zecSourceRows
    ]
  )

  return {
    swap,
    nativeRequest,
    nativeQuote: nativeQuoteState.quote,
    nativeReady: nativeQuoteState.ready,
    feeEstimate,
    estimateDeposit,
    fundingSource,
    zcashSourceAddress: selectedZecSource?.option.address,
    nativeDestinationTokens,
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
    selectMaximum: () => {
      if (confidentialActive) confidentialMaximum.selectMaximum()
      else if (nativeActive) nativeMaximum.selectMaximum()
    },
    refreshQuote: () => {
      if (nativeActive) setRefreshTick(value => value + 1)
      else previewState.retry()
    },
    retryCatalog: () => {
      swap.retryTokenCatalog()
      setCatalogTick(value => value + 1)
    },
    sequence
  }
}
