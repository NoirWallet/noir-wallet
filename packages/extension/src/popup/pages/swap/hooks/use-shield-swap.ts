import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ZEC_ZCASH_ASSET } from '@/services/clients/near-intents/assets'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { CONFIDENTIAL_SESSION_REQUIRED_ERROR } from '@/core/transactions/confidential-funding'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { RheaSwapToken } from '@/services/swap/providers/rhea'
import { findCatalogPrice } from '@/services/market/catalog-price-identity'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { useConfidentialFundingPreview } from '@/popup/hooks/useConfidentialFundingPreview'
import { useShieldBalances } from '@/popup/hooks/useShieldBalances'
import { useNavigate } from '@/popup/provider/Router'
import { confidentialDestinationFormToken } from '@/popup/pages/swap/model/page-model'
import {
  estimateSwapOutputFromPrices,
  getSwapAmountValues
} from '@/popup/pages/swap/model/estimate'
import { resolveManagedNearIntentsCatalog } from '@/services/clients/near-intents/asset-manager-client'
import { isSameSwapAsset } from '@/popup/pages/swap/model/token-selection'
import {
  getSwapQuoteNotice,
  SWAP_QUOTE_DISPLAY_ERROR
} from '@/services/swap/providers/rhea/quote-errors'
import { getEvmNetworkConfigs } from '@/config/networks'
import { useSettingsStore } from '@/store/settings-store'
import { useSwapPreferences, type SavedSwapTokenSelection } from '@/store/swap-store'
import { useWalletStore } from '@/store/wallet-store'
import type { KeySource, Network } from '@/types'
import type { AccountNetworksView } from '@/core/accounts/account-networks-view'
import { resolveTransferMaximum } from '@/popup/services/transfer-maximum'
import {
  buildShieldSwapPreviewRequest,
  canMoveShieldSwapZecToUnifiedAddress,
  nativeZecDestinationKey,
  resolveShieldFormCatalogToken,
  shieldFormDisplaySymbol,
  shieldSwapFormAmountError,
  shieldSwapFormBalance,
  shieldSwapPickerChain
} from '@/popup/pages/shield/model/swap-form'
import {
  getZcashTokenPickerChain,
  selectDefaultShieldWithdrawSource,
  shieldFundingAvailableRaw,
  shieldPortfolioBalances,
  type ShieldFundingAsset
} from '@/popup/pages/shield/model/transfer'
import {
  buildShieldSwapFundingCatalog,
  EMPTY_SHIELD_SWAP_FUNDING_CATALOG,
  resolveShieldConfidentialFromAssetId,
  SHIELD_SWAP_ZEC_INTENTS_SELECTION_ID,
  SHIELD_SWAP_ZEC_NATIVE_SELECTION_ID,
  SHIELD_SWAP_ZEC_TRANSPARENT_SELECTION_ID
} from '@/popup/pages/shield/model/swap-zec-sources'
import { useShieldSwapReview } from './use-shield-swap-review'

export interface ShieldSwapProps {
  readonly active: boolean
  readonly portfolio: PortfolioReadModel | null
  readonly portfolioLoading: boolean
  readonly tokens: readonly NearIntentsToken[]
  readonly sharedPair?: SavedSwapTokenSelection
  readonly preferenceScope: string | null
  readonly onRefreshPortfolio: () => Promise<void>
  readonly amountFocusToken?: number
  readonly onStateChange: (state: { readonly reviewing: boolean; readonly busy: boolean }) => void
  readonly onSelectNativeZecSwap?: (destination?: RheaSwapToken) => void
  readonly onSelectTransparentZecSwap?: (destination?: RheaSwapToken) => void
  readonly nativeZecAddresses?: Readonly<{ transparent: string; shielded: string }>
  readonly nativeZecTransparentRaw: string | null
  readonly network: Network
  readonly walletId: string | null
  readonly accountId: string | null
  readonly account: Readonly<{ walletId: string; accountId: string }> | null
  readonly activeAccount: AccountNetworksView | null
  readonly confidentialShieldAvailable: boolean
  readonly keySource: KeySource | undefined
}

export function useShieldSwap({
  active,
  portfolio: model,
  portfolioLoading,
  tokens,
  sharedPair,
  preferenceScope,
  amountFocusToken,
  onStateChange,
  onSelectNativeZecSwap,
  onSelectTransparentZecSwap,
  nativeZecAddresses,
  nativeZecTransparentRaw,
  network,
  walletId,
  accountId,
  account,
  activeAccount,
  confidentialShieldAvailable,
  keySource
}: ShieldSwapProps) {
  const [params] = useSearchParams()
  const { navigate } = useNavigate()
  const routeSourceAssetId = params.get('assetId') ?? params.get('source')
  const routeDestinationAssetId = params.get('destination')
  const routeNativeZecDestination = params.get('nativeZecDestination')
  const [nativeZecDestination, setNativeZecDestination] = useState<
    'transparent' | 'shielded' | null
  >(
    routeNativeZecDestination === 'transparent' || routeNativeZecDestination === 'shielded'
      ? routeNativeZecDestination
      : null
  )
  const providerIsNear =
    params.get('provider') === null || params.get('provider') === 'near-confidential'
  const canManageNear = providerIsNear && confidentialShieldAvailable
  const zcashAccountEnabled =
    activeAccount?.networks.some(item => item.chain.family === 'zcash') ?? false
  const scopeKey = `${network}:${account?.walletId ?? ''}:${account?.accountId ?? ''}`
  const latestScope = useRef(scopeKey)
  latestScope.current = scopeKey
  const mounted = useRef(false)
  const status = model ? 'ready' : portfolioLoading ? 'loading' : 'error'
  const hidden = useSettingsStore(state => state.balancesHidden)
  const [fromId, setFromId] = useState<string | null>(routeSourceAssetId)
  const [toId, setToId] = useState<string | null>(routeDestinationAssetId)
  const [amount, setAmount] = useState('')
  const slippage = useSwapPreferences(state => state.slippage)
  const slippageBps = Math.round(slippage * 100)
  const [picker, setPicker] = useState<'from' | 'to' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const hardware = activeAccount?.walletSource.kind === 'hardware'
  const {
    balances: trustedBalances,
    loading: loadingBalances,
    connecting,
    error: balanceError,
    needsHardwareAuthorization,
    refreshBalances: loadBalances
  } = useShieldBalances({
    hardware,
    active,
    enabled: canManageNear,
    scope: account ? { network, keyDomainId: account.walletId, accountId: account.accountId } : null
  })
  const reviewControls = useRef<{ resetReview: () => void; pauseReview: () => void }>({
    resetReview: () => {},
    pauseReview: () => {}
  })

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (active && !providerIsNear) navigate('/?domain=shield', { replace: true })
  }, [active, providerIsNear, navigate])

  useEffect(() => {
    if (!active) {
      reviewControls.current.pauseReview()
      setPicker(null)
      setBusy(false)
    }
  }, [active])

  useEffect(() => {
    reviewControls.current.resetReview()
    setFromId(routeSourceAssetId)
    setToId(routeDestinationAssetId)
    setNativeZecDestination(
      routeNativeZecDestination === 'transparent' || routeNativeZecDestination === 'shielded'
        ? routeNativeZecDestination
        : null
    )
    setAmount('')
    setPicker(null)
    setBusy(false)
    setError(null)
  }, [scopeKey, routeSourceAssetId, routeDestinationAssetId, routeNativeZecDestination])

  const portfolioBalances = useMemo(() => shieldPortfolioBalances(model), [model])
  const displayBalances = trustedBalances ?? portfolioBalances
  const fundingCatalog = useMemo(
    () =>
      active
        ? buildShieldSwapFundingCatalog({
            portfolio: model,
            managedAssets: resolveManagedNearIntentsCatalog(tokens),
            tokens,
            network,
            balances: displayBalances,
            enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
            zcashAccountEnabled,
            keySource
          })
        : EMPTY_SHIELD_SWAP_FUNDING_CATALOG,
    [active, model, tokens, network, displayBalances, zcashAccountEnabled, keySource]
  )
  const options = fundingCatalog.fundingOptions
  const sourceChoices = fundingCatalog.sourceChoices
  const zecSourceOptions = fundingCatalog.zecSourceOptions
  const balanceLoading = !displayBalances && loadingBalances
  const connectShieldRequired =
    hardware && (needsHardwareAuthorization || error === CONFIDENTIAL_SESSION_REQUIRED_ERROR)
  const actionError = error === CONFIDENTIAL_SESSION_REQUIRED_ERROR && hardware ? null : error
  const balanceNotice = !trustedBalances && !connectShieldRequired ? balanceError : null
  const preferredSourceId = fromId ?? sharedPair?.tokenInId ?? null
  const preferredDestinationId = toId ?? sharedPair?.tokenOutId ?? null
  const confidentialFromAssetId = preferredSourceId
    ? resolveShieldConfidentialFromAssetId(preferredSourceId, zecSourceOptions)
    : null
  const matchesAsset = (asset: ShieldFundingAsset, id: string) =>
    isSameSwapAsset(asset.asset.asset.id, id) || isSameSwapAsset(asset.managed.protocolAssetId, id)
  const prices = useAssetPrices(network)
  const defaultSource = selectDefaultShieldWithdrawSource(options, displayBalances, prices, network)
  const from = confidentialFromAssetId
    ? (sourceChoices.find(asset => matchesAsset(asset, confidentialFromAssetId)) ?? null)
    : balanceLoading || (!displayBalances && portfolioLoading)
      ? null
      : (sourceChoices.find(
          asset =>
            asset.asset.asset.id === defaultSource?.asset.asset.id && asset.asset.asset.id !== toId
        ) ??
        sourceChoices.find(asset => asset.asset.asset.id !== toId) ??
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
  const nativeZecRecipient =
    nativeZecDestination && zcashAccountEnabled
      ? nativeZecAddresses?.[nativeZecDestination]
      : undefined
  const sameAssetNativeDestination =
    nativeZecDestination !== null &&
    from !== null &&
    to !== null &&
    from.managed.protocolAssetId === to.managed.protocolAssetId
  const balance = shieldSwapFormBalance(from, displayBalances)
  const currentBalance = shieldSwapFormBalance(from, trustedBalances)
  const amountError = shieldSwapFormAmountError(amount, from, trustedBalances ?? displayBalances)
  const visibleAmountError = balanceLoading ? null : amountError
  const validAmount = Boolean(amount && from && trustedBalances && !amountError)
  const draftKey = JSON.stringify([
    active,
    scopeKey,
    routeSourceAssetId,
    routeDestinationAssetId,
    routeNativeZecDestination,
    from?.asset.asset.id,
    to?.asset.asset.id,
    nativeZecDestination,
    nativeZecRecipient,
    amount,
    slippageBps,
    sameAssetNativeDestination ? canManageNear && validAmount : null
  ])
  const latestDraft = useRef({ key: draftKey, revision: 0 })
  if (latestDraft.current.key !== draftKey)
    latestDraft.current = { key: draftKey, revision: latestDraft.current.revision + 1 }
  const draftRevision = latestDraft.current.revision
  const reverseUnavailableReason =
    nativeZecDestination && !nativeZecRecipient ? 'Zcash receive address unavailable' : null
  const canReverse =
    reverseUnavailableReason === null &&
    Boolean(to && sourceChoices.some(asset => asset.asset.asset.id === to.asset.asset.id))
  const canReverseFromPicker = from !== null && nativeZecDestination === null && canReverse
  const canSelectConfidentialZec =
    to?.managed.protocolAssetId !== ZEC_ZCASH_ASSET ||
    canReverseFromPicker ||
    (nativeZecDestination === 'shielded' &&
      canMoveShieldSwapZecToUnifiedAddress(to, nativeZecRecipient, network))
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
    active &&
    latestDraft.current.revision === draftRevision &&
    (previewRequest?.purpose !== 'same-asset-zec-swap' ||
      useWalletStore.getState().getCurrentAccount()?.addresses.shielded ===
        previewRequest.externalRecipient)
  const {
    preview,
    loading: previewLoading,
    error: previewError,
    retry: retryPreview
  } = useConfidentialFundingPreview(active ? previewRequest : null, scopeKey)
  const review = useShieldSwapReview({
    active,
    account,
    canManageNear,
    from,
    to,
    trustedBalances,
    validAmount,
    previewRequest,
    preview,
    connectShieldRequired,
    network,
    amount,
    setAmount,
    nativeZecRecipient,
    nativeZecDestination,
    slippageBps,
    draftKey,
    busy,
    setBusy,
    error,
    setError,
    scopeStillCurrent,
    draftStillCurrent,
    navigate
  })
  reviewControls.current = {
    resetReview: review.resetReview,
    pauseReview: review.pauseReview
  }

  useLayoutEffect(() => {
    onStateChange({
      reviewing: active && Boolean(review.prepared || review.activeActivity),
      busy: active && busy
    })
  }, [active, review.prepared, review.activeActivity, busy, onStateChange])

  useLayoutEffect(() => () => onStateChange({ reviewing: false, busy: false }), [onStateChange])

  const noRoute = Boolean(
    Number(amount) > 0 &&
    !portfolioLoading &&
    model &&
    tokens.length > 0 &&
    (!from || !to || (validAmount && !previewRequest && !reverseUnavailableReason))
  )
  const previewNotice = getSwapQuoteNotice(noRoute ? SWAP_QUOTE_DISPLAY_ERROR : previewError)
  const previewOutput =
    preview && to
      ? formatBaseUnitDecimalAmount(preview.amountOutRaw, to.asset.metadata.decimals)
      : null
  const fromToken = resolveShieldFormCatalogToken(tokens, from)
  const toToken = resolveShieldFormCatalogToken(tokens, to)
  const fromDisplaySymbol = shieldFormDisplaySymbol(from)
  const toDisplaySymbol = shieldFormDisplaySymbol(to)
  const rememberToken = (side: 'in' | 'out', asset: ShieldFundingAsset | undefined) => {
    if (!preferenceScope || !asset) return
    const token = resolveShieldFormCatalogToken(tokens, asset)
    const symbol = shieldFormDisplaySymbol(asset)
    if (!token) return
    useSwapPreferences
      .getState()
      .setSavedSwapToken(preferenceScope, side, symbol ? { ...token, symbol } : token)
  }
  const switchAssets = () => {
    if (!from || !to || !canReverse) return
    if (nativeZecDestination && fromToken) {
      const destination = confidentialDestinationFormToken(from, fromToken)
      if (!destination) return
      if (nativeZecDestination === 'transparent') onSelectTransparentZecSwap?.(destination)
      else onSelectNativeZecSwap?.(destination)
      return
    }
    setFromId(to.asset.asset.id)
    setToId(from.asset.asset.id)
    if (preferenceScope && fromToken && toToken) {
      useSwapPreferences.getState().setSavedTokenSelection(preferenceScope, {
        tokenInId: toToken.assetId,
        tokenOutId: fromToken.assetId,
        tokenInSymbol: toDisplaySymbol ?? toToken.symbol,
        tokenOutSymbol: fromDisplaySymbol ?? fromToken.symbol
      })
    }
    setAmount('')
    setError(null)
  }
  const fromPrice = fromToken
    ? findCatalogPrice(prices, fromToken, network, 'confidential')?.priceUsd
    : undefined
  const toPrice = toToken
    ? findCatalogPrice(prices, toToken, network, 'confidential')?.priceUsd
    : undefined
  const displayOutput =
    previewOutput ??
    (previewLoading
      ? estimateSwapOutputFromPrices({
          amountIn: amount,
          tokenInPrice: fromPrice ? Number(fromPrice) : undefined,
          tokenOutPrice: toPrice ? Number(toPrice) : undefined
        })
      : '')
  const { fromFiat, toFiat } = getSwapAmountValues({
    amountIn: amount,
    amountOut: displayOutput,
    tokenInPrice: fromPrice ? Number(fromPrice) : undefined,
    tokenOutPrice: toPrice ? Number(toPrice) : undefined
  })
  const sourcePickerSwap = {
    excludedProtocolAssetId: to?.managed.protocolAssetId,
    includeConfidentialZec: canSelectConfidentialZec,
    includeNativeZec: Boolean(onSelectNativeZecSwap),
    includeTransparentZec: Boolean(onSelectTransparentZecSwap) && nativeZecTransparentRaw !== null,
    reversibleAssetId: canReverseFromPicker ? to?.asset.asset.id : undefined
  }
  const fromPickerChain = from ? shieldSwapPickerChain(from) : undefined
  const toPickerChain = to ? shieldSwapPickerChain(to) : undefined
  const nativeDestinationChain = nativeZecDestination
    ? getZcashTokenPickerChain(network)
    : undefined
  const connectShield = async () => {
    if (!connectShieldRequired || connecting || !scopeStillCurrent()) return
    setError(CONFIDENTIAL_SESSION_REQUIRED_ERROR)
    if ((await loadBalances(true)) && scopeStillCurrent()) {
      setError(current => (current === CONFIDENTIAL_SESSION_REQUIRED_ERROR ? null : current))
    }
  }
  const selectDestination = (row: {
    readonly kind: string
    readonly key: string
    readonly fundingSource?: 'transparent' | 'shielded'
  }) => {
    setNativeZecDestination(row.kind === 'native-zec' ? (row.fundingSource ?? null) : null)
    if (row.kind === 'confidential') {
      setToId(row.key)
      rememberToken(
        'out',
        options.find(asset => asset.asset.asset.id === row.key)
      )
    } else {
      rememberToken(
        'out',
        options.find(asset => asset.managed.protocolAssetId === ZEC_ZCASH_ASSET)
      )
    }
    setError(null)
    setPicker(null)
  }
  const selectSource = (key: string) => {
    const target = nativeZecDestination ? from : to
    const targetToken = nativeZecDestination ? fromToken : toToken
    const nativeDestination =
      target && targetToken && target.managed.protocolAssetId !== ZEC_ZCASH_ASSET
        ? (confidentialDestinationFormToken(target, targetToken) ?? undefined)
        : undefined
    if (key === SHIELD_SWAP_ZEC_TRANSPARENT_SELECTION_ID) {
      onSelectTransparentZecSwap?.(nativeDestination)
    } else if (key === SHIELD_SWAP_ZEC_NATIVE_SELECTION_ID) {
      onSelectNativeZecSwap?.(nativeDestination)
    } else {
      const intents = zecSourceOptions.find(option => option.kind === 'intents')
      const assetId =
        key === SHIELD_SWAP_ZEC_INTENTS_SELECTION_ID ? (intents?.intentsWalletAssetId ?? key) : key
      if (canReverseFromPicker && assetId === to?.asset.asset.id) {
        switchAssets()
        setPicker(null)
        return
      }
      setFromId(assetId)
      rememberToken(
        'in',
        sourceChoices.find(asset => asset.asset.asset.id === assetId)
      )
      setAmount('')
      setError(null)
    }
    setPicker(null)
  }

  return {
    active,
    account,
    activeAccount,
    canManageNear,
    hardware,
    preferredSourceId,
    preferredDestinationId,
    nativeZecDestination,
    nativeZecDestinationKey: nativeZecDestination
      ? nativeZecDestinationKey(nativeZecDestination)
      : undefined,
    status,
    hidden,
    tokens,
    sharedPair,
    fromId,
    toId,
    amountFocusToken,
    from,
    to,
    fromToken,
    toToken,
    fromDisplaySymbol,
    toDisplaySymbol,
    fromPickerChain,
    toPickerChain,
    nativeDestinationChain,
    amount,
    fromFiat,
    toFiat,
    fromPrice,
    toPrice,
    balance,
    balanceLoading,
    busy,
    connecting,
    visibleAmountError,
    currentBalance,
    trustedBalances,
    canReverse,
    reverseUnavailableReason,
    displayOutput,
    previewLoading,
    nativeZecRecipient,
    preview,
    previewOutput,
    previewRequest,
    slippage,
    actionError,
    balanceNotice,
    noRoute,
    previewError,
    previewNotice,
    retryPreview,
    connectShieldRequired,
    validAmount,
    error,
    picker,
    setPicker,
    sourcePickerSwap,
    confidentialFromAssetId,
    zecSourceOptions,
    sourceSelectedKey:
      zecSourceOptions.find(option => option.intentsWalletAssetId === confidentialFromAssetId)
        ?.selectionId ??
      from?.asset.asset.id ??
      undefined,
    switchAssets,
    selectDestination,
    selectSource,
    connectShield,
    changeAmount: (value: string) => {
      if (!fromId && from) setFromId(from.asset.asset.id)
      setAmount(value)
      setError(null)
    },
    useMaximum: () => {
      if (!from || !trustedBalances) return
      if (!fromId) setFromId(from.asset.asset.id)
      const maximumRaw = resolveTransferMaximum({
        mode: 'reserve',
        availableRaw: shieldFundingAvailableRaw(from, trustedBalances),
        payFeeFromAsset: false
      })
      setAmount(formatBaseUnitDecimalAmount(maximumRaw, from.asset.metadata.decimals))
      setError(null)
    },
    review
  }
}
