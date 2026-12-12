import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { getNativeZecIntentsSwap } from '@/popup/services/native-zec-intents-swap-client'
import { sameNativeZecQuoteBinding, zecToZats } from '@/core/services/native-zec-intents-swap'
import {
  buildPublicPrivateSendPath,
  parsePublicPrivateSendDraft,
  getPublicPrivateSendRouteCost
} from '@/popup/services/public-private-send-preview'
import { useZcashBalanceTransferQuote } from '@/popup/hooks/useZcashBalanceTransferQuote'
import { useZcashPrivateSendPreview } from '@/popup/hooks/useZcashPrivateSendPreview'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { carryQuotePreview } from '@/popup/hooks/useQuoteReview'
import { rheaQuoteTerms } from '@/popup/services/quote-review'
import { getSwapQuoteNotice, NO_SWAP_ROUTE_NOTICE } from '@/popup/services/swap-quote-error-message'
import { openHardwareSignAndWait, openHardwareSignTab } from '@/lib/hardware-tab'
import { isSidePanelSurface } from '@/lib/extension-display-mode'
import { toast } from '@/store/toast-store'
import { classifyError } from '@/lib/errors'
import { ANALYTICS_EVENTS, PAGE_IDS, sendAnalyticsEvent, type TrackOptions } from '@/lib/analytics'
import { useWalletStore } from '@/store/wallet-store'
import { useAccountDataStore } from '@/store/account-data-store'
import { useActiveZcashBalance, useZcashFundingOptions } from './usePortfolioSnapshot'
import {
  useTransactionResultStore,
  type ZcashSendRetryDraft
} from '@/store/transaction-result-store'
import {
  useZcashBalanceReadStatus,
  useZcashSyncReadStatus
} from '@/popup/hooks/usePortfolioSnapshot'
import { retryZcashBalanceRead } from '@/store/balance'
import { useLocation, useNavigate } from '@/popup/provider/Router'
import { formatInsufficientBalance, getAccountDisplayName } from '@/lib/format'
import {
  formatFiatAmount,
  formatBaseUnitDecimalAmount,
  parseDisplayUnitAmount
} from '@/lib/number-format'
import { useTransaction } from '@/popup/hooks/useTransaction'
import { useFeeEstimate } from '@/popup/hooks/useFeeEstimate'
import { useMaxTransferEstimate } from '@/popup/hooks/useMaxTransferEstimate'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { parseSendAmount } from '@/popup/services/send-transfer-model'
import { getNu8PaymentDestinationIssue } from '@/core/zcash/nu8-payment'
import { ZCASH_FEE_QUOTE_EXPIRED, ZCASH_SYNC_REQUIRED } from '@/core/zcash/transfer-result'
import { isBonsaiEnabled } from '@/infrastructure/chains/rpc-endpoints'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { findAssetPrice } from '@/core/prices'
import { useSettingsStore } from '@/store/settings-store'
import { useSwapPreferences } from '@/store/swap-store'
import { marginalFeeForTier, staticFeeFallbackZats } from '@/core/zcash/fee-policy'
import {
  hasTransparentIncludingUnifiedEncoding,
  isFundingSource,
  normalizeZcashTransparentRecipient,
  TEX_TRANSPARENT_ONLY_MESSAGE
} from '@/core/zcash/address'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { resolveZcashFundingAvailability } from '@/popup/services/transfer-availability'
import {
  getFundingBalance,
  getFundingAmountError,
  getFundingAmountErrorCopy
} from '@/core/wallet/funding-balance'
import { getFundingSourceUnavailableReason } from '@/core/wallet/funding-source'
import type { FundingSource } from '@/types/wallet'
import { safeBig } from '@/lib/big'
import { ZEC_DECIMALS } from '@/config/wallet'
import { useZnsResolve } from '@/popup/hooks/useZnsResolve'
import {
  detectZcashAddressType,
  sanitizeMemoForRecipient,
  supportsZcashMemo
} from '@/lib/zcash-memo'
import {
  getShieldableTransparentBalance,
  hasEnoughTransparentBalanceToShield,
  MIN_SHIELDING_BALANCE_MESSAGE
} from '@/core/zcash/shielding'
import {
  assertActiveAccountScope,
  captureActiveAccountScope,
  getActiveAccountScopeKey
} from '@/popup/lib/active-account-scope'
import { getZcashChainId } from '@/core/chains/registry'
import { resolveZcashSelfTransfer } from '@/popup/services/zcash-self-transfer'
import { estimateZcashSendTime } from '@/popup/services/send-time-estimate'
import {
  getBonsaiSendReceivers,
  getNu8SendQuoteFailure,
  getZcashTransparentToShieldMoveAmountError,
  isZcashSendRecipientReady,
  resolveZcashTransparentShieldMaximum,
  resolveZcashSendRecipientInput,
  shouldRetainZcashSendRecipient
} from '@/popup/services/zcash-send-validation'

const MAX_ZCASH_MEMO_BYTES = 512

export function useZcashTransfer({
  active = true,
  shieldReceive,
  initialFundingSource = 'transparent',
  fundingSourceSelection,
  onStateChange
}: {
  readonly active?: boolean
  readonly shieldReceive?: {
    readonly destination: 'transparent' | 'shielded' | 'confidential'
    readonly fundingSource: FundingSource
    readonly retryPath: string
    readonly actionLabel?: 'Shield' | 'Unshield'
    readonly resultReturnPath?: string
    readonly slippageBps?: number
  }
  readonly initialFundingSource?: FundingSource
  readonly fundingSourceSelection?: Readonly<{
    source: FundingSource
    revision: number
    resetDraft?: boolean
  }> | null
  readonly onStateChange?: (state: { readonly reviewing: boolean; readonly busy: boolean }) => void
} = {}) {
  const { navigate, goBack } = useNavigate()
  const location = useLocation()
  const routeParams = new URLSearchParams(location.search)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const sourceWalletId = routeParams.get('sourceWalletId')
  const sourceAccountId = routeParams.get('sourceAccountId')
  const sourceScopeValid =
    (!sourceWalletId || sourceWalletId === currentWalletId) &&
    (!sourceAccountId || sourceAccountId === currentAccountId)
  const requestedOriginPath = routeParams.get('originPath')
  const originPath =
    requestedOriginPath?.startsWith('/') &&
    !requestedOriginPath.startsWith('//') &&
    !requestedOriginPath.includes('\\') &&
    !requestedOriginPath.startsWith('/send') &&
    !requestedOriginPath.startsWith('/transaction-result') &&
    sourceScopeValid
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
    sendOriginHistory.walletId === currentWalletId &&
    sendOriginHistory.accountId === currentAccountId &&
    typeof sendOriginHistory.entryKey === 'string' &&
    sendOriginHistory.entryKey.length > 0
  )
  const leaveSend = () =>
    canReturnToOriginHistory
      ? goBack()
      : navigate(originPath ?? (fundingSource === 'shielded' ? '/?domain=shield' : '/'), {
          replace: true
        })
  const isSelfMove = Boolean(shieldReceive)
  const isConfidentialMove = shieldReceive?.destination === 'confidential'
  const isNativeMove = isSelfMove && !isConfidentialMove
  const moveSource = shieldReceive
    ? isConfidentialMove
      ? shieldReceive.fundingSource
      : shieldReceive.destination === 'transparent'
        ? 'shielded'
        : 'transparent'
    : undefined
  const walletMode = 'public' as const
  const requestedRetryDraft = (
    location.state as { retryDraft?: ZcashSendRetryDraft & { sourceAddress?: string } } | null
  )?.retryDraft
  const retryDraft =
    (!shieldReceive?.actionLabel || location.pathname === shieldReceive.retryPath.split('?')[0]) &&
    requestedRetryDraft?.network === currentNetwork &&
    requestedRetryDraft.walletId === currentWalletId &&
    requestedRetryDraft.accountId === currentAccountId &&
    requestedRetryDraft.fundingSource === (moveSource ?? routeParams.get('from'))
      ? requestedRetryDraft
      : null
  const routeIdentity = JSON.stringify([isSelfMove, moveSource, walletMode])
  const previousRouteIdentity = useRef(routeIdentity)
  const [selectedFundingSource, setFundingSource] = useState<FundingSource>(() => {
    const source = routeParams.get('from')
    return retryDraft?.fundingSource ?? (isFundingSource(source) ? source : initialFundingSource)
  })
  const [privateSendScope, setPrivateSendScope] = useState<string | null>(null)
  const [toAddress, setToAddress] = useState(retryDraft?.toAddress ?? '')
  const [selectedRecipient, setSelectedRecipient] = useState<{
    address: string
    name: string
  } | null>(null)
  const [amount, setAmount] = useState(retryDraft?.amount ?? '')
  const [memo, setMemo] = useState(retryDraft?.memo ?? '')
  const [showReview, setShowReview] = useState(false)
  const [reviewedTransfer, setReviewedTransfer] = useState<{
    amount: string
    fee: string
    quoteKey?: string
  } | null>(null)
  const [receiverAddress, setReceiverAddress] = useState(retryDraft?.sourceAddress ?? '')
  const [reviewFeeRefreshed, setReviewFeeRefreshed] = useState(false)
  const [isHardwareSigning, setIsHardwareSigning] = useState(false)
  const [isConfirming, setIsConfirming] = useState(false)
  const confirmationInFlight = useRef(false)
  const activeRef = useRef(active)
  useLayoutEffect(() => {
    activeRef.current = active
    return () => {
      activeRef.current = false
    }
  }, [active])
  const appliedFundingSourceRevision = useRef<number | null>(null)
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const activeScopeRef = useRef<string | null | undefined>(undefined)
  const balance = useActiveZcashBalance()
  const balanceReadStatus = useZcashBalanceReadStatus(
    currentNetwork,
    currentWalletId,
    currentAccountId
  )
  const syncReadStatus = useZcashSyncReadStatus(currentNetwork, currentWalletId, currentAccountId)
  const balanceKnown = balance !== null
  const syncState = useAccountDataStore(state =>
    currentWalletId
      ? state.getWalletSyncState(currentNetwork, currentWalletId)
      : {
          isSyncing: false,
          syncProgress: 0,
          currentHeight: 0,
          lastPersistedHeight: undefined,
          latestHeight: 0,
          etaMs: null
        }
  )
  const syncBlocked = isSelfMove && (syncReadStatus !== 'available' || syncState.isSyncing)
  const referencePriceUsd = findAssetPrice(
    useAssetPrices(currentNetwork),
    `${getZcashChainId(currentNetwork)}/slip44:133`
  )?.priceUsd
  const zecPrice = Number(referencePriceUsd ?? 0)
  const { setResult, updateStep } = useTransactionResultStore()

  const currentWallet = useWalletStore(state => state.getCurrentWallet())
  const accountDisplayName = getAccountDisplayName(
    currentWalletId ?? currentWallet?.id ?? '',
    currentAccountId ?? currentAccount?.id ?? '',
    currentAccount?.name ?? 'Account',
    accountDisplayNames
  )
  const isHardwareWallet = isZcashHardwareKeySource(currentWallet?.keySource)
  const recipientInput = resolveZcashSendRecipientInput(toAddress, currentNetwork)
  const znsInput = recipientInput.recipient?.kind === 'zns' ? recipientInput.recipient.name : null
  const zns = useZnsResolve(active && !isSelfMove ? znsInput : null)
  const externalRecipient =
    recipientInput.recipient?.kind === 'address' ? recipientInput.recipient : zns.recipient
  const resolvingRecipientName = Boolean(znsInput && zns.loading)
  const texRecipient = !isSelfMove && externalRecipient?.requiredFundingSource === 'transparent'
  useLayoutEffect(() => {
    onStateChange?.({
      reviewing: showReview,
      busy: isConfirming || isHardwareSigning
    })
  }, [showReview, isConfirming, isHardwareSigning, onStateChange])
  useLayoutEffect(() => () => onStateChange?.({ reviewing: false, busy: false }), [onStateChange])
  const fundingSource =
    moveSource ??
    (getFundingSourceUnavailableReason(currentWallet?.keySource, selectedFundingSource)
      ? 'shielded'
      : selectedFundingSource)
  const fundingOptions = useZcashFundingOptions(
    balance,
    currentAccount?.addresses,
    currentWallet?.keySource,
    currentNetwork,
    !isSelfMove
  )
  const isBonsai = !isSelfMove && fundingSource === 'bonsai'
  const extendedRecipient = !isSelfMove && hasTransparentIncludingUnifiedEncoding(toAddress.trim())
  const isNu8 = isBonsai || extendedRecipient
  const canQuoteNu8 = Boolean(
    currentWallet &&
    !currentWallet.privateKeyScope &&
    (currentWallet.keySource ?? 'software') === 'software' &&
    isBonsaiEnabled(currentNetwork)
  )
  const bonsaiAvailable = isBonsai && fundingOptions.some(option => option.type === 'bonsai')
  const receivers = bonsaiAvailable ? getBonsaiSendReceivers(balance?.bonsaiAccount) : []
  const selectedReceiver =
    receivers.find(receiver => receiver.address === receiverAddress) ??
    (receiverAddress
      ? undefined
      : (receivers.find(receiver => receiver.available !== '0') ?? receivers[0]))
  const fromAddress = isBonsai
    ? (selectedReceiver?.address ?? '')
    : currentAccount?.addresses[fundingSource] || ''
  const sourceBalance =
    selectedReceiver ?? getFundingBalance(isBonsai ? null : balance, fundingSource)
  const privacyScope = JSON.stringify([currentNetwork, currentWalletId, currentAccountId])
  const externalAddress = externalRecipient?.address ?? ''
  const privateRecipient = normalizeZcashTransparentRecipient(externalAddress, currentNetwork)
  const privateSendAvailable =
    !isSelfMove &&
    fundingSource !== 'shielded' &&
    fundingOptions.some(option => option.type === fundingSource && !option.disabledReason)
  const sendPrivately =
    privateSendScope === privacyScope && !isSelfMove && fundingSource !== 'shielded'
  const privateRouteUnavailable = currentNetwork !== 'mainnet' || !privateRecipient
  const usesNu8Transfer = isNu8 && !sendPrivately
  const usesBufferedMaximum = isConfidentialMove || sendPrivately
  const availableRaw = balanceKnown
    ? parseDisplayUnitAmount(sourceBalance.available, ZEC_DECIMALS)
    : null
  const { maxSelected, selectableAmount, selectMaximum, clearMaximum, restoreMaximum } =
    useMaximumSelection({
      scope: `${privacyScope}:${routeIdentity}:${isBonsai ? (selectedReceiver?.address ?? '') : ''}`,
      priceUsd: referencePriceUsd,
      initialSelected: retryDraft?.maxSelected,
      draft: {
        availableRaw,
        initialAmount: isConfidentialMove ? retryDraft?.amount : undefined
      },
      reserve: usesBufferedMaximum
        ? { family: 'zcash', availableRaw, decimals: ZEC_DECIMALS }
        : undefined,
      amount,
      onAmountChange: setAmount,
      followReserve: active && balanceKnown && !showReview && !isConfirming
    })
  const restoreDraftMaximum = useEffectEvent((draftAmount: string) => {
    restoreMaximum(
      draftAmount,
      balance === null
        ? null
        : parseDisplayUnitAmount(getFundingBalance(balance, 'transparent').available, ZEC_DECIMALS)
    )
  })
  const nu8DestinationIssue = isNu8
    ? getNu8PaymentDestinationIssue({
        intent: 'payment',
        fundingSource,
        sourceAddress: fromAddress,
        to: extendedRecipient ? toAddress.trim() : externalAddress,
        ownBonsaiAddress: balance?.bonsaiAccount?.defaultAddress ?? currentAccount?.addresses.bonsai
      })
    : undefined
  const recipientFundingError =
    isNu8 && !canQuoteNu8
      ? 'This account cannot send to or from a Quantum-Safe address.'
      : fromAddress && nu8DestinationIssue === 'same-address'
        ? 'Choose a different recipient.'
        : nu8DestinationIssue === 'migration-required'
          ? 'Use Quantum-Safe migration to transfer to your own Quantum-Safe address.'
          : texRecipient && fundingSource !== 'transparent'
            ? TEX_TRANSPARENT_ONLY_MESSAGE
            : undefined
  const isTransparentToShieldMove = isNativeMove && fundingSource === 'transparent'
  const nativeMoveMax = isNativeMove && maxSelected
  const actionLabel = shieldReceive?.actionLabel ?? (shieldReceive ? 'Deposit' : 'Send')
  const sendDraftPath =
    shieldReceive?.retryPath ??
    `/send?${new URLSearchParams({
      provider: 'zcash-shield',
      ...(originPath ? { originPath } : {}),
      ...(sourceWalletId ? { sourceWalletId } : {}),
      ...(sourceAccountId ? { sourceAccountId } : {}),
      from: fundingSource,
      mode: walletMode
    })}`
  const resultReturnPath =
    shieldReceive?.resultReturnPath ??
    originPath ??
    (shieldReceive || fundingSource === 'shielded' ? '/?domain=shield' : '/')
  const resultNavigationState = canReturnToOriginHistory
    ? {
        sendOriginHistory: {
          originPath,
          network: currentNetwork,
          walletId: currentWalletId,
          accountId: currentAccountId,
          entryKey: sendOriginHistory?.entryKey,
          sendKey: location.key
        }
      }
    : undefined
  const retrySend =
    currentWalletId && currentAccountId
      ? {
          path: sendDraftPath,
          draft: {
            network: currentNetwork,
            walletId: currentWalletId,
            accountId: currentAccountId,
            fundingSource,
            ...(isBonsai ? { sourceAddress: fromAddress } : {}),
            toAddress,
            amount,
            memo,
            maxSelected
          }
        }
      : undefined
  const selfMove = isSelfMove
    ? isConfidentialMove
      ? null
      : resolveZcashSelfTransfer(currentAccount?.addresses, fundingSource, currentNetwork)
    : null
  const moveUnavailableReason = getFundingSourceUnavailableReason(
    currentWallet?.keySource,
    fundingSource
  )
  const moveUnavailable =
    isSelfMove &&
    (isConfidentialMove
      ? currentNetwork !== 'mainnet' ||
        isHardwareWallet ||
        !currentAccount?.addresses.transparent ||
        !currentAccount?.addresses[fundingSource] ||
        Boolean(moveUnavailableReason)
      : !selfMove || Boolean(moveUnavailableReason))
  const { sendTransaction } = useTransaction()
  const swapSlippage = useSwapPreferences(state => state.slippage)
  const slippage =
    shieldReceive?.slippageBps === undefined ? swapSlippage : shieldReceive.slippageBps / 100
  const quoteMode = useSwapPreferences(state => state.quoteMode)
  const {
    quote: moveQuote,
    reviewedQuote: reviewedMoveQuote,
    reviewStatus: moveReviewStatus,
    beginReview: beginMoveReview,
    acceptReview: acceptMoveReview,
    error: moveQuoteError,
    ready: moveQuoteReady,
    reviewReady: moveReviewReady,
    loading: moveQuoteLoading,
    submittingQuoteId: moveQuoteSubmitting,
    invalidate: invalidateMoveQuote,
    retry: retryMoveQuote
  } = useZcashBalanceTransferQuote({
    scope:
      active &&
      isConfidentialMove &&
      !moveUnavailable &&
      currentWalletId &&
      currentAccountId &&
      currentAccount?.addresses.transparent
        ? {
            network: currentNetwork,
            walletId: currentWalletId,
            accountId: currentAccountId,
            fundingSource,
            refundAddress: currentAccount.addresses.transparent
          }
        : null,
    amount,
    available: sourceBalance.available,
    slippageBps: Math.round(slippage * 100),
    reviewing: showReview,
    confirmationInFlight
  })

  const effectiveToAddress = isSelfMove
    ? isConfidentialMove
      ? moveQuoteReady
        ? moveQuote!.review.depositAddress
        : ''
      : (selfMove?.toAddress ?? '')
    : externalAddress
  const paymentRecipient = extendedRecipient ? toAddress.trim() : effectiveToAddress
  const recipientFormatError = isSelfMove || extendedRecipient ? null : recipientInput.formatError
  const recipientReady = isSelfMove
    ? Boolean(paymentRecipient)
    : isZcashSendRecipientReady(paymentRecipient, recipientFormatError, resolvingRecipientName)

  const feeTier = useSettingsStore(state => state.feeTier)
  const setFeeTier = useSettingsStore(state => state.setFeeTier)

  const shieldableBalance = getShieldableTransparentBalance(balance)

  const recipientSupportsMemo = supportsZcashMemo(effectiveToAddress)
  const effectiveMemo =
    isSelfMove || isNu8 ? '' : sanitizeMemoForRecipient(effectiveToAddress, memo)
  const memoUnsupported = Boolean(
    !isSelfMove && !isNu8 && !texRecipient && !sendPrivately && memo && !recipientSupportsMemo
  )
  const texFundingError =
    texRecipient &&
    fundingSource === 'transparent' &&
    balanceKnown &&
    !safeBig(sourceBalance.available).gt(0)
      ? formatInsufficientBalance('transparent ZEC')
      : undefined
  const {
    preview: privateRoute,
    error: privateQuoteError,
    ready: privatePreviewReady,
    key: previewKey,
    retry: retryPrivatePreview
  } = useZcashPrivateSendPreview({
    enabled:
      active &&
      privateSendAvailable &&
      sendPrivately &&
      !privateRouteUnavailable &&
      !recipientFundingError &&
      !!currentWalletId &&
      !!currentAccountId,
    scopeKey: privacyScope,
    sender: fromAddress,
    fundingSource,
    recipient: privateRecipient ?? '',
    amount,
    available: sourceBalance.available,
    feeTier,
    slippage,
    quoteMode
  })
  const syncRecovery = {
    active: active && !isSelfMove && !sendPrivately && !isHardwareWallet,
    persistedHeight: syncState.lastPersistedHeight
  }
  const amountRaw = parseSendAmount(amount, ZEC_DECIMALS)
  const receiverQuoteEnabled = Boolean(
    active &&
    usesNu8Transfer &&
    canQuoteNu8 &&
    availableRaw !== null &&
    fromAddress &&
    paymentRecipient &&
    !recipientFormatError &&
    !recipientFundingError &&
    safeBig(sourceBalance.available).gt(0) &&
    (maxSelected || (amountRaw && safeBig(amount).lte(sourceBalance.available)))
  )
  const maxTransfer = useMaxTransferEstimate({
    syncRecovery: { ...syncRecovery, active: syncRecovery.active && maxSelected },
    to: effectiveToAddress,
    memo: effectiveMemo,
    feeTier,
    fundingSource,
    timeoutMs: isNativeMove ? 3_000 : undefined,
    enabled:
      active &&
      !isNu8 &&
      balanceKnown &&
      !syncBlocked &&
      !usesBufferedMaximum &&
      (!isNativeMove || nativeMoveMax) &&
      !moveUnavailable &&
      !recipientFundingError &&
      !texFundingError &&
      !!effectiveToAddress &&
      !!fromAddress &&
      !recipientFormatError
  })
  const exactMaximum = isTransparentToShieldMove
    ? resolveZcashTransparentShieldMaximum(balance, maxTransfer.maxAmount, maxTransfer.fee)
    : maxTransfer.maxAmount
  const nativeShieldMaxExceedsBalance =
    isTransparentToShieldMove && maxTransfer.maxAmount !== null && exactMaximum === null
  const nativeMaxFallback = isNativeMove && (syncBlocked || maxTransfer.timedOut)
  const isMaxTransferAmount = !!exactMaximum && safeBig(amount || '0').eq(exactMaximum)
  const staleSelectedMax = maxSelected && !!exactMaximum && !isMaxTransferAmount
  const isMaxFeeMode =
    (nativeMoveMax && !nativeMaxFallback) ||
    (!nativeMaxFallback &&
      maxSelected &&
      (exactMaximum !== null || maxTransfer.loading || maxTransfer.waitingForSync)) ||
    (isSelfMove && isMaxTransferAmount)
  const feeEstimate = useFeeEstimate({
    scopeKey: JSON.stringify([sourceBalance.available, isSelfMove && syncState.isSyncing]),
    syncRecovery: { ...syncRecovery, active: syncRecovery.active && !isMaxFeeMode && !isNu8 },
    type: 'send',
    to: paymentRecipient,
    amount: usesNu8Transfer && maxSelected ? undefined : amount,
    sourceAddress: usesNu8Transfer ? fromAddress : undefined,
    memo: effectiveMemo,
    fundingSource,
    feeTier,
    enabled: usesNu8Transfer
      ? receiverQuoteEnabled
      : active &&
        balanceKnown &&
        !syncBlocked &&
        !sendPrivately &&
        !moveUnavailable &&
        !recipientFundingError &&
        !texFundingError &&
        safeBig(amount || '0').gt(0) &&
        (!isSelfMove ||
          safeBig(amount).lte(
            isTransparentToShieldMove ? shieldableBalance : sourceBalance.available
          )) &&
        !!effectiveToAddress &&
        !recipientFormatError &&
        !isMaxFeeMode
  })

  const { nu8, amountZats } = feeEstimate
  const quoteExceedsBalance =
    !!amountZats &&
    !!nu8 &&
    availableRaw !== null &&
    BigInt(amountZats) + BigInt(nu8.feeZats) > BigInt(availableRaw)
  const quoteKey =
    nu8 && JSON.stringify([privacyScope, fundingSource, paymentRecipient, amountZats, nu8])
  const fixedFee = nu8 ? formatBaseUnitDecimalAmount(nu8.feeZats, ZEC_DECIMALS) : null
  const quotedMaximum =
    nu8?.max && amountZats && !quoteExceedsBalance
      ? formatBaseUnitDecimalAmount(amountZats, ZEC_DECIMALS)
      : ''
  const selectedEstimate = isMaxFeeMode ? maxTransfer : feeEstimate
  const displayedFeeByTier = selectedEstimate.feeByTier
  const displayedFeeLoadingByTier = selectedEstimate.loadingByTier
  const feeRequired = usesNu8Transfer
    ? receiverQuoteEnabled
    : !sendPrivately &&
      !moveUnavailable &&
      !recipientFundingError &&
      !!effectiveToAddress &&
      ((nativeMoveMax && !nativeMaxFallback) || safeBig(amount || '0').gt(0)) &&
      recipientFormatError === null
  const feeError =
    feeRequired && (selectedEstimate.error || nativeShieldMaxExceedsBalance || quoteExceedsBalance)
  const feeErrorMessage =
    (quoteExceedsBalance ? getNu8SendQuoteFailure(null, true).message : undefined) ??
    selectedEstimate.errorMessage ??
    (nativeShieldMaxExceedsBalance ? getFundingAmountErrorCopy('fee') : undefined) ??
    (isMaxFeeMode ? 'Could not calculate maximum amount' : 'Could not estimate network fee')
  const waitingNotice = selectedEstimate.waitingForSync
    ? { message: 'Waiting for Zcash sync to update spendable funds.', tone: 'muted' as const }
    : null
  const selectedFeeQuote = selectedEstimate.feeQuote
  const feeReady =
    feeRequired &&
    !waitingNotice &&
    !feeError &&
    !selectedEstimate.loading &&
    !staleSelectedMax &&
    (!nativeMoveMax || nativeMaxFallback || isMaxTransferAmount) &&
    (selectedFeeQuote ? selectedFeeQuote.expiresAt > Date.now() : !!nu8) &&
    (!usesNu8Transfer || (!!nu8 && (!maxSelected || amount === quotedMaximum))) &&
    (isMaxFeeMode ? safeBig(maxTransfer.fee ?? '0').gt(0) : feeEstimate.feeZats !== null)
  const displayedFeeLoading =
    feeRequired && !syncBlocked && !waitingNotice && !feeReady && !feeError
  const retryFeeEstimate = () => {
    if (usesNu8Transfer) return feeEstimate.retry()
    if (moveUnavailable) return
    if (isMaxFeeMode) void maxTransfer.request()
    else if (maxSelected && !usesBufferedMaximum && !nativeMaxFallback) {
      const retryAccountScope = getActiveAccountScopeKey()
      const retryTarget = effectiveToAddress
      const retryAmount = amount
      const retryMemo = effectiveMemo
      const retryTier = feeTier
      const retrySource = fundingSource
      const retryNetwork = currentNetwork
      void maxTransfer.estimateForTarget(retryTarget).then(estimate => {
        const latest = latestFee.current
        if (
          estimate ||
          !retryAccountScope ||
          !activeRef.current ||
          getActiveAccountScopeKey() !== retryAccountScope ||
          useWalletStore.getState().currentNetwork !== retryNetwork ||
          !latest.maxSelected ||
          latest.effectiveToAddress !== retryTarget ||
          latest.amount !== retryAmount ||
          latest.effectiveMemo !== retryMemo ||
          latest.feeTier !== retryTier ||
          latest.fundingSource !== retrySource
        )
          return
        feeEstimate.retry()
      })
    } else feeEstimate.retry()
  }
  const feeErrorRetry =
    quoteExceedsBalance || (usesNu8Transfer && feeEstimate.retryable === false)
      ? undefined
      : retryFeeEstimate

  const selectedFeeZats = feeEstimate.feeZats ?? staticFeeFallbackZats(feeTier)
  const standardFeeZats = feeEstimate.feeByTier.standard ?? staticFeeFallbackZats('standard')
  const fallbackFeeScope = JSON.stringify([
    currentWalletId,
    currentAccountId,
    currentNetwork,
    fundingSource,
    effectiveToAddress,
    effectiveMemo,
    feeTier,
    sourceBalance.available
  ])
  const fallbackFeeRef = useRef({ scope: fallbackFeeScope, zats: staticFeeFallbackZats(feeTier) })
  if (fallbackFeeRef.current.scope !== fallbackFeeScope) {
    fallbackFeeRef.current = { scope: fallbackFeeScope, zats: staticFeeFallbackZats(feeTier) }
  }
  if (!maxSelected || isMaxFeeMode) fallbackFeeRef.current.zats = staticFeeFallbackZats(feeTier)
  if (maxSelected && !isMaxFeeMode && feeEstimate.feeZats !== null) {
    fallbackFeeRef.current.zats = Math.max(fallbackFeeRef.current.zats, feeEstimate.feeZats)
  }
  const maximumFeeReserveZats =
    maxSelected && !isMaxFeeMode ? fallbackFeeRef.current.zats : selectedFeeZats
  const estimatedFeeZec = formatBaseUnitDecimalAmount(String(selectedFeeZats), ZEC_DECIMALS)
  const { amount: feeAdjustedAvailable } = resolveZcashFundingAvailability({
    balance,
    fundingSource,
    selectedFeeZats: maximumFeeReserveZats,
    standardFeeZats,
    maximumAmount: exactMaximum,
    capTransparentToShieldable: isTransparentToShieldMove
  })
  const effectiveMaxStr = usesNu8Transfer
    ? quotedMaximum
    : isNativeMove && !nativeMaxFallback
      ? (exactMaximum ?? '')
      : feeAdjustedAvailable
  const amountError =
    isTransparentToShieldMove || recipientFundingError
      ? null
      : getFundingAmountError(
          amount,
          sourceBalance,
          isNu8 || sendPrivately ? null : feeAdjustedAvailable
        )
  const estimateInsufficient =
    !isSelfMove &&
    !sendPrivately &&
    feeError &&
    (quoteExceedsBalance || selectedEstimate.insufficientBalance)
  const amountErrorCopy =
    texFundingError ??
    (isNu8 && (amount.split('.')[1]?.length ?? 0) > ZEC_DECIMALS
      ? 'Enter up to 8 decimal places.'
      : undefined) ??
    (isTransparentToShieldMove
      ? getZcashTransparentToShieldMoveAmountError(
          amount,
          balance,
          feeReady ? feeAdjustedAvailable : shieldableBalance
        )
      : texRecipient && (amountError === 'insufficient' || amountError === 'fee')
        ? formatInsufficientBalance('transparent ZEC')
        : getFundingAmountErrorCopy(amountError)) ??
    (estimateInsufficient ? feeErrorMessage : undefined)
  const reviewInsufficient =
    Boolean(texFundingError) ||
    estimateInsufficient ||
    (isNu8 && amountErrorCopy !== undefined) ||
    amountError !== null ||
    (isTransparentToShieldMove && amountErrorCopy !== undefined)
  const isValidAmount =
    balanceKnown &&
    !!fromAddress &&
    (isNu8 ? !!amountRaw : safeBig(amount || '0').gt(0)) &&
    !reviewInsufficient
  const selectedFeeZec = isMaxFeeMode ? (maxTransfer.fee ?? estimatedFeeZec) : estimatedFeeZec
  const transferReviewChanged = Boolean(
    !isConfidentialMove &&
    reviewedTransfer &&
    feeReady &&
    (!safeBig(amount).eq(reviewedTransfer.amount) ||
      !safeBig(selectedFeeZec).eq(reviewedTransfer.fee) ||
      quoteKey !== reviewedTransfer.quoteKey)
  )
  const latestFee = useRef({
    selectedFeeQuote,
    selectedFeeZec,
    amount,
    effectiveToAddress: paymentRecipient,
    quoteKey,
    feeTier,
    fundingSource,
    effectiveMemo,
    maxSelected,
    isSelfMove
  })
  latestFee.current = {
    selectedFeeQuote,
    selectedFeeZec,
    amount,
    effectiveToAddress: paymentRecipient,
    quoteKey,
    feeTier,
    fundingSource,
    effectiveMemo,
    maxSelected,
    isSelfMove
  }

  useEffect(() => {
    if (active && maxSelected && !usesBufferedMaximum && effectiveMaxStr && !isConfirming) {
      setAmount(current => (current === effectiveMaxStr ? current : effectiveMaxStr))
    }
  }, [active, maxSelected, effectiveMaxStr, usesBufferedMaximum, isConfirming])

  useEffect(() => {
    if (!active) setShowReview(false)
  }, [active])

  useEffect(() => {
    if (previousRouteIdentity.current === routeIdentity) return
    previousRouteIdentity.current = routeIdentity
    setShowReview(false)
    if (moveSource) setFundingSource(moveSource)
    setToAddress('')
    setSelectedRecipient(null)
    setAmount('')
    setMemo('')
  }, [moveSource, routeIdentity])

  useEffect(() => {
    const activeScope = getActiveAccountScopeKey()
    const previousScope = activeScopeRef.current
    activeScopeRef.current = activeScope
    if (previousScope === undefined || previousScope === activeScope) return

    setShowReview(false)
    setToAddress('')
    setSelectedRecipient(null)
    setAmount('')
    setMemo('')
    setReceiverAddress('')
    setFundingSource('shielded')
  }, [currentWalletId, currentAccountId])

  useEffect(() => {
    if (isSelfMove || !currentWalletId || !currentAccountId) return
    const draft = parsePublicPrivateSendDraft(new URLSearchParams(location.search), {
      walletId: currentWalletId,
      accountId: currentAccountId,
      network: currentNetwork,
      assetId: ZEC_ZCASH_ASSET
    })
    if (!draft) return
    setFundingSource(draft.fundingSource ?? 'transparent')
    setReceiverAddress(draft.sourceAddress ?? '')
    setToAddress(draft.recipient)
    setAmount(draft.amount)
    if (draft.maximum && draft.fundingSource !== 'bonsai') restoreDraftMaximum(draft.amount)
    else clearMaximum()
    setPrivateSendScope(privacyScope)
  }, [
    location.search,
    currentWalletId,
    currentAccountId,
    currentNetwork,
    isSelfMove,
    privacyScope,
    clearMaximum
  ])

  const handleSelectFundingSource = (source: FundingSource) => {
    const option = fundingOptions.find(option => option.type === source)
    if (!option || option.disabledReason || source === fundingSource) return
    setPrivateSendScope(null)
    if (!shouldRetainZcashSendRecipient(toAddress, currentAccount?.addresses)) {
      setToAddress('')
      setSelectedRecipient(null)
    }
    setFundingSource(source)
    setReceiverAddress('')
    setAmount('')
    clearMaximum()
    setShowReview(false)
  }

  useLayoutEffect(() => {
    if (
      !fundingSourceSelection ||
      appliedFundingSourceRevision.current === fundingSourceSelection.revision
    )
      return
    appliedFundingSourceRevision.current = fundingSourceSelection.revision
    if (fundingSource !== fundingSourceSelection.source)
      handleSelectFundingSource(fundingSourceSelection.source)
    if (fundingSourceSelection.resetDraft) {
      setPrivateSendScope(null)
      setToAddress('')
      setSelectedRecipient(null)
      setAmount('')
      clearMaximum()
      setMemo('')
      setShowReview(false)
    }
  }, [fundingSourceSelection, fundingSource, clearMaximum])

  const handleContinue = () => {
    if (!active || syncBlocked || recipientFundingError) return
    if (
      isConfidentialMove &&
      (!moveQuoteReady || !moveQuote || moveQuote.review.expiresAt <= Date.now() + 5_000)
    )
      return
    if (sendPrivately) {
      if (
        !privatePreviewReady ||
        !privateRoute ||
        !privateRecipient ||
        !currentWalletId ||
        !currentAccountId ||
        !isValidAmount
      )
        return
      const route = {
        assetId: ZEC_ZCASH_ASSET,
        recipient: privateRecipient,
        amount,
        maximum: maxSelected,
        walletId: currentWalletId,
        accountId: currentAccountId,
        network: currentNetwork
      }
      navigate(
        carryQuotePreview(
          buildPublicPrivateSendPath(
            fundingSource === 'bonsai'
              ? { ...route, fundingSource, sourceAddress: fromAddress }
              : route
          ),
          { ...rheaQuoteTerms(privateRoute.quote), sourceAmount: privateRoute.amountRaw }
        ),
        { replace: true }
      )
      return
    }
    if (recipientReady && !moveUnavailable && isValidAmount && feeReady && !memoUnsupported) {
      if (isConfidentialMove) beginMoveReview()
      setReviewedTransfer(isConfidentialMove ? null : { amount, fee: selectedFeeZec, quoteKey })
      setReviewFeeRefreshed(false)
      setShowReview(true)
    }
  }

  const sendEventBase: TrackOptions = {
    pageId: PAGE_IDS.SEND,
    hasTransaction: 1,
    inputSymbol: 'ZEC'
  }

  const handleConfirm = async () => {
    if (!active || sendPrivately || isHardwareSigning || confirmationInFlight.current) return
    const reviewedFee = isConfidentialMove ? selectedFeeZec : reviewedTransfer?.fee
    if (
      recipientFundingError ||
      !isValidAmount ||
      !feeReady ||
      (isNu8 && !reviewedTransfer?.quoteKey) ||
      memoUnsupported ||
      !currentAccount ||
      syncBlocked ||
      moveUnavailable ||
      !reviewedFee ||
      transferReviewChanged ||
      (isConfidentialMove && !moveReviewReady)
    )
      return
    const activeScope = getActiveAccountScopeKey()
    if (!activeScope) return
    confirmationInFlight.current = true
    if (isConfidentialMove) moveQuoteSubmitting.current = reviewedMoveQuote?.quoteId ?? null
    setReviewFeeRefreshed(false)
    setIsConfirming(true)
    const refreshReviewFee = () => {
      if (!activeRef.current || getActiveAccountScopeKey() !== activeScope) return
      setReviewFeeRefreshed(true)
      if (isMaxFeeMode) void maxTransfer.request(true)
      else feeEstimate.retry()
    }
    try {
      try {
        if (selectedFeeQuote) {
          const currentQuote = await zcashWalletRuntimeClient.getFeeQuote()
          const latest = latestFee.current
          if (
            !activeRef.current ||
            getActiveAccountScopeKey() !== activeScope ||
            latest.selectedFeeZec !== selectedFeeZec ||
            latest.amount !== amount ||
            latest.effectiveToAddress !== paymentRecipient ||
            latest.quoteKey !== quoteKey ||
            latest.feeTier !== feeTier ||
            latest.fundingSource !== fundingSource ||
            latest.effectiveMemo !== effectiveMemo ||
            latest.maxSelected !== maxSelected ||
            latest.isSelfMove !== isSelfMove
          )
            return
          if (latest.selectedFeeQuote?.id !== selectedFeeQuote.id) {
            setReviewFeeRefreshed(true)
            return
          }
          if (currentQuote.id !== selectedFeeQuote.id || selectedFeeQuote.expiresAt <= Date.now()) {
            refreshReviewFee()
            return
          }
        }
      } catch {
        refreshReviewFee()
        return
      }
      assertActiveAccountScope(activeScope)
      if (isSelfMove) {
        const wallet = useWalletStore.getState()
        if (isConfidentialMove) {
          const review = reviewedMoveQuote
          if (!review || !moveReviewReady || review.quoteId !== moveQuoteSubmitting.current) {
            throw new Error('Quote changed. Review again.')
          }
          const current = await getNativeZecIntentsSwap(review.quoteId)
          assertActiveAccountScope(activeScope)
          const latest = latestFee.current
          const { addresses } = useWalletStore.getState().getCurrentAccount() ?? {}
          if (
            !activeRef.current ||
            latest.fundingSource !== fundingSource ||
            latest.amount !== amount ||
            latest.selectedFeeZec !== selectedFeeZec ||
            !selectedFeeQuote ||
            latest.selectedFeeQuote?.id !== selectedFeeQuote.id ||
            selectedFeeQuote.expiresAt <= Date.now() ||
            latest.effectiveToAddress !== effectiveToAddress ||
            current.quoteId !== review.quoteId ||
            current.network !== currentNetwork ||
            current.walletId !== currentWalletId ||
            current.accountId !== currentAccountId ||
            (current.fundingSource ?? 'transparent') !== fundingSource ||
            current.refundAddress !== addresses?.transparent ||
            fromAddress !== addresses?.[fundingSource] ||
            current.amountZats !== zecToZats(amount) ||
            current.depositAddress !== review.depositAddress ||
            current.expiresAt <= Date.now() + 5_000 ||
            !sameNativeZecQuoteBinding(current.quoteBinding, review.quoteBinding)
          ) {
            invalidateMoveQuote()
            throw new Error('Quote changed. Review again.')
          }
        } else {
          const currentMove = resolveZcashSelfTransfer(
            wallet.getCurrentAccount()?.addresses,
            fundingSource,
            wallet.currentNetwork
          )
          if (
            wallet.currentNetwork !== currentNetwork ||
            !currentMove ||
            currentMove.fromAddress !== fromAddress ||
            currentMove.toAddress !== effectiveToAddress
          ) {
            throw new Error('Active account changed. Review this action again.')
          }
        }
      }
      const marginalFeeZats = selectedFeeQuote
        ? marginalFeeForTier(feeTier, selectedFeeQuote.standardMarginalFeeZats)
        : undefined
      sendAnalyticsEvent(ANALYTICS_EVENTS.SEND_SUBMITTED, {
        ...sendEventBase,
        extra: { fee_tier: feeTier, hardware: isHardwareWallet, funding_source: fundingSource }
      })

      // Hardware wallets sign via QR codes in a dedicated tab (camera access
      // and the multi-step flow don't survive in a popup)
      if (isHardwareWallet) {
        assertActiveAccountScope(activeScope)
        if (!currentWallet || !currentAccount) return
        setShowReview(false)
        const request = {
          kind: 'send' as const,
          walletId: currentWallet.id,
          accountId: currentAccount.id,
          to: effectiveToAddress,
          amount,
          fundingSource,
          maxTransfer: maxSelected && isMaxFeeMode,
          memo: effectiveMemo,
          marginalFeeZats,
          feeQuoteId: selectedFeeQuote?.id,
          feeTier
        }
        if (!isSidePanelSurface(window.location.search)) {
          await openHardwareSignTab(request)
          window.close()
          return
        }

        setIsHardwareSigning(true)
        try {
          const result = await openHardwareSignAndWait(request)
          if (result.status === 'success') {
            setResult(
              {
                type: 'zcash',
                operation: isSelfMove ? 'move' : 'send',
                step: 'submitted',
                amount: result.amount,
                fromAddress,
                toAddress: effectiveToAddress,
                txHash: result.txHash,
                accountKey: result.accountKey,
                transactionId: result.transactionId,
                showFrom: true,
                showTo: true
              },
              resultReturnPath,
              retrySend
            )
            navigate('/transaction-result', {
              replace: !isSelfMove && !resultNavigationState,
              state: resultNavigationState
            })
          } else if (result.status === 'timeout') {
            toast.error('Hardware signing timed out', 'The transaction form has been restored.')
          }
        } catch (cause) {
          toast.error('Could not open hardware signing', classifyError(cause).userMessage)
        } finally {
          setIsHardwareSigning(false)
        }
        return
      }

      assertActiveAccountScope(activeScope)
      const executionScope = captureActiveAccountScope()
      if (!executionScope || executionScope.network !== currentNetwork)
        throw new Error('Active account changed. Review this action again.')

      const pendingResult = {
        type: 'zcash',
        operation: isSelfMove ? 'move' : 'send',
        step: 'pending',
        amount,
        fromAddress,
        toAddress: paymentRecipient,
        showFrom: true,
        showTo: true,
        ...(isConfidentialMove
          ? {}
          : {
              saveRecipient: {
                chainId: getZcashChainId(currentNetwork),
                chainFamily: 'zcash' as const,
                network: currentNetwork,
                networkName: currentNetwork === 'testnet' ? 'Zcash Testnet' : 'Zcash',
                address: paymentRecipient,
                name: zns.name ?? 'Recipient',
                znsName: zns.name || undefined,
                selfTransfer: Object.values(currentAccount.addresses).includes(paymentRecipient)
              }
            })
      } as const
      const openResult = () => {
        setShowReview(false)
        navigate('/transaction-result', {
          replace: !isSelfMove && !resultNavigationState,
          state: resultNavigationState
        })
      }
      if (isSelfMove) {
        setResult(pendingResult, resultReturnPath, retrySend)
        openResult()
      }

      const result = await sendTransaction({
        to: paymentRecipient,
        amount,
        from: fromAddress,
        fromType: fundingSource,
        ...(isConfidentialMove && reviewedMoveQuote
          ? {
              txType: 'swap' as const,
              displayTo: reviewedMoveQuote.destination.recipient,
              quoteBinding: reviewedMoveQuote.quoteBinding,
              monitorParams: {
                depositAddress: reviewedMoveQuote.depositAddress,
                tokenInSymbol: 'ZEC',
                tokenOutSymbol: 'ZEC',
                amountOut: formatBaseUnitDecimalAmount(
                  reviewedMoveQuote.expectedOutputRaw,
                  ZEC_DECIMALS
                ),
                actionName: actionLabel,
                originChain: 'zcash',
                destinationChain: 'zcash'
              }
            }
          : {}),
        expectedAccountKey: executionScope.accountKey,
        memo: effectiveMemo,
        fee: reviewedFee,
        marginalFeeZats,
        feeQuoteId: selectedFeeQuote?.id,
        feeTier,
        nu8,
        onCreated: (transaction, accountKey) => {
          if (!isSelfMove || useTransactionResultStore.getState().data !== pendingResult) return
          updateStep('pending', {
            accountKey,
            transactionId: transaction.id,
            timestamp: transaction.timestamp
          })
        },
        analytics: {
          pageId: PAGE_IDS.SEND,
          fundingSource
        }
      })

      if (!isSelfMove) {
        if (!activeRef.current || getActiveAccountScopeKey() !== activeScope) return
        if (isNu8 && result.failureCode === ZCASH_FEE_QUOTE_EXPIRED) {
          refreshReviewFee()
          return
        }
        if (
          result.failureCode === ZCASH_SYNC_REQUIRED &&
          selectedEstimate.markSyncRequired(result.failureCode, syncRecovery.persistedHeight)
        ) {
          setReviewFeeRefreshed(true)
          return
        }
        setResult(
          {
            ...pendingResult,
            step: result.step === 'success' ? 'submitted' : result.step,
            accountKey: result.accountKey,
            transactionId: result.transactionId,
            timestamp: result.timestamp,
            txHash: result.txHash,
            error: result.error
          },
          resultReturnPath,
          retrySend
        )
        openResult()
        return
      }

      if (result.step === 'success') {
        updateStep(
          'submitted',
          { txHash: result.txHash, timestamp: result.timestamp },
          result.accountKey,
          result.transactionId
        )
      } else if (result.step === 'pending') {
        updateStep('pending', { error: result.error }, result.accountKey, result.transactionId)
      } else {
        if (result.transactionId) {
          updateStep('failed', { error: result.error }, result.accountKey, result.transactionId)
        } else if (useTransactionResultStore.getState().data === pendingResult) {
          updateStep('failed', { error: result.error })
        }
      }
    } catch (cause) {
      if (
        getActiveAccountScopeKey() !== activeScope ||
        useWalletStore.getState().currentNetwork !== currentNetwork
      )
        return
      toast.error(
        isSelfMove ? `Could not start ${actionLabel.toLowerCase()}` : 'Could not send ZEC',
        classifyError(cause).userMessage
      )
    } finally {
      moveQuoteSubmitting.current = null
      confirmationInFlight.current = false
      setIsConfirming(false)
    }
  }

  const networkName = currentNetwork === 'testnet' ? 'Zcash Testnet' : 'Zcash'
  const changeAmount = (value: string) => {
    if (!/^\d*\.?\d*$/.test(value)) return
    clearMaximum()
    setAmount(value)
  }
  const feeCalculating = feeRequired && !feeReady && !feeError && selectedEstimate.loading
  const privatePreviewError =
    privateRouteUnavailable && paymentRecipient && isValidAmount && !recipientFundingError
      ? NO_SWAP_ROUTE_NOTICE
      : privateQuoteError
  const actionLoading =
    active &&
    !syncBlocked &&
    (moveQuoteLoading ||
      (sendPrivately
        ? Boolean(previewKey && !privatePreviewReady && !privatePreviewError)
        : feeCalculating ||
          (maxSelected && maxTransfer.loading) ||
          (isValidAmount && resolvingRecipientName)))
  const actionDisabled =
    !active ||
    !recipientReady ||
    Boolean(recipientFundingError) ||
    moveUnavailable ||
    (isConfidentialMove && !moveQuoteReady) ||
    !isValidAmount ||
    memoUnsupported ||
    (sendPrivately ? !privatePreviewReady : !feeReady) ||
    syncBlocked ||
    (isTransparentToShieldMove && !hasEnoughTransparentBalanceToShield(shieldableBalance))
  const reviewAmount = isConfidentialMove
    ? (reviewedMoveQuote?.amountZec ?? amount)
    : !feeReady && reviewedTransfer
      ? reviewedTransfer.amount
      : amount
  const retryBalance =
    currentWalletId && currentAccountId
      ? () => void retryZcashBalanceRead(currentNetwork, currentWalletId, currentAccountId)
      : undefined
  const setRecipient = (address: string, name?: string) => {
    setToAddress(address)
    setSelectedRecipient(name ? { address, name } : null)
  }
  const setReviewOpen = (open: boolean) => {
    if (!open && (confirmationInFlight.current || isHardwareSigning)) return
    setShowReview(open)
  }
  const feeControl = {
    tier: feeTier,
    onTierChange: setFeeTier,
    feeByTier: displayedFeeByTier,
    loadingByTier: displayedFeeLoadingByTier,
    loading: displayedFeeLoading
  }
  const privatePreviewNotice = getSwapQuoteNotice(privatePreviewError)
  const moveQuoteNotice = getSwapQuoteNotice(moveQuoteError)
  const displayedBalance = isTransparentToShieldMove ? shieldableBalance : sourceBalance.available
  const reviewNotice =
    waitingNotice ??
    (transferReviewChanged && !reviewInsufficient
      ? { message: 'The amount or network fee changed. Review the updated transfer.' }
      : nativeMoveMax && feeError
        ? { message: feeErrorMessage, onRetry: retryFeeEstimate }
        : nativeMoveMax && feeCalculating
          ? null
          : isConfidentialMove && !moveReviewReady && !moveReviewStatus.acceptLabel
            ? !moveQuoteLoading && (moveQuoteNotice || moveQuoteError || moveQuote)
              ? {
                  message: moveQuoteNotice ?? moveQuoteError ?? 'Quote expired.',
                  tone: !moveQuoteError || moveQuoteNotice ? ('muted' as const) : undefined,
                  onRetry: moveQuoteError || moveQuote ? retryMoveQuote : undefined
                }
              : null
            : reviewInsufficient && amountErrorCopy
              ? { message: amountErrorCopy }
              : feeError
                ? { message: feeErrorMessage, onRetry: feeErrorRetry }
                : reviewFeeRefreshed && feeReady
                  ? {
                      message: 'Network fee refreshed. Review and confirm again.',
                      tone: 'muted' as const
                    }
                  : null)
  return {
    available: Boolean(currentAccount),
    networkName,
    leaveSend,
    funding: {
      source: fundingSource,
      options: fundingOptions,
      onSelect: handleSelectFundingSource,
      receivers: isBonsai ? receivers : null,
      selectedReceiver: fromAddress,
      onSelectReceiver: (address: string) => {
        setReceiverAddress(address)
        setAmount('')
        clearMaximum()
        setShowReview(false)
      },
      disabled: showReview || isConfirming || isHardwareSigning
    },
    recipient: {
      chainId: getZcashChainId(currentNetwork),
      address: toAddress,
      fromAddress,
      setRecipient,
      formatError: recipientFormatError,
      fundingError: recipientFundingError,
      transparentOnly: texRecipient,
      memoAllowed: !isNu8,
      zns,
      znsInput
    },
    memoField: {
      value: memo,
      byteLength: new TextEncoder().encode(memo).length,
      maxBytes: MAX_ZCASH_MEMO_BYTES,
      supported: recipientSupportsMemo,
      invalid: memoUnsupported,
      onChange: (value: string) => {
        if (new TextEncoder().encode(value).length <= MAX_ZCASH_MEMO_BYTES) setMemo(value)
      }
    },
    amountField: {
      value: amount,
      onChange: changeAmount,
      fiatValue: isSelfMove
        ? undefined
        : referencePriceUsd
          ? formatFiatAmount(
              safeBig(amount === '.' ? '0' : amount || '0')
                .times(referencePriceUsd)
                .toFixed(),
              { showSign: true }
            )
          : '—',
      invalid: balanceKnown && reviewInsufficient
    },
    amountError: balanceKnown ? amountErrorCopy : undefined,
    balance: balanceKnown ? displayedBalance : null,
    balanceError:
      !balanceKnown && balanceReadStatus === 'error' && retryBalance
        ? { message: 'ZEC balance unavailable.', onRetry: retryBalance }
        : null,
    sync: {
      progress: syncState.isSyncing && syncReadStatus === 'available' ? syncState : null
    },
    maximum: {
      selected: maxSelected,
      loading: usesNu8Transfer
        ? maxSelected && feeEstimate.loading
        : !usesBufferedMaximum && maxTransfer.loading,
      disabled:
        Boolean(recipientFundingError) ||
        !fromAddress ||
        !balanceKnown ||
        (usesNu8Transfer
          ? safeBig(sourceBalance.available).lte(0) || feeEstimate.loading
          : usesBufferedMaximum
            ? selectableAmount === null
            : isNativeMove
              ? safeBig(displayedBalance).lte(0) ||
                (nativeMaxFallback && safeBig(effectiveMaxStr).lte(0)) ||
                (exactMaximum !== null && safeBig(exactMaximum).lte(0))
              : safeBig(effectiveMaxStr).lte(0)) ||
        (isSelfMove
          ? (!isConfidentialMove && !effectiveToAddress) || moveUnavailable
          : !paymentRecipient || zns.loading),
      onClick: () => {
        selectMaximum()
        if (usesNu8Transfer) {
          setAmount('')
          feeEstimate.retry()
          return
        }
        if (usesBufferedMaximum) return
        setAmount(effectiveMaxStr)
        if (!isNativeMove || (nativeMoveMax && !nativeMaxFallback)) void maxTransfer.request()
      }
    },
    privacy:
      privateSendAvailable || sendPrivately
        ? {
            checked: sendPrivately,
            onChange: () => {
              setPrivateSendScope(sendPrivately ? null : privacyScope)
              clearMaximum()
            }
          }
        : undefined,
    depositErrors: [
      moveQuoteError ? { message: moveQuoteError, onRetry: retryMoveQuote } : null,
      moveUnavailable
        ? {
            message:
              moveUnavailableReason ?? 'This account cannot transfer ZEC from the selected balance.'
          }
        : null,
      isTransparentToShieldMove &&
      !moveUnavailable &&
      safeBig(amount || '0').gt(0) &&
      !amountErrorCopy &&
      !hasEnoughTransparentBalanceToShield(shieldableBalance)
        ? { message: MIN_SHIELDING_BALANCE_MESSAGE }
        : null,
      amountErrorCopy ? { message: amountErrorCopy } : null
    ],
    route: {
      confidential: isConfidentialMove || sendPrivately,
      feeControl: sendPrivately || isNu8 ? null : feeControl,
      fixedFee: usesNu8Transfer ? { amount: fixedFee, loading: feeEstimate.loading } : null,
      allowFeeFallback: !feeRequired,
      appFee: privateRoute?.quote.appFeeBps
        ? { sourceAmountRaw: privateRoute.amountRaw, bps: privateRoute.quote.appFeeBps }
        : isConfidentialMove && moveQuoteReady && moveQuote?.review.appFeeBps
          ? { sourceAmountRaw: moveQuote.review.amountZats, bps: moveQuote.review.appFeeBps }
          : null,
      routeCost: privateRoute
        ? getPublicPrivateSendRouteCost({
            amountInRaw: privateRoute.amountRaw,
            estimatedOutRaw: privateRoute.quote.estimatedOut,
            decimals: ZEC_DECIMALS
          })
        : null,
      time: isConfidentialMove || sendPrivately ? undefined : estimateZcashSendTime(),
      estimatedReceive: privateRoute
        ? {
            value: formatBaseUnitDecimalAmount(privateRoute.quote.estimatedOut, ZEC_DECIMALS),
            symbol: 'ZEC'
          }
        : isConfidentialMove && moveQuoteReady && moveQuote
          ? {
              value: formatBaseUnitDecimalAmount(moveQuote.review.expectedOutputRaw, ZEC_DECIMALS),
              symbol: 'ZEC'
            }
          : undefined,
      maximumError:
        !usesBufferedMaximum && maxTransfer.error && !isMaxFeeMode && !maxSelected && !feeRequired
          ? {
              message: maxTransfer.errorMessage ?? 'Could not calculate maximum amount',
              onRetry: maxTransfer.insufficientBalance
                ? undefined
                : () => void maxTransfer.request()
            }
          : null,
      feeError:
        waitingNotice ??
        (!sendPrivately && !amountErrorCopy && feeError
          ? { message: feeErrorMessage, onRetry: feeErrorRetry }
          : null),
      error:
        sendPrivately && privatePreviewError
          ? {
              message: privatePreviewNotice ?? privatePreviewError,
              tone: privatePreviewNotice ? ('muted' as const) : undefined,
              onRetry: privateRouteUnavailable ? undefined : retryPrivatePreview
            }
          : null
    },
    action: {
      label: actionLabel,
      disabled: actionDisabled,
      loading: actionLoading,
      onContinue: handleContinue
    },
    review: {
      open: active && showReview,
      onOpenChange: setReviewOpen,
      selfTransfer: isSelfMove,
      confidential: isConfidentialMove,
      amount: reviewAmount,
      amountPrefix: isSelfMove ? '' : '-',
      fiatValue: formatFiatAmount(
        safeBig(reviewAmount || '0')
          .times(zecPrice || 0)
          .times(isSelfMove ? 1 : -1)
          .toFixed(),
        { showSign: true }
      ),
      from: { accountDisplayName, fundingSource, address: fromAddress },
      to: {
        address: paymentRecipient,
        fundingSource: extendedRecipient
          ? ('bonsai' as const)
          : detectZcashAddressType(paymentRecipient),
        name:
          zns.name ||
          (selectedRecipient?.address === toAddress ? selectedRecipient.name : undefined)
      },
      memo: effectiveMemo,
      feeControl,
      fixedFee: isNu8
        ? { amount: fixedFee ?? reviewedTransfer?.fee ?? null, loading: false }
        : null,
      quote: reviewedMoveQuote,
      changes: moveReviewStatus.changes,
      error: reviewNotice,
      confirmLabel: isHardwareSigning
        ? 'Waiting for wallet...'
        : (moveReviewStatus.acceptLabel ?? (transferReviewChanged ? 'Accept changes' : 'Confirm')),
      confirmTone:
        moveReviewStatus.acceptLabel || transferReviewChanged
          ? ('warning' as const)
          : ('default' as const),
      preparing:
        showReview && !syncBlocked && (moveQuoteLoading || (!nativeMoveMax && feeCalculating)),
      confirming: isConfirming,
      confirmDisabled:
        !active ||
        isConfirming ||
        moveUnavailable ||
        (isConfidentialMove && !moveReviewReady && !moveReviewStatus.acceptLabel) ||
        reviewInsufficient ||
        !feeReady ||
        syncBlocked ||
        isHardwareSigning,
      cancelDisabled: isConfirming || isHardwareSigning,
      onCancel: () => setReviewOpen(false),
      onConfirm: moveReviewStatus.acceptLabel
        ? acceptMoveReview
        : transferReviewChanged
          ? () => {
              setReviewedTransfer({ amount, fee: selectedFeeZec, quoteKey })
              setReviewFeeRefreshed(false)
            }
          : () => void handleConfirm()
    }
  }
}

export type ZcashTransferState = ReturnType<typeof useZcashTransfer>
