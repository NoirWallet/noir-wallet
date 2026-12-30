import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import { getAccountDisplayName } from '@/lib/format'
import { InsufficientBalanceError } from '@/lib/errors'
import {
  EvmWalletClientError,
  evmWalletClient,
  type EvmTransferReview,
  type EvmTransferSubmission
} from '@/popup/services/evm-wallet-client'
import {
  formatBaseUnitAmount,
  formatBaseUnitDecimalAmount,
  formatSendFiatValue,
  isAmountDraft,
  parseDisplayUnitAmount
} from '@/lib/number-format'
import {
  completeHardwareExternalSignature,
  handoffWalletConfirm,
  usesWalletSigning,
  resumeHardwareExternalSignature
} from '@/popup/services/wallet-signing'
import { openModal } from '@/popup/provider/ModalManager'
import { useNavigate } from '@/popup/provider/Router'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import { useTranslation } from '@/i18n'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain'
import {
  displayedEvmMaximumFeeWei,
  getEvmFeeTierPreviews
} from '@/popup/services/network-fee-presentation'
import {
  areEvmFeeSelectionsEqual,
  type EvmFeeEstimate,
  type EvmFeeSelection
} from '@/infrastructure/chains/evm'
import { useEvmConfirmationEstimate } from '@/popup/hooks/useEvmConfirmationEstimate'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import {
  createNativeTransferSource,
  estimateNativeTransferMaximum
} from '@/popup/services/transfer-maximum'
import {
  fallbackTransferMaximum,
  isTransferAmountSpendable
} from '@/core/transactions/transfer-maximum'
import {
  getEvmTransferBalanceError,
  getEvmSendPrepareError,
  getEvmTokenFeeBalanceError,
  buildPrivateEvmTransferPath,
  resolveEvmNativeMaximumAmount,
  type EvmSendSourceMode
} from '@/popup/services/evm-send-validation'
import { resolvePortfolioTransferAvailability } from '@/popup/services/transfer-availability'
import { useEvmSendSupport } from '@/popup/hooks/useEvmSendSupport'
import { carryQuotePreview } from '@/popup/hooks/useQuoteReview'
import { rheaQuoteTerms } from '@/popup/services/quote-review'
import { getShieldTransferChainIds } from '@/popup/services/shield-transfer'
import {
  isCurrentAccountPrivateEvmAddress,
  resolveEvmAddressRole
} from '@/core/accounts/evm-address-role'
import {
  createEvmSendIntentKey,
  getEvmSendRecipientError,
  getEvmSendPrivacyWarning,
  resolveEvmSendAvailableRaw,
  resolveEvmSendRoute
} from '@/popup/services/evm-send-routing'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { useSwapPreferences } from '@/store/swap-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { LatestAttempt } from '@/lib/async-utils'
import { getRheaSwapErrorMessage, rheaSwapClient } from '@/popup/services/rhea-swap-client'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import {
  accountNetworksClient,
  type AccountNetworksCatalogView,
  type AccountNetworksView
} from '@/popup/services/account-networks-client'
import { receiveTargetsClient } from '@/popup/services/receive-targets-client'
import { getEnabledSwapChains } from '@/popup/services/swap-catalog-loading'
import { getRheaSwapQuoteDeadline, isRheaSwapQuoteFresh } from '@/popup/services/swap-page-model'
import {
  feeCoverageSwapType,
  quotedDebitRaw,
  swapTypeFeeCoverage
} from '@/popup/services/near-confidential-send'
import {
  buildPublicPrivateSendPath,
  buildPublicPrivateSendPreviewRequest,
  createPublicPrivateSendPreviewKey,
  getPublicPrivateSendRouteCost,
  resolvePublicPrivateSendQuotePair
} from '@/popup/services/public-private-send-preview'
import type { RheaSwapQuoteView, RheaSwapToken } from '@/core/services/rhea-swap'
import { readEvmSendDestinationSupport } from '@/popup/services/evm-send-catalog'
import { createCrossChainSendCapabilities } from '@/popup/services/cross-chain-send-assets'
import { useGasStationPayment, useGasStationSupport } from '@/popup/pages/gas-station/gas-panel'
import { findBuiltinEvmNetworkConfig } from '@/config/networks'

interface EvmSendAsset {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
}

interface PreparedReview {
  readonly intentKey: string
  readonly sourceMode: EvmSendSourceMode
  readonly sourceAddress: string
  readonly privacyWarning: string | null
  readonly amount: string
  readonly amountRaw: string
  readonly recipient: string
  readonly feeSelection: EvmFeeSelection
  readonly value: EvmTransferReview
}

interface PrivateSendPreview {
  readonly key: string
  readonly sourceAmountRaw: string
  readonly quote: RheaSwapQuoteView
  readonly routeCost: string | null
  readonly estimatedReceive: string
  readonly sourceToken: RheaSwapToken
  readonly destinationToken: RheaSwapToken
  readonly swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  readonly requestedAmount: string
}

export function useEvmSendTransfer({
  active,
  onSelectAsset,
  onSelectShield,
  destinationNetworks,
  onOpenDestinationNetworks,
  onSelectDestinationNetwork,
  catalogAccount,
  catalog,
  selection,
  portfolio,
  priceUsd,
  sourceMode,
  onFundPrivate,
  initialRecipient,
  initialAmount,
  initialDraft,
  onSubmitted
}: {
  active: boolean
  walletMode: 'public' | 'private'
  onSelectAsset: (draft: Readonly<{ recipient: string; amount: string }>) => void
  onSelectShield: (recipient: string, amount: string) => void
  destinationNetworks: readonly {
    chainId: string
    name: string
    icon: string
    switchesAsset?: boolean
  }[]
  onOpenDestinationNetworks: () => void
  onSelectDestinationNetwork: (
    destinationChainId: string,
    draft: Readonly<{ recipient: string; amount: string }>
  ) => void | Promise<void>
  catalogAccount: AccountNetworksView
  catalog: AccountNetworksCatalogView | null
  selection: EvmSendAsset
  portfolio: PortfolioReadModel
  priceUsd: string | null
  sourceMode: EvmSendSourceMode
  onFundPrivate?: () => void
  initialRecipient?: string
  initialAmount?: string
  initialDraft?: Readonly<{
    recipient: string
    amount: string
    maximum: boolean
    sendPrivately: true
    swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  }>
  onSubmitted: (submission: EvmTransferSubmission) => void
}) {
  const [amountDraft, setAmount] = useState(initialAmount ?? '')
  const [privateSendScope, setPrivateSendScope] = useState<string | null>(null)
  const [feeCoverage, setFeeCoverage] = useState<'cover' | 'deduct'>('deduct')
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false)
  const [recipient, setRecipient] = useState(initialRecipient ?? '')
  const [selectedRecipient, setSelectedRecipient] = useState<{
    address: string
    name: string
  } | null>(null)
  const [feeSelection, setFeeSelection] = useState<EvmFeeSelection>({
    kind: 'tier',
    tier: DEFAULT_NETWORK_FEE_TIER
  })
  const [error, setError] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [approving, setApproving] = useState(false)
  const [updatingFee, setUpdatingFee] = useState(false)
  const [review, setReview] = useState<PreparedReview | null>(null)
  const [reviewedFeeDetails, setReviewedFeeDetails] = useState<EvmFeeEstimate | null>(null)
  const [privatePreview, setPrivatePreview] = useState<PrivateSendPreview | null>(null)
  const [privatePreviewLoading, setPrivatePreviewLoading] = useState(false)
  const [privatePreviewError, setPrivatePreviewError] = useState<string | null>(null)
  const [privatePreviewRetry, setPrivatePreviewRetry] = useState(0)
  const pendingReview = useRef<EvmTransferReview | null>(null)
  const reviewAttempt = useRef(new LatestAttempt())
  const { navigate } = useNavigate()
  const asset = selection.asset
  const inputAmount = isAmountDraft(amountDraft, asset.metadata.decimals) ? amountDraft : ''
  const chain = selection.chain
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const networkMode = useWalletStore(state => state.currentNetwork)
  const slippage = useSwapPreferences(state => state.slippage)
  const quoteMode = useSwapPreferences(state => state.quoteMode)
  const endpoints = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const effectiveAccount = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: catalogAccount
  })
  const walletId = effectiveAccount?.walletId ?? null
  const accountId = effectiveAccount?.accountId ?? null
  const activeAccount =
    catalogAccount?.walletId === walletId && catalogAccount.accountId === accountId
      ? catalogAccount
      : null
  const shieldSourceAvailable =
    getShieldTransferChainIds(activeAccount, networkMode === 'mainnet').length > 0
  const accountDisplayName =
    activeAccount && walletId && accountId
      ? getAccountDisplayName(
          walletId,
          accountId,
          activeAccount.accountDisplayName,
          accountDisplayNames
        )
      : 'Account'
  const accountNetwork = activeAccount?.networks.find(
    network => network.chain.id === chain.chain.id
  )
  const mainSourceAddress = accountNetwork?.addresses.find(
    address => address.preferredForReceive
  )?.value
  const privateSourceAddress = accountNetwork?.privateExecutionAddress
  const bundledAsset = asset.source !== 'user-added'
  const domainAvailableRaw = resolveEvmSendAvailableRaw(asset.balance, sourceMode)
  const availableRaw = domainAvailableRaw ?? '0'
  const evmNative = portfolio.assets.find(
    candidate =>
      candidate.asset.chainId === asset.asset.chainId && candidate.asset.kind === 'native'
  )
  const nativeCurrencySymbol =
    evmNative?.metadata.symbol ??
    chain.assets.find(item => item.asset.kind === 'native')?.metadata.symbol
  const nativeSymbol = nativeCurrencySymbol ?? 'Native asset'
  const nativeDecimals = evmNative?.metadata.decimals ?? 18
  const domainNativeAvailableRaw = resolveEvmSendAvailableRaw(evmNative?.balance, sourceMode)
  const nativeAvailableRaw = domainNativeAvailableRaw ?? '0'
  const tokenFeeBalanceError =
    domainNativeAvailableRaw === null
      ? null
      : getEvmTokenFeeBalanceError(asset.asset.kind, domainNativeAvailableRaw, nativeCurrencySymbol)
  const sourceAddress = sourceMode === 'private' ? privateSourceAddress : mainSourceAddress
  const accountContextKey = JSON.stringify([
    walletId,
    accountId,
    networkMode,
    endpoints,
    chain.chain.id,
    sourceMode,
    sourceAddress
  ])
  const support = useEvmSendSupport(chain.chain, asset.asset, accountContextKey, active)
  const destinationNetworkOptions = useMemo(
    () =>
      networkPickerOpen
        ? destinationNetworks.map(option => {
            if (option.switchesAsset) {
              return { id: option.chainId, name: option.name, icon: option.icon, priority: 0 }
            }
            const availability = readEvmSendDestinationSupport({
              sourceAssetId: asset.asset.id,
              destinationChainId: option.chainId,
              capabilities: createCrossChainSendCapabilities(__ENABLED_CHAIN_FEATURE_FLAGS__)
            })
            return {
              id: option.chainId,
              name: option.name,
              icon: option.icon,
              disabled: availability.status === 'unavailable',
              priority:
                availability.status === 'available' ? 0 : availability.status === 'unknown' ? 1 : 2,
              note: availability.disabledReason
            }
          })
        : [],
    [networkPickerOpen, destinationNetworks, asset.asset.id, support.loading]
  )
  const privacyScope = `${accountContextKey}:${asset.asset.id}`
  const sendPrivately = sourceMode === 'main' && privateSendScope === privacyScope
  const { t } = useTranslation()
  const route = resolveEvmSendRoute(sourceMode, support.support, sendPrivately)
  const recipientRole = resolveEvmAddressRole(
    recipient,
    chain.chain.id,
    activeAccount ? catalog?.accounts : []
  )
  const reviewRecipientRole = review
    ? resolveEvmAddressRole(
        review.recipient,
        chain.chain.id,
        activeAccount ? catalog?.accounts : []
      )
    : 'unknown'
  const canMoveRecipient =
    Boolean(onFundPrivate) &&
    isCurrentAccountPrivateEvmAddress(recipient, chain.chain.id, activeAccount)
  const recipientContactName =
    selectedRecipient?.address === recipient ? selectedRecipient.name : undefined
  const recipientPolicyError = getEvmSendRecipientError(
    sourceMode,
    recipientRole,
    sendPrivately,
    canMoveRecipient
  )
  const validRecipient =
    /^0x[0-9a-fA-F]{40}$/.test(recipient) && !/^0x0{40}$/i.test(recipient) && !recipientPolicyError
  const isNative = asset.asset.kind === 'native'
  const usesBufferedMaximum = route === 'confidential' && isNative
  const gasStationSupported = useGasStationSupport({
    chainId: chain.chain.id,
    family: chain.chain.family,
    sourceDomain: 'public'
  })
  const formFeeKey = feeSelection.kind === 'tier' ? 'tier' : JSON.stringify(feeSelection)
  const maximumRequestKey = `${accountContextKey}:${asset.asset.id}:${recipient}:${availableRaw}:${JSON.stringify(feeSelection)}:${route}:${gasStationSupported}`
  const {
    maxSelected,
    selectedAmount,
    maximumPending,
    estimation: maximum,
    selectMaximum: selectSharedMaximum,
    clearMaximum,
    restoreMaximum
  } = useMaximumSelection({
    scope: privacyScope,
    priceUsd,
    draft: { availableRaw: domainAvailableRaw },
    reserve:
      !isNative || usesBufferedMaximum
        ? {
            family: 'evm',
            availableRaw: domainAvailableRaw,
            decimals: asset.metadata.decimals,
            payFeeFromAsset: isNative
          }
        : undefined,
    amount: inputAmount,
    onAmountChange: setAmount,
    followReserve: active && usesBufferedMaximum && domainAvailableRaw !== null && !review,
    estimate: {
      decimals: asset.metadata.decimals,
      prefetch: false,
      refreshOnExpiry: false,
      enabled:
        active &&
        route === 'onchain' &&
        isNative &&
        validRecipient &&
        Boolean(sourceAddress) &&
        BigInt(availableRaw) > 0n,
      requestKey: maximumRequestKey,
      fallback: () =>
        fallbackTransferMaximum(
          createNativeTransferSource({ asset, chain, availableRaw, sender: sourceAddress ?? '' }),
          priceUsd
        ),
      estimate: () =>
        estimateNativeTransferMaximum({
          source: createNativeTransferSource({
            asset,
            chain,
            availableRaw,
            sender: sourceAddress ?? ''
          }),
          recipient,
          feeSelection,
          executionMode: sourceMode,
          ...(gasStationSupported ? { stationPaysGas: true } : {})
        })
    }
  })
  const followedAmount =
    active && maxSelected && route === 'onchain' && isNative && !review
      ? (selectedAmount ?? '')
      : inputAmount
  const restoreDraftMaximum = useEffectEvent(restoreMaximum)
  const restoredDraft = useRef<string | null>(null)
  useEffect(() => {
    if (!initialDraft || sourceMode !== 'main') return
    const key = JSON.stringify([privacyScope, initialDraft])
    if (restoredDraft.current === key) return
    restoredDraft.current = key
    setAmount(initialDraft.amount)
    setRecipient(initialDraft.recipient)
    setSelectedRecipient(null)
    if (initialDraft.maximum) restoreDraftMaximum(initialDraft.amount)
    else clearMaximum()
    setPrivateSendScope(privacyScope)
    setFeeCoverage(swapTypeFeeCoverage(initialDraft.swapType))
  }, [initialDraft, privacyScope, sourceMode, clearMaximum])

  useEffect(() => {
    if (initialRecipient && /^0x[0-9a-fA-F]{40}$/.test(initialRecipient)) {
      setRecipient(initialRecipient)
      setSelectedRecipient(null)
    }
  }, [asset.asset.id, initialRecipient])

  useEffect(
    () => () => {
      reviewAttempt.current.invalidate()
      currentIntent.current = null
      const pending = pendingReview.current
      if (pending) void evmWalletClient.rejectTransfer(pending.graph.root.id).catch(() => {})
    },
    []
  )

  const followedAmountRaw = useMemo(() => {
    try {
      return parseDisplayUnitAmount(followedAmount, asset.metadata.decimals)
    } catch {
      return null
    }
  }, [followedAmount, asset.metadata.decimals])
  const reviewContext = {
    contextKey: accountContextKey,
    assetId: asset.asset.id,
    assetReference: asset.asset.reference,
    decimals: asset.metadata.decimals,
    route,
    recipientRole
  }
  const intentKey = createEvmSendIntentKey({
    ...reviewContext,
    recipient,
    amountRaw: followedAmountRaw
  })
  const gas = useGasStationPayment({
    active,
    intentKey,
    chainId: chain.chain.id
  })
  const amount =
    gas.review || gas.frozen
      ? maxSelected && route === 'onchain' && isNative
        ? (selectedAmount ?? inputAmount)
        : inputAmount
      : followedAmount
  const amountRaw = useMemo(() => {
    try {
      return parseDisplayUnitAmount(amount, asset.metadata.decimals)
    } catch {
      return null
    }
  }, [amount, asset.metadata.decimals])
  const currentIntent = useRef<string | null>(intentKey)
  currentIntent.current = active ? intentKey : null
  useEffect(() => {
    if (active) return
    reviewAttempt.current.invalidate()
    setPreparing(false)
    setUpdatingFee(false)
    setReview(null)
    setReviewedFeeDetails(null)
    const pending = pendingReview.current
    pendingReview.current = null
    if (pending) void evmWalletClient.rejectTransfer(pending.graph.root.id).catch(() => {})
  }, [active])
  const handleMoveRecipient = async (targetAddress = recipient) => {
    if (
      !onFundPrivate ||
      !isCurrentAccountPrivateEvmAddress(targetAddress, chain.chain.id, activeAccount) ||
      currentIntent.current !== intentKey
    )
      return
    try {
      const latestCatalog = await accountNetworksClient.getCatalog()
      if (!latestCatalog) throw new Error('Account directory unavailable')
      const current = useWalletStore.getState()
      const latestIdentity = resolveEffectiveActiveAccountIdentity({
        currentWalletId: current.currentWalletId,
        currentAccountId: current.currentAccountId,
        nativeAccount: latestCatalog.accounts.find(account => account.active) ?? null
      })
      const latestAccount = latestCatalog.accounts.find(
        account =>
          account.walletId === latestIdentity?.walletId &&
          account.accountId === latestIdentity.accountId
      )
      if (
        currentIntent.current !== intentKey ||
        current.currentNetwork !== networkMode ||
        latestIdentity?.walletId !== walletId ||
        latestIdentity.accountId !== accountId ||
        !latestAccount?.active ||
        !isCurrentAccountPrivateEvmAddress(targetAddress, chain.chain.id, latestAccount)
      ) {
        return
      }
      onFundPrivate?.()
    } catch {
      if (currentIntent.current === intentKey) setError('Unable to verify the current account.')
    }
  }
  useEffect(() => {
    reviewAttempt.current.invalidate()
    setPreparing(false)
    setUpdatingFee(false)
    setError(null)
  }, [accountContextKey, asset.asset.id, route])
  useEffect(() => {
    if (gas.frozen) return
    if (review && review.intentKey !== intentKey) {
      reviewAttempt.current.invalidate()
      const pending = pendingReview.current
      pendingReview.current = null
      setReview(null)
      if (pending) void evmWalletClient.rejectTransfer(pending.graph.root.id).catch(() => {})
    }
  }, [gas.frozen, intentKey, review])
  const transferAvailability = resolvePortfolioTransferAvailability({
    balanceRaw: availableRaw,
    decimals: asset.metadata.decimals,
    isNative: asset.asset.kind === 'native',
    maximumRaw: maximum.value?.amountRaw ?? null
  })
  const spendableRaw = transferAvailability.amountRaw
  const maxHighlighted =
    maxSelected ||
    (amountRaw !== null &&
      BigInt(amountRaw) > 0n &&
      amountRaw === spendableRaw &&
      (asset.asset.kind === 'token' || maximum.value !== null))
  const validAmount =
    domainAvailableRaw !== null &&
    domainNativeAvailableRaw !== null &&
    (sendPrivately && feeCoverage === 'cover'
      ? amountRaw !== null && BigInt(amountRaw) > 0n
      : isTransferAmountSpendable(amountRaw, spendableRaw))
  const privatePreviewInputs = {
    network: networkMode,
    walletId: walletId ?? '',
    accountId: accountId ?? '',
    endpointKey: endpoints,
    portfolioWalletId: portfolio.scope.keyDomainId,
    portfolioAccountId: portfolio.scope.accountId,
    assetId: asset.asset.id,
    assetReference: asset.asset.reference,
    assetDecimals: asset.metadata.decimals,
    chainId: chain.chain.id,
    sender: sourceAddress ?? '',
    recipient,
    amountRaw: amountRaw ?? '',
    amount,
    slippage,
    quoteMode,
    swapType: feeCoverageSwapType(feeCoverage),
    feeSelectionKey: formFeeKey,
    portfolio,
    chain,
    asset
  } as const
  const privatePreviewKey =
    active &&
    sendPrivately &&
    route === 'confidential' &&
    networkMode === 'mainnet' &&
    validAmount &&
    validRecipient &&
    sourceAddress &&
    walletId &&
    accountId &&
    amountRaw
      ? createPublicPrivateSendPreviewKey(privatePreviewInputs)
      : null
  const latestPrivatePreviewInputs = useRef(privatePreviewInputs)
  latestPrivatePreviewInputs.current = privatePreviewInputs
  const currentPrivatePreviewKey = useRef(privatePreviewKey)
  currentPrivatePreviewKey.current = privatePreviewKey
  const privatePreviewReady = Boolean(
    privatePreviewKey &&
    privatePreview?.key === privatePreviewKey &&
    isRheaSwapQuoteFresh(privatePreview.quote)
  )
  const coverDebitExceedsBalance = Boolean(
    sendPrivately &&
    feeCoverage === 'cover' &&
    privatePreviewReady &&
    privatePreview?.quote.amountIn &&
    spendableRaw !== null &&
    BigInt(privatePreview.quote.amountIn) > BigInt(spendableRaw)
  )
  useEffect(() => {
    if (!privatePreviewKey) {
      setPrivatePreview(null)
      setPrivatePreviewLoading(false)
      setPrivatePreviewError(null)
      return
    }
    let cancelled = false
    let heldQuoteHandle: string | null = null
    let expiryTimer: number | undefined
    setPrivatePreview(null)
    setPrivatePreviewLoading(true)
    setPrivatePreviewError(null)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const {
            walletId,
            accountId,
            sender,
            portfolio,
            chain,
            asset,
            network,
            endpointKey,
            recipient,
            amount,
            amountRaw,
            slippage,
            quoteMode,
            swapType,
            feeSelectionKey
          } = latestPrivatePreviewInputs.current
          const descriptor = getEnabledSwapChains([chain.chain])[0]
          if (!descriptor) throw new Error('Confidential route unavailable')
          const [catalog, targets] = await Promise.all([
            rheaSwapClient
              .listTokens({
                direction: 'from',
                tokenListChainIds: [descriptor.tokenListChainId]
              })
              .catch(() => null),
            receiveTargetsClient.getAdditionalTargets({ keyDomainId: walletId, accountId })
          ])
          if (cancelled || currentPrivatePreviewKey.current !== privatePreviewKey) return
          if (!targets) throw new Error('Confidential route unavailable')
          const pair = resolvePublicPrivateSendQuotePair({
            assetId: asset.asset.id,
            chainId: chain.chain.id,
            sender,
            portfolio,
            receiveTargets: targets,
            sourceTokens: catalog?.tokens ?? [],
            destinationTokens: catalog?.tokens ?? []
          })
          if (!pair) throw new Error('Wallet asset could not be mapped to a Swap quote.')
          const request = buildPublicPrivateSendPreviewRequest({
            network,
            walletId,
            accountId,
            endpointKey,
            portfolioWalletId: portfolio.scope.keyDomainId,
            portfolioAccountId: portfolio.scope.accountId,
            assetId: asset.asset.id,
            assetReference: asset.asset.reference,
            assetDecimals: asset.metadata.decimals,
            chainId: chain.chain.id,
            sender,
            recipient,
            amount,
            amountRaw,
            slippage,
            quoteMode,
            swapType,
            feeSelectionKey,
            sourceToken: pair.sourceToken,
            destinationToken: pair.destinationToken
          })
          if (!request || request.key !== privatePreviewKey) {
            throw new Error('Confidential route unavailable')
          }
          const quote = await rheaSwapClient.quote(request.request, 'public-private-send')
          if (cancelled || currentPrivatePreviewKey.current !== privatePreviewKey) {
            void rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
            return
          }
          if (
            !isRheaSwapQuoteFresh(quote) ||
            quote.recipient.toLowerCase() !== recipient.toLowerCase() ||
            (swapType === 'EXACT_OUTPUT' && !quote.amountIn)
          ) {
            void rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
            throw new Error('Quote expired. Try again.')
          }
          heldQuoteHandle = quote.quoteHandle
          const debitRaw = quotedDebitRaw(swapType, request.amountRaw, quote.amountIn)
          setPrivatePreview({
            key: request.key,
            sourceAmountRaw: debitRaw,
            quote,
            routeCost: getPublicPrivateSendRouteCost({
              amountInRaw: debitRaw,
              estimatedOutRaw: quote.estimatedOut,
              decimals: asset.metadata.decimals
            }),
            estimatedReceive: formatBaseUnitDecimalAmount(
              quote.estimatedOut,
              asset.metadata.decimals
            ),
            sourceToken: pair.sourceToken,
            destinationToken: pair.destinationToken,
            swapType: swapType ?? 'EXACT_INPUT',
            requestedAmount: request.amountRaw
          })
          setPrivatePreviewLoading(false)
          expiryTimer = window.setTimeout(
            () => {
              if (cancelled || currentPrivatePreviewKey.current !== privatePreviewKey) return
              setPrivatePreview(null)
              setPrivatePreviewError('Quote expired. Try again.')
              if (heldQuoteHandle) void rheaSwapClient.discard(heldQuoteHandle).catch(() => {})
              heldQuoteHandle = null
            },
            Math.max(0, getRheaSwapQuoteDeadline(quote) - Date.now())
          )
        } catch (cause) {
          if (cancelled || currentPrivatePreviewKey.current !== privatePreviewKey) return
          setPrivatePreview(null)
          setPrivatePreviewLoading(false)
          setPrivatePreviewError(getRheaSwapErrorMessage(cause))
        }
      })()
    }, 800)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (expiryTimer !== undefined) window.clearTimeout(expiryTimer)
      if (heldQuoteHandle) void rheaSwapClient.discard(heldQuoteHandle).catch(() => {})
    }
  }, [privatePreviewKey, privatePreviewRetry])
  const rejectPrepared = async (value: EvmTransferReview) => {
    if (pendingReview.current?.graph.root.id === value.graph.root.id) pendingReview.current = null
    await evmWalletClient.rejectTransfer(value.graph.root.id).catch(() => {})
  }

  const handleSelectRecipient = async () => {
    await openModal<string | undefined>({
      title: t('send.selectRecipient'),
      showCloseButton: true,
      closeLabel: t('common.close'),
      scroll: 'body',
      fixedHeight: true,
      body: resolve => (
        <RecipientSelector
          chainId={chain.chain.id}
          sendingAddress={sourceAddress}
          disablePrivateExecutionAddresses={sourceMode === 'main'}
          recipientExecutionMode={sourceMode}
          onSelect={(address, name) => {
            clearMaximum()
            if (maxSelected) setAmount('')
            setRecipient(address)
            setSelectedRecipient(name ? { address, name } : null)
            resolve(address)
          }}
        />
      )
    })
  }

  const handleMaximum = () => {
    if (!validRecipient || route === 'pending' || !sourceAddress) return
    setError(null)
    selectSharedMaximum()
  }

  const estimateSelectedFee = useCallback(
    async (selection: EvmFeeSelection) => {
      if (route !== 'onchain' || !amountRaw || !validAmount || !validRecipient) {
        throw new Error('Incomplete EVM transfer')
      }
      const estimate = await evmWalletClient.estimateTransferFee(
        { assetId: asset.asset.id, recipient, amountRaw },
        {
          feeSelection: selection,
          executionMode: sourceMode,
          ...(gasStationSupported ? { stationPaysGas: true } : {})
        }
      )
      return { amountRaw: estimate.maximumFeeWei, details: estimate }
    },
    [
      amountRaw,
      asset.asset.id,
      gasStationSupported,
      recipient,
      sourceMode,
      route,
      validAmount,
      validRecipient
    ]
  )
  const loadTierPreviews = useCallback(async () => {
    if (route !== 'onchain' || sendPrivately) return {}
    if (reviewedFeeDetails) {
      return getEvmFeeTierPreviews(
        reviewedFeeDetails,
        { decimals: nativeDecimals, symbol: nativeSymbol },
        feeSelection.kind === 'tier' ? feeSelection.tier : undefined
      )
    }
    const estimate = await estimateSelectedFee(
      feeSelection.kind === 'tier' ? { kind: 'tier', tier: DEFAULT_NETWORK_FEE_TIER } : feeSelection
    )
    return getEvmFeeTierPreviews(
      estimate.details,
      { decimals: nativeDecimals, symbol: nativeSymbol },
      feeSelection.kind === 'tier' ? feeSelection.tier : undefined
    )
  }, [
    estimateSelectedFee,
    feeSelection,
    nativeDecimals,
    nativeSymbol,
    reviewedFeeDetails,
    route,
    sendPrivately
  ])
  const reviewedSummary = review?.value.review.summary
  const reviewedFeeEstimate =
    reviewedSummary?.schema === 'evm.transaction.v1'
      ? {
          chainId: reviewedSummary.chainId,
          maxFeePerGasWei: reviewedSummary.fields.maxFeePerGasWei,
          maxPriorityFeePerGasWei: reviewedSummary.fields.maxPriorityFeePerGasWei
        }
      : reviewedFeeDetails
        ? {
            chainId: reviewedFeeDetails.chainId,
            maxFeePerGasWei: reviewedFeeDetails.maxFeePerGasWei,
            maxPriorityFeePerGasWei: reviewedFeeDetails.maxPriorityFeePerGasWei
          }
        : null
  const confirmationTime = useEvmConfirmationEstimate({
    enabled:
      active &&
      route === 'onchain' &&
      !updatingFee &&
      ((review !== null && review.intentKey === intentKey) ||
        (gas.review !== null && gas.review.intentKey === intentKey)),
    fallbackEnabled: active && (route === 'onchain' || sendPrivately),
    chainId: chain.chain.id,
    requestKey: `${accountContextKey}:${intentKey}:${JSON.stringify(feeSelection)}:${review?.value.graph.root.id ?? gas.review?.intentKey ?? 'review'}`,
    feeEstimate: reviewedFeeEstimate
  })
  const maximumError =
    route === 'confidential' && maximum.error ? getRheaSwapErrorMessage(maximum.error) : null

  const openStationSendReview = async (
    selection: EvmFeeSelection,
    cachedFee?: Readonly<{ amountRaw: string; details: EvmFeeEstimate | null }>
  ) => {
    if (!sourceAddress || !amountRaw) return false
    const freshFee = cachedFee ?? (await estimateSelectedFee(selection))
    if (currentIntent.current !== intentKey) return false
    if (freshFee.details) setReviewedFeeDetails(freshFee.details)
    const opened = gas.openReview({
      intentKey,
      sourceAddress,
      nativeBalance: nativeAvailableRaw,
      nativePrincipal: asset.asset.kind === 'native' ? amountRaw : '0',
      maximumNetworkFee: freshFee.amountRaw,
      l1FeeWei: freshFee.details?.l1FeeWei,
      scope: JSON.stringify([networkMode, walletId, accountId, chain.chain.id, sourceAddress]),
      chainId: chain.chain.id,
      feeKey: `${intentKey}:${JSON.stringify(selection)}`
    })
    if (!opened.ok) {
      setError(opened.error)
      return false
    }
    return true
  }

  const handleContinue = async () => {
    if (
      !active ||
      route === 'pending' ||
      !sourceAddress ||
      !amountRaw ||
      !validAmount ||
      !validRecipient ||
      coverDebitExceedsBalance ||
      maximumPending ||
      preparing ||
      approving
    )
      return
    const stationPayment =
      gas.payer === 'station' &&
      route === 'onchain' &&
      sourceMode === 'main' &&
      !sendPrivately &&
      gasStationSupported
    if (stationPayment) {
      setPreparing(true)
      setError(null)
      const attempt = reviewAttempt.current.begin()
      try {
        if (!reviewAttempt.current.isCurrent(attempt) || currentIntent.current !== intentKey) return
        await openStationSendReview(feeSelection)
      } catch (cause) {
        if (reviewAttempt.current.isCurrent(attempt) && currentIntent.current === intentKey)
          setError(getEvmSendPrepareError(cause, nativeCurrencySymbol))
      } finally {
        if (reviewAttempt.current.isCurrent(attempt)) setPreparing(false)
      }
      return
    }
    if (tokenFeeBalanceError && !gasStationSupported) {
      setError(tokenFeeBalanceError)
      return
    }
    if (route === 'confidential') {
      if (sendPrivately) {
        if (
          !privatePreview ||
          privatePreview.key !== privatePreviewKey ||
          !isRheaSwapQuoteFresh(privatePreview.quote)
        ) {
          setPrivatePreviewError('Quote unavailable. Try again.')
          return
        }
        if (!walletId || !accountId) return
        navigate(
          carryQuotePreview(
            buildPublicPrivateSendPath({
              assetId: asset.asset.id,
              recipient,
              amount,
              maximum: maxSelected,
              swapType: feeCoverageSwapType(feeCoverage),
              walletId,
              accountId,
              network: networkMode
            }),
            {
              ...rheaQuoteTerms(privatePreview.quote),
              sourceAmount: privatePreview.sourceAmountRaw
            }
          ),
          {
            replace: true,
            state: {
              gasPayer: gas.payer,
              feeSelection
            }
          }
        )
        return
      }
      navigate(
        buildPrivateEvmTransferPath({
          assetId: asset.asset.id,
          recipient,
          amount,
          maximum: maxSelected
        })
      )
      return
    }
    setPreparing(true)
    setError(null)
    const attempt = reviewAttempt.current.begin()
    try {
      const value = await evmWalletClient.prepareTransfer(
        {
          assetId: asset.asset.id,
          recipient,
          amountRaw
        },
        { feeSelection, executionMode: sourceMode }
      )
      if (!reviewAttempt.current.isCurrent(attempt) || currentIntent.current !== intentKey) {
        await rejectPrepared(value)
        return
      }
      const summary = value.review.summary
      if (
        summary.schema !== 'evm.transaction.v1' ||
        summary.fields.from.toLowerCase() !== sourceAddress.toLowerCase()
      ) {
        await rejectPrepared(value)
        setError('Check the sending account and review the transfer again.')
        return
      }
      pendingReview.current = value
      if (isNative && maxSelected) setAmount(amount)
      setReview({
        intentKey,
        sourceMode,
        sourceAddress,
        privacyWarning: getEvmSendPrivacyWarning(sourceMode, recipientRole),
        amount,
        amountRaw,
        recipient,
        feeSelection,
        value
      })
      try {
        const freshFee = await estimateSelectedFee(feeSelection)
        if (reviewAttempt.current.isCurrent(attempt) && currentIntent.current === intentKey)
          setReviewedFeeDetails(freshFee.details)
      } catch {
        if (reviewAttempt.current.isCurrent(attempt) && currentIntent.current === intentKey)
          setReviewedFeeDetails(null)
      }
    } catch (prepareError) {
      if (reviewAttempt.current.isCurrent(attempt) && currentIntent.current === intentKey)
        setError(getEvmSendPrepareError(prepareError, nativeCurrencySymbol))
    } finally {
      if (reviewAttempt.current.isCurrent(attempt)) setPreparing(false)
    }
  }

  const handleCloseReview = async () => {
    if (approving && !gas.frozen) return
    reviewAttempt.current.invalidate()
    gas.dismiss()
    setUpdatingFee(false)
    const current = review
    setReview(null)
    setReviewedFeeDetails(null)
    if (current) await rejectPrepared(current.value)
  }

  const handleReviewFeeSelectionChange = async (nextFeeSelection: EvmFeeSelection) => {
    if (areEvmFeeSelectionsEqual(nextFeeSelection, feeSelection) || approving || updatingFee) return
    if (gas.review && !review) {
      setUpdatingFee(true)
      setError(null)
      const attempt = reviewAttempt.current.begin()
      try {
        setFeeSelection(nextFeeSelection)
        await openStationSendReview(nextFeeSelection)
      } catch (cause) {
        if (reviewAttempt.current.isCurrent(attempt) && currentIntent.current === intentKey)
          setError(getEvmSendPrepareError(cause, nativeCurrencySymbol))
      } finally {
        if (reviewAttempt.current.isCurrent(attempt)) setUpdatingFee(false)
      }
      return
    }
    if (nextFeeSelection.kind === 'tier' && !review) {
      setFeeSelection(nextFeeSelection)
      return
    }
    const current = review
    if (
      !current ||
      current.intentKey !== currentIntent.current ||
      areEvmFeeSelectionsEqual(nextFeeSelection, current.feeSelection)
    )
      return

    setUpdatingFee(true)
    setError(null)
    const attempt = reviewAttempt.current.begin()
    let probe: EvmTransferReview | null = null
    let replacement: EvmTransferReview | null = null
    try {
      let nextAmountRaw = current.amountRaw
      if (asset.asset.kind === 'native' && maxSelected) {
        const availableAmountRaw = BigInt(availableRaw)
        const probeAmountRaw =
          availableAmountRaw / 2n > 0n ? availableAmountRaw / 2n : availableAmountRaw
        probe = await evmWalletClient.prepareTransfer(
          {
            assetId: asset.asset.id,
            recipient: current.recipient,
            amountRaw: probeAmountRaw.toString()
          },
          { feeSelection: nextFeeSelection, executionMode: current.sourceMode }
        )
        if (probe.review.summary.schema !== 'evm.transaction.v1') {
          throw new Error('The wallet returned an invalid EVM review.')
        }
        nextAmountRaw = resolveEvmNativeMaximumAmount(
          availableRaw,
          probe.review.summary.fields.maximumFeeWei,
          nativeCurrencySymbol
        )
      }

      replacement = await evmWalletClient.prepareTransfer(
        { assetId: asset.asset.id, recipient: current.recipient, amountRaw: nextAmountRaw },
        { feeSelection: nextFeeSelection, executionMode: current.sourceMode }
      )
      const nextSummary = replacement.review.summary
      if (
        nextSummary.schema !== 'evm.transaction.v1' ||
        nextSummary.fields.from.toLowerCase() !== current.sourceAddress.toLowerCase()
      ) {
        throw new Error('The wallet returned an invalid EVM review.')
      }
      const balanceError = getEvmTransferBalanceError({
        assetKind: asset.asset.kind,
        transferAmountRaw: nextAmountRaw,
        maximumFeeRaw: nextSummary.fields.maximumFeeWei,
        assetAvailableRaw: availableRaw,
        nativeAvailableRaw,
        nativeSymbol: nativeCurrencySymbol
      })
      if (balanceError) throw new InsufficientBalanceError(nativeCurrencySymbol)

      if (probe) {
        await evmWalletClient.rejectTransfer(probe.graph.root.id).catch(() => {})
        probe = null
      }
      await rejectPrepared(current.value)
      if (
        !reviewAttempt.current.isCurrent(attempt) ||
        currentIntent.current !== current.intentKey
      ) {
        await rejectPrepared(replacement)
        replacement = null
        return
      }
      pendingReview.current = replacement
      const nextAmount = formatBaseUnitDecimalAmount(nextAmountRaw, asset.metadata.decimals)
      setAmount(nextAmount)
      setFeeSelection(nextFeeSelection)
      try {
        const freshFee = await estimateSelectedFee(nextFeeSelection)
        if (reviewAttempt.current.isCurrent(attempt) && currentIntent.current === current.intentKey)
          setReviewedFeeDetails(freshFee.details)
      } catch {
        if (reviewAttempt.current.isCurrent(attempt)) setReviewedFeeDetails(null)
      }
      setReview({
        ...current,
        intentKey: createEvmSendIntentKey({
          ...reviewContext,
          recipient: current.recipient,
          amountRaw: nextAmountRaw
        }),
        amount: nextAmount,
        amountRaw: nextAmountRaw,
        recipient: current.recipient,
        feeSelection: nextFeeSelection,
        value: replacement
      })
      replacement = null
      gas.dismiss()
    } catch (cause) {
      if (probe) await evmWalletClient.rejectTransfer(probe.graph.root.id).catch(() => {})
      if (replacement) {
        await evmWalletClient.rejectTransfer(replacement.graph.root.id).catch(() => {})
      }
      if (reviewAttempt.current.isCurrent(attempt) && currentIntent.current === current.intentKey) {
        if (cause instanceof EvmWalletClientError && cause.code === 'insufficient-funds') {
          throw new InsufficientBalanceError(nativeCurrencySymbol)
        }
        throw cause
      }
    } finally {
      if (reviewAttempt.current.isCurrent(attempt)) setUpdatingFee(false)
    }
  }

  const openWalletSendReview = async () => {
    if (!sourceAddress || !amountRaw) return
    const attempt = reviewAttempt.current.begin()
    const current = review
    if (current) await rejectPrepared(current.value)
    const value = await evmWalletClient.prepareTransfer(
      {
        assetId: asset.asset.id,
        recipient,
        amountRaw
      },
      { feeSelection, executionMode: sourceMode }
    )
    if (!reviewAttempt.current.isCurrent(attempt) || currentIntent.current !== intentKey) {
      await rejectPrepared(value)
      return
    }
    const summary = value.review.summary
    if (
      summary.schema !== 'evm.transaction.v1' ||
      summary.fields.from.toLowerCase() !== sourceAddress.toLowerCase()
    ) {
      await rejectPrepared(value)
      setError('Check the sending account and review the transfer again.')
      return
    }
    pendingReview.current = value
    setReview({
      intentKey,
      sourceMode,
      sourceAddress,
      privacyWarning: getEvmSendPrivacyWarning(sourceMode, recipientRole),
      amount,
      amountRaw,
      recipient,
      feeSelection,
      value
    })
    gas.dismiss()
    try {
      const freshFee = await estimateSelectedFee(feeSelection)
      if (reviewAttempt.current.isCurrent(attempt) && currentIntent.current === intentKey)
        setReviewedFeeDetails(freshFee.details)
    } catch {
      if (reviewAttempt.current.isCurrent(attempt) && currentIntent.current === intentKey)
        setReviewedFeeDetails(null)
    }
  }
  const handleReviewGasPayerChange = async (next: 'token' | 'station') => {
    if (next === gas.payer || approving || preparing || updatingFee) return
    gas.setPayer(next)
    setUpdatingFee(true)
    setError(null)
    try {
      if (next === 'station') {
        const current = review
        // Keep the wallet review mounted until the station review is ready so Confirm Send stays open.
        const opened = await openStationSendReview(feeSelection)
        if (opened && current) {
          await rejectPrepared(current.value)
          setReview(null)
        } else if (!opened) {
          gas.setPayer('token')
        }
        return
      }
      await openWalletSendReview()
    } catch (cause) {
      setError(getEvmSendPrepareError(cause, nativeCurrencySymbol))
      if (next === 'station' && review) gas.setPayer('token')
    } finally {
      setUpdatingFee(false)
    }
  }

  const approvePrepared = async (current: PreparedReview, manageApproving: boolean) => {
    if (current.intentKey !== currentIntent.current || updatingFee) {
      if (!manageApproving)
        throw new Error('Check the sending account and review the transfer again.')
      return
    }
    if (manageApproving && approving) return
    if (Date.now() >= current.value.review.expiresAt) {
      pendingReview.current = null
      setReview(null)
      setError('The review expired. Prepare the transfer again.')
      return
    }
    if (manageApproving) {
      setApproving(true)
      setError(null)
    }
    try {
      const hostedSigning = usesWalletSigning(catalogAccount.walletSource)
      if (await handoffWalletConfirm(hostedSigning)) {
        pendingReview.current = null
        setReview(null)
        await evmWalletClient.rejectTransfer(current.value.graph.root.id).catch(() => {})
        return
      }
      const submission = await evmWalletClient.approveTransfer(
        current.value.graph.root.id,
        current.value.review.payloadFingerprint.digestHex
      )
      pendingReview.current = null
      setReview(null)
      if (submission.status === 'external-signature-required') {
        try {
          const outcome = await completeHardwareExternalSignature({
            family: 'evm',
            transactionId: submission.transactionId,
            title: 'Send',
            network: selection.chain.chain.displayName
          })
          if (outcome === 'signed') {
            onSubmitted(await resumeHardwareExternalSignature('evm', submission.transactionId))
            return
          }
        } catch (handoffError) {
          await evmWalletClient.rejectTransfer(submission.transactionId).catch(() => {})
          throw handoffError
        }
        window.close()
        return
      }
      onSubmitted(submission)
    } catch (approveError) {
      if (
        approveError instanceof EvmWalletClientError &&
        (approveError.code === 'expired' || approveError.code === 'review-unavailable')
      ) {
        pendingReview.current = null
        setReview(null)
      }
      if (manageApproving) {
        setError(getEvmSendPrepareError(approveError, nativeCurrencySymbol))
        return
      }
      pendingReview.current = null
      await evmWalletClient.rejectTransfer(current.value.graph.root.id).catch(() => {})
      throw approveError
    } finally {
      if (manageApproving) setApproving(false)
    }
  }
  const handleApprove = async () => {
    if (approving || updatingFee) return
    const stationPayment =
      gas.payer === 'station' &&
      route === 'onchain' &&
      sourceMode === 'main' &&
      !sendPrivately &&
      gasStationSupported
    if (stationPayment) {
      if (!amountRaw || !sourceAddress) return
      setApproving(true)
      setError(null)
      try {
        const current = review
        const summary = current?.value.review.summary
        const fallbackFee =
          summary?.schema === 'evm.transaction.v1'
            ? summary.fields.maximumFeeWei
            : (gas.review?.feeRaw ?? null)
        const feeLimitRaw =
          displayedEvmMaximumFeeWei(feeSelection, reviewedFeeDetails, fallbackFee) ?? fallbackFee
        if (!feeLimitRaw) return
        if (current) {
          await rejectPrepared(current.value)
          setReview(null)
        }
        const feeKey = `${intentKey}:${JSON.stringify(feeSelection)}`
        if (!gas.review || gas.review.feeKey !== feeKey || gas.review.feeRaw !== feeLimitRaw) {
          await openStationSendReview(feeSelection, {
            amountRaw: feeLimitRaw,
            details: reviewedFeeDetails
          })
          return
        }
        const feeAssetId =
          evmNative?.asset.id ??
          `${chain.chain.id}/slip44:${
            findBuiltinEvmNetworkConfig(networkMode, chain.chain.id)?.nativeCurrency
              .slip44Reference ?? '60'
          }`
        const result = await gas.confirm({
          feeKey,
          describeError: cause => getEvmSendPrepareError(cause, nativeCurrencySymbol),
          expiresAt: Date.now() + 10 * 60_000,
          continuation: {
            kind: 'public-send',
            assetId: asset.asset.id,
            recipient,
            amountRaw,
            feeSelection,
            sourceAddress
          },
          activity: {
            kind: 'transfer',
            senderAddress: sourceAddress,
            recipientAddress: recipient,
            recipientChainId: chain.chain.id,
            assetId: asset.asset.id,
            amountRaw,
            feeAssetId,
            feeLimitRaw
          },
          continue: async task => {
            if (task?.result?.kind === 'awaiting-signature') {
              window.close()
              return
            }
            if (task?.result?.kind === 'public-send' && task.result.graph) {
              onSubmitted({
                status:
                  task.result.status === 'signed-pending-broadcast'
                    ? 'signed-pending-broadcast'
                    : 'broadcast',
                graph: task.result.graph as EvmTransferSubmission['graph']
              })
            }
          }
        })
        if (result.error) setError(result.error)
      } finally {
        setApproving(false)
      }
      return
    }
    const current = review
    if (
      !current ||
      current.intentKey !== currentIntent.current ||
      !areEvmFeeSelectionsEqual(current.feeSelection, feeSelection)
    ) {
      if (!sourceAddress || !amountRaw) return
      setApproving(true)
      setError(null)
      try {
        await openWalletSendReview()
      } catch (cause) {
        setError(getEvmSendPrepareError(cause, nativeCurrencySymbol))
      } finally {
        setApproving(false)
      }
      return
    }
    await approvePrepared(current, true)
  }

  const summary = review?.value.review.summary
  const feeRaw = summary?.schema === 'evm.transaction.v1' ? summary.fields.maximumFeeWei : '0'
  const fee = formatBaseUnitAmount(feeRaw, nativeDecimals)
  const maximumTotal =
    review && asset.asset.kind === 'native'
      ? formatBaseUnitAmount((BigInt(review.amountRaw) + BigInt(feeRaw)).toString(), nativeDecimals)
      : null
  const reviewFiat = review ? formatSendFiatValue(review.amount, priceUsd) : null
  const privateRouteCostFiat =
    privatePreviewReady && privatePreview && privatePreview.routeCost !== null
      ? formatSendFiatValue(privatePreview.routeCost, priceUsd)
      : null

  const changePrivacyRoute = (scope: string | null) => {
    if (maxSelected && isNative) setAmount('')
    setPrivateSendScope(scope)
    setFeeCoverage('deduct')
    setError(null)
  }
  const changeFeeCoverage = (mode: 'cover' | 'deduct') => {
    setFeeCoverage(mode)
    clearMaximum()
    if (maxSelected) setAmount('')
  }

  const setInputAmount = (value: string) => {
    clearMaximum()
    setAmount(value)
  }
  const setInputRecipient = (value: string) => {
    clearMaximum()
    if (maxSelected) setAmount('')
    setRecipient(value.trim())
    setSelectedRecipient(null)
  }
  const selectMaximum = () => {
    if (sendPrivately && feeCoverage === 'cover') setFeeCoverage('deduct')
    if (isNative) {
      handleMaximum()
      return
    }
    setError(null)
    selectSharedMaximum()
  }
  const selectShield = (domain: string) => {
    if (domain === 'shield') onSelectShield(validRecipient ? recipient : '', amount)
  }
  const selectAsset = () => onSelectAsset({ recipient, amount: maxSelected ? '' : amount })
  const openDestinationNetworks = () => {
    setNetworkPickerOpen(true)
    onOpenDestinationNetworks()
  }
  const selectDestinationNetwork = (destinationChainId: string) =>
    onSelectDestinationNetwork(destinationChainId, {
      recipient,
      amount: maxSelected ? '' : amount
    })
  const togglePrivacyRoute = () => changePrivacyRoute(sendPrivately ? null : privacyScope)
  const retryPrivatePreview = () => setPrivatePreviewRetry(current => current + 1)

  return {
    active,
    destinationNetworks,
    priceUsd,
    sourceMode,
    feeSelection,
    amount,
    amountDraft: maxSelected ? amount : amountDraft,
    recipient,
    error,
    preparing,
    approving,
    updatingFee,
    review,
    gasPayer: gas.payer,
    setGasPayer: gas.setPayer,
    stationReview: gas.review,
    reviewedFeeDetails,
    fundingPhase: gas.fundingPhase,
    fundingStatus: gas.fundingStatus,
    networkPickerOpen,
    setNetworkPickerOpen,
    asset,
    chain,
    networkMode,
    walletId,
    accountId,
    nativeAvailableRaw,
    shieldSourceAvailable,
    accountDisplayName,
    bundledAsset,
    nativeSymbol,
    nativeDecimals,
    domainAvailableRaw,
    availableRaw,
    tokenFeeBalanceError,
    sourceAddress,
    destinationNetworkOptions,
    privacyScope,
    sendPrivately,
    feeCoverage,
    changeFeeCoverage,
    coverDebitExceedsBalance,
    route,
    support,
    reviewRecipientRole,
    canMoveRecipient,
    recipientContactName,
    validRecipient,
    recipientPolicyError,
    intentKey,
    amountRaw,
    maximum,
    maxSelected,
    maxHighlighted,
    transferAvailability,
    maximumPending,
    privatePreview,
    privatePreviewReady,
    privatePreviewLoading,
    privatePreviewError,
    privatePreviewKey,
    loadTierPreviews,
    confirmationTime,
    maximumError,
    validAmount,
    handleSelectRecipient,
    handleMoveRecipient,
    handleMaximum,
    handleContinue,
    handleCloseReview,
    handleReviewFeeSelectionChange,
    handleReviewGasPayerChange,
    handleApprove,
    summary,
    fee,
    maximumTotal,
    reviewFiat,
    privateRouteCostFiat,
    setInputAmount,
    setInputRecipient,
    selectMaximum,
    selectShield,
    selectAsset,
    openDestinationNetworks,
    selectDestinationNetwork,
    togglePrivacyRoute,
    retryPrivatePreview
  }
}
export type EvmSendTransferState = ReturnType<typeof useEvmSendTransfer>
