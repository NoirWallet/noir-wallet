import type { NetworkFeeConfirmInput } from '@/popup/pages/gas-station/gas-panel'
import type { EvmFeeEstimate } from '@/infrastructure/chains/evm'
import { getChainAdapter, requireAccountTransfer } from '@/services/chains'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { PortfolioAssetView, PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import { getAccountDisplayName } from '@/lib/format'
import { InsufficientBalanceError } from '@/lib/errors'
import { EvmWalletClientError } from '@/core/chains/evm/runtime-response'
import type {
  EvmTransferReview,
  EvmTransferSubmission
} from '@/services/chains/evm/evm-wallet-client'
import {
  formatBaseUnitDecimalAmount,
  formatSendFiatValue,
  isAmountDraft,
  parseDisplayUnitAmount
} from '@/lib/number-format'
import { usesWalletSigning } from '@/services/hardware/wallet-signing'
import { useSendReview } from './useSendReview'
import { openModal } from '@/popup/provider/ModalManager'
import { useNavigate } from '@/popup/provider/Router'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import { useTranslation } from '@/i18n'
import { DEFAULT_NETWORK_FEE_TIER } from '@/core/transactions/domain'
import { getEvmFeeTierPreviews } from '@/services/send/network-fee-presentation'
import { type EvmFeeSelection, areEvmFeeSelectionsEqual } from '@/core/chains/evm/fee-selection'
import { useEvmConfirmationEstimate } from '@/popup/hooks/useEvmConfirmationEstimate'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { createNativeTransferSource } from '@/services/send/transfer-maximum'
import type { EvmTransferMaximum } from '@/services/chains/evm/evm-transfer-capability'
import { fallbackTransferMaximum } from '@/core/transactions/transfer-maximum'
import { formatSendReviewAmounts } from '@/services/send/send-transfer-model'
import {
  getEvmSendReviewError,
  getEvmSendAmountState,
  estimateRepricedEvmMaximum,
  getEvmSendPrepareError
} from '@/services/send/evm-send-validation'
import { resolvePortfolioTransferAvailability } from '@/services/send/transfer-availability'
import { useEvmSendSupport } from '@/popup/hooks/useEvmSendSupport'

import { getShieldTransferChainIds } from '@/services/shield/transfer'
import {
  isCurrentAccountPrivateEvmAddress,
  resolveEvmAddressRole
} from '@/core/accounts/evm-address-role'
import {
  createEvmSendIntentKey,
  getEvmSendRecipientError,
  getEvmSendPrivacyWarning,
  readEvmPublicSendBalance,
  resolveEvmSendRoute
} from '@/services/send/evm-send-routing'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import { getRheaSwapIssue } from '@/services/swap/rhea/rhea-swap-client'
import { resolveEffectiveActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import {
  accountNetworksClient,
  type AccountNetworksCatalogView,
  type AccountNetworksView
} from '@/services/account/account-networks-client'
import { usePublicPrivateSendPreview } from './usePublicPrivateSendPreview'
import { feeCoverageSwapType, swapTypeFeeCoverage } from '@/services/send/fee-coverage'
import { buildPublicPrivateSendPath } from '@/services/workflows/send-privately'
import { readEvmSendDestinationSupport } from '@/services/send/evm-send-catalog'
import { createCrossChainSendCapabilities } from '@/services/send/cross-chain-send-assets'
import { getFundedTransfer } from '@/services/gas-station/funding-client'
import { findBuiltinEvmNetworkConfig } from '@/config/networks'

const evmAdapter = getChainAdapter('evm')

interface EvmSendAsset {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
}

interface PreparedReview {
  readonly intentKey: string
  readonly sourceAddress: string
  readonly privacyWarning: string | null
  readonly amount: string
  readonly amountRaw: string
  readonly recipient: string
  readonly feeSelection: EvmFeeSelection
  readonly value: EvmTransferReview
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
  onFundPrivate,
  initialRecipient,
  initialAmount,
  initialDraft,
  onSubmitted
}: {
  active: boolean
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
  const { navigate } = useNavigate()
  const asset = selection.asset
  const inputAmount = isAmountDraft(amountDraft, asset.metadata.decimals) ? amountDraft : ''
  const chain = selection.chain
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const networkMode = useWalletStore(state => state.currentNetwork)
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
  const sourceAddress = accountNetwork?.addresses.find(
    address => address.preferredForReceive
  )?.value
  const bundledAsset = asset.source !== 'user-added'
  const domainAvailableRaw = readEvmPublicSendBalance(asset.balance)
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
  const domainNativeAvailableRaw = readEvmPublicSendBalance(evmNative?.balance)
  const nativeAvailableRaw = domainNativeAvailableRaw ?? '0'
  const transaction = useCallback(
    () => requireAccountTransfer('evm', chain.chain.id, activeAccount),
    [chain.chain.id, activeAccount]
  )
  const accountContextKey = JSON.stringify([
    walletId,
    accountId,
    networkMode,
    endpoints,
    chain.chain.id,
    'main',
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
  const sendPrivately = privateSendScope === privacyScope
  const { t } = useTranslation()
  const route = resolveEvmSendRoute(support.support, sendPrivately)
  const {
    review,
    preparing,
    approving,

    updatingFee,
    beginPreparation,
    closeReview,
    approve,
    forget,
    discard
  } = useSendReview<PreparedReview>(
    evmAdapter.transaction.reject,
    active ? `${privacyScope}:${route}` : ''
  )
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
    recipientRole,
    sendPrivately,
    canMoveRecipient
  )
  const validRecipient =
    /^0x[0-9a-fA-F]{40}$/.test(recipient) && !/^0x0{40}$/i.test(recipient) && !recipientPolicyError
  const isNative = asset.asset.kind === 'native'
  const usesBufferedMaximum = route === 'confidential' && isNative
  const formFeeKey = feeSelection.kind === 'tier' ? 'tier' : JSON.stringify(feeSelection)
  const maximumRequestKey = `${accountContextKey}:${asset.asset.id}:${recipient}:${availableRaw}:${JSON.stringify(feeSelection)}:${route}`
  const {
    maxSelected,
    selectedAmount,
    maximumPending,
    estimation: maximum,
    selectMaximum: selectSharedMaximum,
    clearMaximum,
    restoreMaximum
  } = useMaximumSelection<EvmTransferMaximum>({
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
          createNativeTransferSource({ asset, chain, availableRaw }),
          priceUsd
        ),
      estimate: () =>
        transaction().estimateMax({
          source: createNativeTransferSource({
            asset,
            chain,
            availableRaw
          }),
          recipient,
          feeSelection,
          stationPaysGas: true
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
    if (!initialDraft) return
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
  }, [initialDraft, privacyScope, clearMaximum])

  useEffect(() => {
    if (initialRecipient && /^0x[0-9a-fA-F]{40}$/.test(initialRecipient)) {
      setRecipient(initialRecipient)
      setSelectedRecipient(null)
    }
  }, [asset.asset.id, initialRecipient])

  useEffect(
    () => () => {
      currentIntent.current = null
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
  const amount = followedAmount
  const amountRaw = useMemo(() => {
    try {
      return parseDisplayUnitAmount(amount, asset.metadata.decimals)
    } catch {
      return null
    }
  }, [amount, asset.metadata.decimals])
  const currentIntent = useRef<string | null>(intentKey)
  currentIntent.current = active ? intentKey : null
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
      if (currentIntent.current === intentKey) setError(t('send.verifyAccount'))
    }
  }
  useEffect(() => {
    setError(null)
  }, [accountContextKey, asset.asset.id, route])
  useEffect(() => {
    if (review && review.intentKey !== intentKey) void closeReview()
  }, [intentKey, review, closeReview])
  const transferAvailability = resolvePortfolioTransferAvailability({
    balanceRaw: availableRaw,
    decimals: asset.metadata.decimals,
    isNative: asset.asset.kind === 'native',
    maximumRaw: maximum.value?.amountRaw ?? null
  })
  const spendableRaw = transferAvailability.amountRaw
  const { maxHighlighted, validAmount } = getEvmSendAmountState({
    amountRaw,
    spendableRaw,
    balanceKnown: domainAvailableRaw !== null && domainNativeAvailableRaw !== null,
    coversFee: sendPrivately && feeCoverage === 'cover',
    maxSelected,
    maximumKnown: asset.asset.kind === 'token' || maximum.value !== null
  })
  const {
    key: privatePreviewKey,
    preview: privatePreview,
    ready: privatePreviewReady,
    loading: privatePreviewLoading,
    error: privatePreviewError,
    reason: privatePreviewReason,
    retry: retryPrivatePreview,
    confirmPreview
  } = usePublicPrivateSendPreview({
    enabled: active && route === 'confidential' && validAmount && validRecipient,
    network: networkMode,
    walletId: walletId ?? '',
    accountId: accountId ?? '',
    endpointKey: endpoints,
    sender: sourceAddress ?? '',
    recipient,
    amountRaw: amountRaw ?? '',
    amount,
    swapType: feeCoverageSwapType(feeCoverage),
    feeSelectionKey: formFeeKey,
    portfolio,
    chain,
    asset
  })
  const coverDebitExceedsBalance = Boolean(
    sendPrivately &&
    feeCoverage === 'cover' &&
    privatePreviewReady &&
    privatePreview?.quote.amountIn &&
    spendableRaw !== null &&
    BigInt(privatePreview.quote.amountIn) > BigInt(spendableRaw)
  )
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
          disablePrivateExecutionAddresses
          recipientExecutionMode="main"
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
      const estimate = await transaction().estimateFee(
        { assetId: asset.asset.id, recipient, amountRaw },
        {
          feeSelection: selection,
          stationPaysGas: true
        }
      )
      return { amountRaw: estimate.maximumFeeWei, details: estimate }
    },
    [amountRaw, asset.asset.id, transaction, recipient, route, validAmount, validRecipient]
  )
  const [reviewFee, setReviewFee] = useState<{ id: string; details: EvmFeeEstimate } | null>(null)
  const reviewedFeeDetails =
    reviewFee && reviewFee.id === review?.value.graph.root.id ? reviewFee.details : null
  useEffect(() => {
    if (!review) return
    let current = true
    void estimateSelectedFee(review.feeSelection)
      .then(({ details }) => {
        if (current) setReviewFee({ id: review.value.graph.root.id, details })
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [review, estimateSelectedFee])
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
      review !== null &&
      review.intentKey === intentKey &&
      !updatingFee,
    fallbackEnabled: active,
    chainId: chain.chain.id,
    requestKey: `${accountContextKey}:${intentKey}:${JSON.stringify(feeSelection)}:${review?.value.graph.root.id ?? 'review'}`,
    feeEstimate: reviewedFeeEstimate
  })
  const maximumError =
    route === 'confidential' && maximum.error ? getRheaSwapIssue(maximum.error, t).message : null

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
      review ||
      preparing ||
      approving
    )
      return
    if (route === 'confidential') {
      if (!confirmPreview()) return
      if (!walletId || !accountId) return
      navigate(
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
          replace: true,
          state: {
            feeSelection
          }
        }
      )
      return
    }
    setError(null)
    const attempt = beginPreparation()
    try {
      const value = await transaction().buildTransaction(
        {
          assetId: asset.asset.id,
          recipient,
          amountRaw
        },
        { feeSelection }
      )
      if (!attempt.isCurrent() || currentIntent.current !== intentKey) {
        await discard(value)
        return
      }
      const balanceError = getEvmSendReviewError(value, sourceAddress, undefined, t)
      if (balanceError) {
        await discard(value)
        if (attempt.isCurrent() && currentIntent.current === intentKey)
          setError(balanceError.message)
        return
      }
      if (isNative && maxSelected) setAmount(amount)
      attempt.publish({
        intentKey,
        sourceAddress,
        privacyWarning: getEvmSendPrivacyWarning(recipientRole),
        amount,
        amountRaw,
        recipient,
        feeSelection,
        value
      })
    } catch (prepareError) {
      if (attempt.isCurrent() && currentIntent.current === intentKey)
        setError(getEvmSendPrepareError(prepareError, nativeCurrencySymbol, t))
    } finally {
      attempt.finish()
    }
  }

  const handleCloseReview = async () => {
    if (approving) return
    await closeReview()
  }

  const handleReviewFeeSelectionChange = async (nextFeeSelection: EvmFeeSelection) => {
    if (areEvmFeeSelectionsEqual(nextFeeSelection, feeSelection) || approving || updatingFee) return
    if (nextFeeSelection.kind === 'tier' && !review) {
      setFeeSelection(nextFeeSelection)
      return
    }
    const current = review
    if (
      !current ||
      updatingFee ||
      approving ||
      current.intentKey !== currentIntent.current ||
      areEvmFeeSelectionsEqual(nextFeeSelection, current.feeSelection)
    )
      return

    setError(null)
    const attempt = beginPreparation('reprice')
    let replacement: EvmTransferReview | null = null
    try {
      let nextAmountRaw = current.amountRaw
      if (asset.asset.kind === 'native' && maxSelected) {
        nextAmountRaw = await estimateRepricedEvmMaximum({
          assetId: asset.asset.id,
          recipient: current.recipient,
          availableRaw,
          nativeSymbol: nativeCurrencySymbol,
          options: { feeSelection: nextFeeSelection, executionMode: 'main' }
        })
        if (!attempt.isCurrent() || currentIntent.current !== current.intentKey) return
      }

      replacement = await transaction().buildTransaction(
        { assetId: asset.asset.id, recipient: current.recipient, amountRaw: nextAmountRaw },
        { feeSelection: nextFeeSelection }
      )
      const balanceError = getEvmSendReviewError(replacement, current.sourceAddress, undefined, t)
      if (balanceError) {
        throw new Error(balanceError.message)
      }
      if (
        currentIntent.current !== current.intentKey ||
        !(await attempt.releasePrevious(current, 'best-effort')) ||
        !attempt.isCurrent() ||
        currentIntent.current !== current.intentKey
      ) {
        await discard(replacement)
        return
      }
      const nextAmount = formatBaseUnitDecimalAmount(nextAmountRaw, asset.metadata.decimals)
      setAmount(nextAmount)
      setFeeSelection(nextFeeSelection)
      attempt.publish({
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
    } catch (cause) {
      if (replacement) {
        await discard(replacement)
      }
      if (attempt.isCurrent() && currentIntent.current === current.intentKey) {
        if (cause instanceof EvmWalletClientError && cause.code === 'insufficient-funds') {
          throw new InsufficientBalanceError(nativeCurrencySymbol)
        }
        throw cause
      }
    } finally {
      attempt.finish()
    }
  }

  const handleApprove = async () => {
    if (approving || updatingFee) return
    const current = review
    if (
      !current ||
      current.intentKey !== currentIntent.current ||
      !areEvmFeeSelectionsEqual(current.feeSelection, feeSelection)
    )
      return
    if (Date.now() >= review.value.review.expiresAt) {
      forget(review)
      setError(t('send.reviewExpired'))
      return
    }
    const walletError = getEvmSendReviewError(
      review.value,
      review.sourceAddress,
      {
        assetKind: asset.asset.kind,
        transferAmountRaw: review.amountRaw,
        assetAvailableRaw: availableRaw,
        nativeAvailableRaw,
        nativeSymbol: nativeCurrencySymbol
      },
      t
    )
    if (walletError) return setError(walletError.message)
    setError(null)
    try {
      await approve(review, {
        hosted: usesWalletSigning(catalogAccount.walletSource),
        external: { family: 'evm', network: chain.chain.displayName },
        send: () => transaction().sendTransaction(review.value),
        onSubmitted
      })
    } catch (cause) {
      if (
        cause instanceof EvmWalletClientError &&
        (cause.code === 'expired' || cause.code === 'review-unavailable')
      )
        forget(review)
      setError(getEvmSendPrepareError(cause, nativeCurrencySymbol, t))
    }
  }

  const summary = review?.value.review.summary
  const feeRaw = (review && evmAdapter.transaction.reviewFee(review.value)?.amountRaw) ?? '0'
  const { fee, total: maximumTotal } = formatSendReviewAmounts(
    review?.amountRaw ?? '0',
    feeRaw,
    nativeDecimals,
    nativeDecimals,
    Boolean(review && isNative)
  )
  const reviewFiat = review ? formatSendFiatValue(review.amount, priceUsd) : null
  const reviewFeeLimitRaw =
    review?.value.review.summary.schema === 'evm.transaction.v1'
      ? review.value.review.summary.fields.maximumFeeWei
      : null
  const stationConfirm: NetworkFeeConfirmInput['station'] | undefined =
    review && review.intentKey === intentKey && reviewFeeLimitRaw
      ? {
          continuation: {
            kind: 'public-send',
            assetId: asset.asset.id,
            recipient: review.recipient,
            amountRaw: review.amountRaw,
            feeSelection: review.feeSelection,
            sourceAddress: review.sourceAddress
          },
          activity: {
            kind: 'transfer',
            senderAddress: review.sourceAddress,
            recipientAddress: review.recipient,
            recipientChainId: chain.chain.id,
            assetId: asset.asset.id,
            amountRaw: review.amountRaw,
            feeAssetId:
              evmNative?.asset.id ??
              `${chain.chain.id}/slip44:${
                findBuiltinEvmNetworkConfig(networkMode, chain.chain.id)?.nativeCurrency
                  .slip44Reference ?? '60'
              }`,
            feeLimitRaw: reviewFeeLimitRaw
          },
          expiresAt: Date.now() + 10 * 60_000,
          beforeFund: async () => {
            await discard(review.value)
          },
          onFundFailed: () => forget(review),
          onComplete: async task => {
            forget(review)
            if (task?.result?.kind === 'awaiting-signature') {
              window.close()
              return
            }
            const submission = task && getFundedTransfer(task)
            if (submission) onSubmitted(submission)
          },
          describeError: cause => getEvmSendPrepareError(cause, nativeCurrencySymbol, t)
        }
      : undefined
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

  return {
    active,
    destinationNetworks,
    priceUsd,
    feeSelection,
    amount,
    amountDraft: maxSelected ? amount : amountDraft,
    recipient,
    error,
    preparing,
    approving,
    updatingFee,
    review,
    reviewedFeeDetails,
    stationConfirm,
    setError,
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
    privatePreviewReason,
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
