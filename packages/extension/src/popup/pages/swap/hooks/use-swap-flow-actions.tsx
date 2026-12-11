import { useCallback, useRef } from 'react'
import { Icon } from '@iconify/react'
import { useNavigate } from '../../../provider/Router'
import { openModal } from '../../../provider/ModalManager'
import { useWalletStore } from '@/store/wallet-store'
import { getInitialProductChainDefinitions } from '@/core/chains/registry'
import { formatSortAddress } from '@/lib/format'
import {
  FundingSourceSelector,
  fundingSourceSheetClassName
} from '../../../components/zcash/FundingSourceSelector'
import { RecipientSelector } from '../../../components/transaction/RecipientSelector'
import { getActiveAccountScopeKey } from '@/popup/lib/active-account-scope'
import {
  getFundingSourceOptions,
  getFundingSourceUnavailableReason
} from '@/core/wallet/funding-source'
import type { FundingSource } from '@/types/wallet'
import { AccountAddressSelectorButton } from '../../../components/account/ExecutionAccountSelector'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { type QuoteDepositExecutionMode } from '@/popup/pages/swap/model/quote-deposit-transfer-client'
import { rheaSwapClient } from '@/popup/pages/swap/client/rhea-swap-client'
import { getRheaSwapQuoteFailure } from '@/popup/pages/swap/client/rhea/errors'
import {
  isRheaSwapQuoteFresh,
  isValidSwapZcashRecipient,
  resolveSwapRecipientChainId,
  resolveManagedSwapRecipient
} from '@/popup/pages/swap/model/page-model'

import { readSwapInput, readSwapPageRefs, setSwapPageState } from '../swap-page-store'

export function useSwapFlowActions(exclusive: Record<string, any>) {
  const { goBack, navigate } = useNavigate()
  const input = readSwapInput(exclusive)
  const {
    ordinarySwapRequested,
    privateSwapRequested,
    isZecDestination,
    hasManagedZcashDestination,
    currentAccount,
    walletDestinationTarget,
    destinationPrivateExecutionAddress,
    setUseCustomRecipient,
    crossChainSendRequested,
    privateTransferRequested,
    swap,
    setDestinationMode,
    setZecRecipientSelection,
    walletSourcesScope,
    currentNetwork,
    executionSourceMode,
    quoteResult,
    liveQuoteRequest,
    liveQuoteKey,
    feeConfirmationInFlight,
    setRefreshedNativeFeeScope,
    setCombinedApprovalNetwork,
    setBackgroundCombinedProgress,
    resetQuoteReview,
    setApprovalReviewScope,
    discardPreparedQuoteTransfer,
    privateBalanceTransferRequested,
    publicPrivacySendRoute,
    requestedSourceAssetId,
    effectiveWalletId,
    effectiveAccountId,
    maxSelected,
    sourceMode,
    privateWalletOwnedSource,
    setSourceMode,
    setDestinationModeSelection,
    destinationMode,
    supportsPrivateDestination,
    viewStep,
    storeBalance,
    currentWallet,
    fundingSource,
    setFundingSource,
    isPrivateFunding,
    walletSourceQuoteTarget,
    sourcePrivateExecutionAddress,
    walletActionMode,
    setSourceSelectorOpen,
    publicPrivacySendRequested,
    crossChainSend
  } = input
  const {
    combinedSwapConsent,
    lastRequestedQuoteKey,
    quoteRequestSequence,
    reviewAfterQuoteRefresh
  } = readSwapPageRefs()
  const handleRecipientAddressChange = useCallback(
    (value: string) => {
      if (ordinarySwapRequested || privateSwapRequested) return
      const address = value.trim()
      reviewAfterQuoteRefresh.current = null
      const managed = resolveManagedSwapRecipient({
        address,
        zcashAddresses:
          isZecDestination && hasManagedZcashDestination ? currentAccount?.addresses : undefined,
        walletAddress: !isZecDestination ? walletDestinationTarget?.address : undefined,
        privateAddress: !isZecDestination ? destinationPrivateExecutionAddress : undefined,
        isEvm: walletDestinationTarget?.kind === 'evm'
      })
      setUseCustomRecipient(crossChainSendRequested || privateTransferRequested || managed === null)
      if (managed === 'shielded' || managed === 'transparent') {
        swap.setAddressType(managed)
      } else if (managed === 'main' || managed === 'private') {
        setDestinationMode(managed)
      }
      if (isZecDestination) {
        setZecRecipientSelection({ scope: walletSourcesScope, address })
      } else {
        swap.setRecipientAddress(address)
      }
    },
    [
      currentAccount,
      crossChainSendRequested,
      destinationPrivateExecutionAddress,
      hasManagedZcashDestination,
      isZecDestination,
      ordinarySwapRequested,
      privateTransferRequested,
      privateSwapRequested,
      setDestinationMode,
      swap,
      walletDestinationTarget,
      walletSourcesScope
    ]
  )

  const recipientChainId = resolveSwapRecipientChainId(swap.tokenOut, currentNetwork)

  const recipientNetworkSupported = Boolean(
    recipientChainId &&
    getInitialProductChainDefinitions(currentNetwork).some(chain => chain.id === recipientChainId)
  )

  const recipientContext = JSON.stringify([walletSourcesScope, swap.tokenOut?.assetId])

  const activeRecipientContext = useRef(recipientContext)

  activeRecipientContext.current = recipientContext

  const handleSelectRecipient = useCallback(async () => {
    if (!walletSourcesScope || !recipientChainId || ordinarySwapRequested || privateSwapRequested)
      return
    const context = recipientContext
    await openModal({
      title: 'Select Recipient',
      showCloseButton: true,
      scroll: 'body',
      fixedHeight: true,
      body: (_resolve, close) => (
        <RecipientSelector
          chainId={recipientChainId}
          includeCurrentAccount
          includeUnavailableAccounts
          recipientExecutionMode={crossChainSendRequested ? executionSourceMode : undefined}
          onSelect={address => {
            if (
              activeRecipientContext.current !== context ||
              (isZecDestination && !isValidSwapZcashRecipient(address, currentNetwork))
            )
              return
            handleRecipientAddressChange(address)
            close()
          }}
        />
      )
    })
  }, [
    crossChainSendRequested,
    executionSourceMode,
    currentNetwork,
    handleRecipientAddressChange,
    isZecDestination,
    recipientChainId,
    ordinarySwapRequested,
    recipientContext,
    privateSwapRequested,
    walletSourcesScope
  ])

  const invalidateQuoteForSettings = () => {
    reviewAfterQuoteRefresh.current = null
    quoteRequestSequence.current += 1
    setSwapPageState({
      quoteResult: null,
      rheaReview: null,
      liveQuoteKey: null,
      quoteReceivedAt: null
    })
    swap.setAmountOut('')
    swap.setDepositAddress('')
  }

  const handleSelectProviderRoute = async (routeIndex: number) => {
    if (
      !ordinarySwapRequested ||
      !quoteResult ||
      !swap.tokenOut ||
      !liveQuoteRequest ||
      liveQuoteKey !== liveQuoteRequest.key ||
      !isRheaSwapQuoteFresh(quoteResult)
    )
      return
    const tokenOut = swap.tokenOut
    const sequence = ++quoteRequestSequence.current
    swap.setIsQuoting(true)
    swap.setQuoteError(null)
    try {
      const selected = await rheaSwapClient.selectRoute(quoteResult.quoteHandle, routeIndex)
      if (sequence !== quoteRequestSequence.current) {
        void rheaSwapClient.discard(selected.quoteHandle).catch(() => {})
        return
      }
      setSwapPageState({ quoteResult: selected, quoteReceivedAt: selected.receivedAt })
      swap.setAmountOut(formatBaseUnitDecimalAmount(selected.estimatedOut, tokenOut.decimals))
    } catch (error) {
      if (sequence === quoteRequestSequence.current) {
        setSwapPageState({ quoteResult: null, liveQuoteKey: null, quoteReceivedAt: null })
        swap.setAmountOut('')
        const quoteFailure = getRheaSwapQuoteFailure(error)
        setSwapPageState({ quoteRetryable: quoteFailure.retryable })
        swap.setQuoteError(quoteFailure.message)
      }
    } finally {
      if (sequence === quoteRequestSequence.current) swap.setIsQuoting(false)
    }
  }

  const handleRefreshProviderRoutes = () => {
    quoteRequestSequence.current += 1
    reviewAfterQuoteRefresh.current = null
    lastRequestedQuoteKey.current = null
    setSwapPageState({ quoteResult: null, liveQuoteKey: null, quoteReceivedAt: null })
    swap.setAmountOut('')
    swap.setDepositAddress('')
    setSwapPageState(state => ({ quoteRefreshTick: state.quoteRefreshTick + 1 }))
  }

  const handleReturnToInput = useCallback(() => {
    if (feeConfirmationInFlight.current) return
    setRefreshedNativeFeeScope(null)
    combinedSwapConsent.current = null
    setCombinedApprovalNetwork(null)
    setBackgroundCombinedProgress(null)
    setSwapPageState({ customReviewFee: null })
    quoteRequestSequence.current += 1
    resetQuoteReview()
    reviewAfterQuoteRefresh.current = null
    setApprovalReviewScope(null)
    setSwapPageState({ isPrivateFundingSubmitting: false })
    void discardPreparedQuoteTransfer()
    if (privateBalanceTransferRequested) {
      goBack()
      return
    }
    setSwapPageState({ viewStep: 'input' })
  }, [discardPreparedQuoteTransfer, goBack, privateBalanceTransferRequested, resetQuoteReview])

  const returnFromPublicPrivacySend = () => {
    quoteRequestSequence.current += 1
    reviewAfterQuoteRefresh.current = null
    void discardPreparedQuoteTransfer()
    if (!publicPrivacySendRoute || !requestedSourceAssetId) {
      navigate('/send', { replace: true })
      return
    }
    const query = new URLSearchParams({
      assetId: requestedSourceAssetId,
      sourceMode: 'main',
      recipient: publicPrivacySendRoute.recipient,
      amount: swap.amountIn || publicPrivacySendRoute.amount,
      sendPrivately: '1',
      sourceWalletId: effectiveWalletId ?? '',
      sourceAccountId: effectiveAccountId ?? '',
      sourceNetwork: currentNetwork
    })
    if (maxSelected) query.set('maximum', '1')
    if (swap.isZecSource) {
      query.set('provider', 'zcash-shield')
      query.set('from', 'transparent')
    }
    navigate(`/send?${query.toString()}`, { replace: true })
  }

  const handleSourceModeChange = (mode: QuoteDepositExecutionMode, force = false) => {
    if (
      (!force && mode === sourceMode) ||
      (mode === 'private' && !ordinarySwapRequested && !privateWalletOwnedSource)
    )
      return
    quoteRequestSequence.current += 1
    reviewAfterQuoteRefresh.current = null
    void discardPreparedQuoteTransfer()
    setSwapPageState({
      quoteResult: null,
      rheaReview: null,
      liveQuoteKey: null,
      quoteReceivedAt: null
    })
    lastRequestedQuoteKey.current = null
    swap.setAmountOut('')
    swap.setDepositAddress('')
    swap.setQuoteError(null)
    swap.setIsQuoting(false)
    setSourceMode(mode)
    if (mode === 'private' && !ordinarySwapRequested && walletSourcesScope)
      setDestinationModeSelection({ scope: walletSourcesScope, mode: 'private' })
    setSwapPageState({ maxSelected: false })
    swap.updateAmountIn('')
  }

  const handleDestinationModeChange = (mode: QuoteDepositExecutionMode) => {
    if (!privateSwapRequested || mode === destinationMode) return
    if (mode === 'private' && (!swap.tokenOut || !supportsPrivateDestination(swap.tokenOut))) return
    quoteRequestSequence.current += 1
    reviewAfterQuoteRefresh.current = null
    void discardPreparedQuoteTransfer()
    setSwapPageState({
      quoteResult: null,
      rheaReview: null,
      liveQuoteKey: null,
      quoteReceivedAt: null
    })
    lastRequestedQuoteKey.current = null
    swap.setAmountOut('')
    swap.setDepositAddress('')
    swap.setQuoteError(null)
    swap.setIsQuoting(false)
    setDestinationMode(mode)
  }

  const sourceAccountAction =
    viewStep === 'input' && swap.isZecSource && !ordinarySwapRequested ? (
      <button
        type="button"
        aria-label="Select funding source"
        aria-haspopup="dialog"
        className="flex min-w-0 items-center gap-1.5 text-xs text-muted hover:text-foreground"
        onClick={() => {
          if (!currentAccount) return
          const scope = getActiveAccountScopeKey()
          void openModal<FundingSource>({
            title: 'Funding source',
            className: fundingSourceSheetClassName,
            body: resolve => (
              <FundingSourceSelector
                options={getFundingSourceOptions(
                  storeBalance,
                  currentAccount.addresses,
                  currentWallet?.keySource
                )}
                selectedType={fundingSource}
                onSelect={source => {
                  if (scope !== getActiveAccountScopeKey()) return
                  if (
                    getFundingSourceUnavailableReason(
                      useWalletStore.getState().getCurrentWallet()?.keySource,
                      source
                    )
                  )
                    return
                  if (source !== fundingSource) {
                    quoteRequestSequence.current += 1
                    void discardPreparedQuoteTransfer()
                    setFundingSource(source)
                    setSwapPageState({
                      quoteResult: null,
                      liveQuoteKey: null,
                      quoteReceivedAt: null
                    })
                    lastRequestedQuoteKey.current = null
                    reviewAfterQuoteRefresh.current = null
                    setSwapPageState({ maxSelected: false })
                    swap.updateAmountIn('')
                    swap.setDepositAddress('')
                    swap.setQuoteError(null)
                    swap.setIsQuoting(false)
                  }
                  resolve(source)
                }}
              />
            )
          })
        }}
      >
        <span className="truncate" title={currentAccount?.addresses[fundingSource]}>
          {formatSortAddress(currentAccount?.addresses[fundingSource] ?? '')}
        </span>
        <span
          className={
            fundingSource === 'shielded'
              ? 'shrink-0 rounded-full bg-success/10 px-1.5 py-0.5 text-[10px] text-success'
              : 'shrink-0 rounded-full bg-white/7 px-1.5 py-0.5 text-[10px] text-muted'
          }
        >
          {fundingSource === 'shielded' ? 'Shield' : 'Transparent'}
        </span>
        <Icon icon="lucide:chevron-down" width={12} className="shrink-0" />
      </button>
    ) : viewStep === 'input' &&
      !isPrivateFunding &&
      !privateTransferRequested &&
      walletSourceQuoteTarget?.kind === 'evm' ? (
      <AccountAddressSelectorButton
        mode={sourceMode}
        showModeBadge
        className="text-xs text-muted"
        address={
          sourceMode === 'private' ? sourcePrivateExecutionAddress : walletSourceQuoteTarget.address
        }
        ariaLabel={`Choose source account, current ${sourceMode}`}
        disabled={walletActionMode.loading}
        onClick={() => setSourceSelectorOpen(true)}
      />
    ) : undefined

  const getHeaderProps = () => {
    switch (viewStep) {
      case 'review':
        return {
          showBack: true,
          onBack: publicPrivacySendRequested ? returnFromPublicPrivacySend : handleReturnToInput
        }
      default:
        return {
          showBack: true,
          ...(publicPrivacySendRequested
            ? { onBack: returnFromPublicPrivacySend }
            : crossChainSend
              ? { onBack: crossChainSend.onBack }
              : {})
        }
    }
  }
  return {
    handleRecipientAddressChange,
    recipientChainId,
    recipientNetworkSupported,
    handleSelectRecipient,
    invalidateQuoteForSettings,
    handleSelectProviderRoute,
    handleRefreshProviderRoutes,
    handleReturnToInput,
    returnFromPublicPrivacySend,
    handleSourceModeChange,
    handleDestinationModeChange,
    sourceAccountAction,
    getHeaderProps
  }
}
