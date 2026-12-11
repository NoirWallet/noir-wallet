import type { ShieldFundsFormProps } from '@/popup/pages/shield/model/funds-route'
import type { ConfidentialActivityDisplay } from '@/popup/components/transaction/ConfidentialActivitySheet'
import type { ConfidentialFundingPlan } from '@/core/transactions/confidential-funding'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { FundingSource } from '@/types'
import type { ShieldProvider } from '@/popup/services/asset-domains'
import type { ShieldTransferPreference } from '@/popup/pages/shield/model/transfer-preference'
import type {
  BalanceTransferIntent,
  TransferDomain
} from '@/popup/services/private-balance-transfer'
import {
  balanceTransferLabel,
  fixedTransferSide,
  resolveBalanceTransferIntent
} from '@/popup/services/private-balance-transfer'
import { fixedShieldFundsDomains } from '@/popup/pages/shield/model/funds-route'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import {
  initialBalanceTransferDraft,
  readBalanceTransferAssetHint,
  readBalanceTransferDraft
} from '@/popup/services/balance-transfer-draft'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { shieldDepositSource } from '@/popup/pages/shield/model/deposit-route'
import { shieldTransferPreferenceKey } from '@/popup/pages/shield/model/transfer-preference'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate as useRouterNavigate, useSearchParams } from 'react-router-dom'
import { useNavigate } from '@/popup/provider/Router'
import { useSettingsStore } from '@/store/settings-store'
import { useSwapPreferences } from '@/store/swap-store'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import { useWalletStore } from '@/store/wallet-store'
import { useZcashBalance } from '@/popup/hooks/usePortfolioSnapshot'

export function useDepositWithdrawSession({
  receiveEntry,
  fixedShield
}: {
  readonly receiveEntry: boolean
  readonly fixedShield?: ShieldFundsFormProps
}) {
  const [params] = useSearchParams()
  const swapSlippageBps = useSwapPreferences(state => Math.round(state.slippage * 100))
  const quoteMode = useSwapPreferences(state => state.quoteMode)
  const location = useLocation()
  const routerNavigate = useRouterNavigate()
  const fixedDirection = fixedShield?.direction
  const [shieldSlippageBps, setShieldSlippageBps] = useState(1)
  const slippageBps = fixedDirection === 'shield' ? shieldSlippageBps : swapSlippageBps
  const fixedDomains = fixedDirection ? fixedShieldFundsDomains(fixedDirection) : null
  const walletMode: 'private' | 'public' =
    !fixedDirection &&
    (params.get('mode') === 'private' || (receiveEntry && params.get('from') === 'private'))
      ? 'private'
      : 'public'
  const routeFrom = fixedDomains?.from ?? params.get('from')
  const routeTo = fixedDomains?.to ?? (receiveEntry ? 'shield' : params.get('to'))
  const intent: BalanceTransferIntent | null = fixedDirection
    ? null
    : receiveEntry
      ? 'deposit'
      : resolveBalanceTransferIntent(params.get('intent'))
  const fixedSide = fixedTransferSide(intent)
  const routeAssetId = fixedShield ? (fixedShield.assetId ?? null) : params.get('assetId')
  const startsWithPicker =
    !receiveEntry && !routeAssetId && (fixedDirection === 'unshield' || intent === 'withdraw')
  const entry = receiveEntry ? 'shield' : params.get('entry')
  const shieldEntry =
    Boolean(fixedDirection) ||
    receiveEntry ||
    (entry === 'shield' &&
      (params.get('provider') === null || params.get('provider') === 'near-confidential'))
  const { goBack, navigate } = useNavigate()
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const wallets = useWalletStore(state => state.wallets)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWallet = useWalletStore(state => state.getCurrentWallet())
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const endpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const { activeAccount, catalog, loading: accountLoading } = useActiveAccountNetworks()
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const scopeKey = `${currentNetwork}:${effective?.walletId ?? ''}:${effective?.accountId ?? ''}:${endpointRuntimeKey}`
  const preferenceKey =
    shieldEntry && !receiveEntry && !fixedDirection && effective
      ? shieldTransferPreferenceKey(currentNetwork, effective.walletId, effective.accountId)
      : null
  const draftState = fixedDirection ? null : location.state
  const initialDraft = initialBalanceTransferDraft({
    state: draftState,
    scope: scopeKey,
    mode: walletMode,
    routeFrom,
    routeTo,
    routeAssetId,
    intent
  })
  const initialRouteState = useRef(draftState).current
  const launchDraft = initialBalanceTransferDraft({
    state: initialRouteState,
    scope: scopeKey,
    mode: walletMode,
    routeFrom,
    routeTo,
    routeAssetId,
    intent
  })
  const restoredLaunchDraft = readBalanceTransferDraft(initialRouteState, scopeKey)
  const launchHasDraft =
    restoredLaunchDraft !== null &&
    (!fixedSide || restoredLaunchDraft[fixedSide] === launchDraft[fixedSide])
  const moveAssetHint = readBalanceTransferAssetHint(location.state, scopeKey, initialDraft.assetId)
  const latestScopeKey = useRef(scopeKey)
  latestScopeKey.current = scopeKey
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [retry, setRetry] = useState(0)
  const [assetPickerOpen, setAssetPickerOpen] = useState(startsWithPicker)
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false)
  const [destinationAssetId, setDestinationAssetId] = useState<string | null>(
    initialDraft.destinationAssetId ?? null
  )
  const [domainPicker, setDomainPicker] = useState<'from' | 'to' | null>(null)
  const [providerPickerOpen, setProviderPickerOpen] = useState(false)
  const [receiveExternal, setReceiveExternal] = useState(
    () => shieldDepositSource(routeFrom) === 'external'
  )
  const [receiveFundingSource, setReceiveFundingSource] = useState<FundingSource>(() =>
    routeFrom === 'zcash-shield' ? 'shielded' : 'transparent'
  )
  const [preferredReceiveProvider, setPreferredReceiveProvider] = useState<ShieldProvider | null>(
    () => {
      if (fixedShield) return fixedShield.provider ?? null
      const provider = params.get('provider')
      return provider === 'zcash-shield' || provider === 'near-confidential' ? provider : null
    }
  )
  const [nativeReceiveState, setNativeReceiveState] = useState({ reviewing: false, busy: false })
  const [shieldActivity, setShieldActivity] = useState<{
    plan: ConfidentialFundingPlan
    display?: ConfidentialActivityDisplay
  } | null>(null)
  const [pickerAccountId, setPickerAccountId] = useState<string | null>(null)
  const [draftScope, setDraftScope] = useState(scopeKey)
  const [selectedAssetId, setSelectedAssetId] = useState(initialDraft.assetId)
  const [from, setFrom] = useState<TransferDomain>(initialDraft.from)
  const [to, setTo] = useState<TransferDomain>(initialDraft.to)
  const usesConfidentialBalances =
    (from === 'shield' || to === 'shield') &&
    (!receiveEntry || (!receiveExternal && preferredReceiveProvider !== 'zcash-shield'))
  const {
    model: portfolio,
    status: loadState,
    settled: portfolioSettled,
    refresh: refreshPortfolio,
    prices: assetPrices
  } = useWalletAssets(effective?.walletId ?? null, effective?.accountId ?? null, {
    refreshConfidential: usesConfidentialBalances
  })
  const zcashBalance = useZcashBalance(
    currentNetwork,
    effective?.walletId ?? null,
    effective?.accountId ?? null
  )
  const fixedActionLabel: 'Shield' | 'Unshield' | undefined =
    fixedDirection === 'shield' ? 'Shield' : fixedDirection ? 'Unshield' : undefined
  const actionLabel =
    fixedActionLabel ?? balanceTransferLabel(intent ?? (to === 'public' ? 'withdraw' : 'deposit'))
  const [amount, setAmount] = useState(initialDraft.amount)
  const [method, setMethod] = useState<'cluster' | 'directly'>(initialDraft.method)
  const [evmMoveFee, setEvmMoveFee] = useState<EvmFeeSelection>({
    kind: 'tier',
    tier: 'standard'
  })
  const [maxSelected, setMaxSelected] = useState(initialDraft.maxSelected)
  const maximumShield = fixedDirection === 'shield' && maxSelected
  const [loadedPreference, setLoadedPreference] = useState<{
    key: string
    value: ShieldTransferPreference | null
  } | null>(null)
  const rememberedMove = loadedPreference?.key === preferenceKey ? loadedPreference.value : null
  const preferenceReady = loadedPreference?.key === preferenceKey
  const [preferenceAppliedScope, setPreferenceAppliedScope] = useState<string | null>(null)
  const userEditedMove = useRef(false)
  const explicitAssetSelection = useRef(Boolean(routeAssetId))
  const userPickedMethod = useRef(launchHasDraft)

  const scopeStillCurrent = () => {
    const wallet = useWalletStore.getState()
    return Boolean(
      mounted.current &&
      latestScopeKey.current === scopeKey &&
      effective &&
      wallet.currentWalletId === currentWalletId &&
      wallet.currentAccountId === currentAccountId &&
      wallet.currentNetwork === currentNetwork
    )
  }

  return {
    receiveEntry,
    fixedShield,
    params,
    swapSlippageBps,
    quoteMode,
    location,
    routerNavigate,
    fixedDirection,
    shieldSlippageBps,
    setShieldSlippageBps,
    slippageBps,
    fixedDomains,
    walletMode,
    routeFrom,
    routeTo,
    intent,
    fixedSide,
    routeAssetId,
    startsWithPicker,
    entry,
    shieldEntry,
    goBack,
    navigate,
    currentWalletId,
    currentAccountId,
    wallets,
    accountDisplayNames,
    currentNetwork,
    currentWallet,
    balancesHidden,
    endpointRuntimeKey,
    activeAccount,
    catalog,
    accountLoading,
    effective,
    scopeKey,
    preferenceKey,
    draftState,
    initialDraft,
    initialRouteState,
    launchDraft,
    restoredLaunchDraft,
    launchHasDraft,
    moveAssetHint,
    latestScopeKey,
    mounted,
    retry,
    setRetry,
    assetPickerOpen,
    setAssetPickerOpen,
    networkPickerOpen,
    setNetworkPickerOpen,
    destinationAssetId,
    setDestinationAssetId,
    domainPicker,
    setDomainPicker,
    providerPickerOpen,
    setProviderPickerOpen,
    receiveExternal,
    setReceiveExternal,
    receiveFundingSource,
    setReceiveFundingSource,
    preferredReceiveProvider,
    setPreferredReceiveProvider,
    nativeReceiveState,
    setNativeReceiveState,
    shieldActivity,
    setShieldActivity,
    pickerAccountId,
    setPickerAccountId,
    draftScope,
    setDraftScope,
    selectedAssetId,
    setSelectedAssetId,
    from,
    setFrom,
    to,
    setTo,
    usesConfidentialBalances,
    portfolio,
    loadState,
    portfolioSettled,
    refreshPortfolio,
    assetPrices,
    zcashBalance,
    fixedActionLabel,
    actionLabel,
    amount,
    setAmount,
    method,
    setMethod,
    evmMoveFee,
    setEvmMoveFee,
    maxSelected,
    setMaxSelected,
    maximumShield,
    loadedPreference,
    setLoadedPreference,
    rememberedMove,
    preferenceReady,
    preferenceAppliedScope,
    setPreferenceAppliedScope,
    userEditedMove,
    explicitAssetSelection,
    userPickedMethod,
    scopeStillCurrent
  }
}

export type DepositWithdrawSession = ReturnType<typeof useDepositWithdrawSession>
