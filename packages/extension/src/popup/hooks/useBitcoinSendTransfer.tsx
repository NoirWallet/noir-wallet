import { getChainAdapter, requireAccountTransfer } from '@/services/chains'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import { findAssetPrice } from '@/core/prices'
import {
  type BitcoinTransferReview,
  type BitcoinTransferSubmission
} from '@/services/chains/bitcoin/bitcoin-wallet-client'
import { formatBaseUnitAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import { formatPortfolioNetworkName } from '@/services/portfolio/portfolio-format'
import {
  usesWalletSigning,
  resumeHardwareExternalSignature
} from '@/services/hardware/wallet-signing'
import { completeHardwareExternalSignature, handoffWalletConfirm } from '@/popup/lib/wallet-signing'
import {
  createBitcoinSendIntent,
  readBitcoinSendReview,
  getBitcoinSendApprovalError,
  getBitcoinSendPrepareError,
  isBitcoinBalanceKnown
} from '@/services/send/bitcoin-send-model'
import { openModal } from '@/popup/provider/ModalManager'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import type { SendTransferViewState } from '@/popup/components/transaction/SendTransferView'
import { DEFAULT_NETWORK_FEE_TIER, type NetworkFeeTier } from '@/core/transactions/domain'
import { fallbackTransferMaximum } from '@/core/transactions/transfer-maximum'
import { LatestAttempt } from '@/lib/async-utils'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { useTransferFeePreview } from '@/popup/hooks/useTransferFeePreview'
import { resolvePortfolioTransferAvailability } from '@/services/send/transfer-availability'
import { useBitcoinBalanceCatalog } from '@/popup/hooks/usePortfolioSnapshot'
import { BITCOIN_ADDRESS_POLICY } from '@/core/chains/bitcoin/address-policy'
import { createNativeTransferSource } from '@/services/send/transfer-maximum'
import { useWalletStore } from '@/store/wallet-store'
import type { BitcoinTransferIntent } from '@/core/chains/bitcoin/runtime-contract'

const bitcoinAdapter = getChainAdapter('bitcoin')

interface BitcoinSendAsset {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
}

interface PreparedReview {
  readonly intent: BitcoinTransferIntent
  readonly display: NonNullable<ReturnType<typeof readBitcoinSendReview>>
  readonly feeTier: NetworkFeeTier
  readonly value: BitcoinTransferReview
}

export function useBitcoinSendTransfer({
  selection,
  onSubmitted
}: {
  readonly selection: BitcoinSendAsset
  readonly onSubmitted: (submission: BitcoinTransferSubmission) => void
}) {
  const [manualAmount, setAmount] = useState('')
  const [recipient, setRecipient] = useState('')
  const [selectedRecipient, setSelectedRecipient] = useState<{
    address: string
    name: string
  } | null>(null)
  const [feeTier, setFeeTier] = useState<NetworkFeeTier>(DEFAULT_NETWORK_FEE_TIER)
  const [error, setError] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [approving, setApproving] = useState(false)
  const [updatingFee, setUpdatingFee] = useState(false)
  const [review, setReview] = useState<PreparedReview | null>(null)
  const { activeAccount } = useActiveAccountNetworks()
  const { catalog: addressCatalog } = useBitcoinBalanceCatalog(
    activeAccount?.walletId ?? null,
    activeAccount?.accountId ?? null
  )
  const pendingReview = useRef<BitcoinTransferReview | null>(null)
  const asset = selection.asset
  const chain = selection.chain
  const transaction = useCallback(
    () => requireAccountTransfer('bitcoin', chain.chain.id, activeAccount),
    [chain.chain.id, activeAccount]
  )
  const network = useWalletStore(state => state.currentNetwork)
  const priceUsd = findAssetPrice(useAssetPrices(network), asset.asset.id)?.priceUsd
  const bitcoinAddressType =
    addressCatalog?.activeAddressType ?? BITCOIN_ADDRESS_POLICY.defaultCreate.addressType
  const selectedAvailableRaw = addressCatalog?.availableRaw ?? asset.balance.availableRaw
  const balanceKnown = Boolean(
    addressCatalog && isBitcoinBalanceKnown(addressCatalog.updatedAt || asset.updatedAt)
  )

  const reviewAttempt = useRef(new LatestAttempt())
  useEffect(() => {
    const attempts = reviewAttempt.current
    return () => {
      attempts.invalidate()
      const pending = pendingReview.current
      pendingReview.current = null
      if (pending) void bitcoinAdapter.transaction.reject(pending.graph.root.id).catch(() => {})
    }
  }, [])

  const manualAmountRaw = useMemo(() => {
    try {
      return parseDisplayUnitAmount(manualAmount, asset.metadata.decimals)
    } catch {
      return null
    }
  }, [manualAmount, asset.metadata.decimals])
  const parsedRecipient = useMemo(() => {
    try {
      return bitcoinAdapter.address.validateAddress(recipient, chain.chain)
    } catch {
      return null
    }
  }, [chain.chain, recipient])
  const {
    maxSelected: sendMaximum,
    selectedAmount,
    selectedRaw,
    maximumPending,
    estimation: maximum,
    selectMaximum: captureMaximum,
    clearMaximum
  } = useMaximumSelection({
    scope: `${activeAccount?.walletId}:${activeAccount?.accountId}:${asset.asset.id}:${bitcoinAddressType}`,
    estimate: {
      decimals: asset.metadata.decimals,
      enabled:
        balanceKnown &&
        parsedRecipient !== null &&
        BigInt(selectedAvailableRaw) > 0n &&
        !preparing &&
        review === null,
      requestKey: `${activeAccount?.walletId}:${activeAccount?.accountId}:${selectedAvailableRaw}:${parsedRecipient}:${feeTier}:${bitcoinAddressType}`,
      fallback: () =>
        fallbackTransferMaximum(
          createNativeTransferSource({
            asset,
            chain,
            availableRaw: selectedAvailableRaw,
            bitcoinAddressType
          }),
          priceUsd
        ),
      estimate: () =>
        transaction().estimateMax({
          source: createNativeTransferSource({
            asset,
            chain,
            availableRaw: selectedAvailableRaw,
            bitcoinAddressType
          }),
          recipient: parsedRecipient ?? '',
          feeTier
        })
    }
  })
  const transferAvailability = resolvePortfolioTransferAvailability({
    balanceRaw: selectedAvailableRaw,
    decimals: asset.metadata.decimals,
    isNative: true,
    maximumRaw: maximum.value?.amountRaw ?? null
  })
  const availableDisplay = balanceKnown
    ? transferAvailability.display
    : chain.status === 'error'
      ? '—'
      : 'Updating…'
  const amount = sendMaximum ? (selectedAmount ?? '') : manualAmount
  const amountRaw = sendMaximum ? selectedRaw : manualAmountRaw
  const intent = createBitcoinSendIntent({
    recipient: parsedRecipient,
    amountRaw,
    sendMaximum,
    maximumPending,
    availableRaw: selectedAvailableRaw,
    maximumRaw: maximum.value?.amountRaw ?? null,
    balanceKnown
  })

  const rejectPrepared = async (value: BitcoinTransferReview) => {
    pendingReview.current = null
    await bitcoinAdapter.transaction.reject(value.graph.root.id).catch(() => {})
  }

  const estimateFee = useCallback(async () => {
    if (!intent) throw new Error('Incomplete Bitcoin transfer')
    return transaction().estimateFee(
      { ...intent, assetId: asset.asset.id },
      { feeTier, bitcoinAddressType }
    )
  }, [intent, feeTier, bitcoinAddressType, transaction, asset.asset.id])
  const feePreview = useTransferFeePreview({
    enabled: intent !== null && !sendMaximum && !preparing && review === null,
    requestKey: `${parsedRecipient ?? ''}:${amountRaw ?? ''}:${sendMaximum}:${feeTier}:${bitcoinAddressType}`,
    estimate: estimateFee
  })
  const previewFeeRaw = sendMaximum
    ? maximum.fallbackUsed
      ? null
      : maximum.value?.networkFeeRaw
    : feePreview.amountRaw
  const previewFee = previewFeeRaw ? formatBaseUnitAmount(previewFeeRaw, 8) : '—'

  const handleSelectRecipient = async () => {
    await openModal<string | undefined>({
      title: 'Select Recipient',
      showCloseButton: true,
      scroll: 'body',
      fixedHeight: true,
      body: resolve => (
        <RecipientSelector
          chainId={chain.chain.id}
          onSelect={(address, name) => {
            setRecipient(address)
            setSelectedRecipient(name ? { address, name } : null)
            resolve(address)
          }}
        />
      )
    })
  }

  const prepareReview = async (
    requested: BitcoinTransferIntent,
    tier: NetworkFeeTier,
    previous?: PreparedReview
  ) => {
    const attempts = reviewAttempt.current
    const attempt = attempts.begin()
    setError(null)
    let released = !previous
    try {
      if (previous) {
        await bitcoinAdapter.transaction.reject(previous.value.graph.root.id)
        if (!attempts.isCurrent(attempt)) return
        pendingReview.current = null
        released = true
      }
      const value = await transaction().buildTransaction(
        { ...requested, assetId: asset.asset.id },
        {
          feeTier: tier,
          bitcoinAddressType
        }
      )
      const display = readBitcoinSendReview(value.review.summary, requested)
      if (!display || !attempts.isCurrent(attempt)) {
        await bitcoinAdapter.transaction.reject(value.graph.root.id).catch(() => {})
        if (attempts.isCurrent(attempt)) {
          if (previous) throw new Error('The Bitcoin review does not match the requested transfer.')
          setReview(null)
          setError('Check the recipient and amount before continuing.')
        }
        return
      }
      pendingReview.current = value
      setFeeTier(tier)
      setReview({ intent: requested, display, feeTier: tier, value })
    } catch (cause) {
      if (attempts.isCurrent(attempt) && released) {
        setReview(null)
        setError(getBitcoinSendPrepareError(cause))
      }
      if (previous) throw cause
    } finally {
      if (attempts.isCurrent(attempt)) {
        setPreparing(false)
        setUpdatingFee(false)
      }
    }
  }

  const handleContinue = async () => {
    if (!intent || preparing) return
    setPreparing(true)
    await prepareReview(intent, feeTier)
  }

  const handleCloseReview = async () => {
    reviewAttempt.current.invalidate()
    setUpdatingFee(false)
    setReview(null)
    if (review) await rejectPrepared(review.value)
  }

  const handleReviewFeeTierChange = async (nextFeeTier: NetworkFeeTier) => {
    if (!review || updatingFee || approving || nextFeeTier === review.feeTier) return
    setUpdatingFee(true)
    await prepareReview(review.intent, nextFeeTier, review)
  }

  const handleApprove = async () => {
    if (!review || updatingFee || approving || pendingReview.current !== review.value) return
    setApproving(true)
    setError(null)
    try {
      const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
      if (await handoffWalletConfirm(hostedSigning)) {
        pendingReview.current = null
        setReview(null)
        await bitcoinAdapter.transaction.reject(review.value.graph.root.id).catch(() => {})
        return
      }
      const submission = await transaction().sendTransaction(review.value)
      pendingReview.current = null
      setReview(null)
      if (submission.status === 'external-signature-required') {
        try {
          const outcome = await completeHardwareExternalSignature({
            family: 'bitcoin',
            transactionId: submission.transactionId,
            title: 'Send',
            network: selection.chain.chain.displayName
          })
          if (outcome === 'signed') {
            onSubmitted(await resumeHardwareExternalSignature('bitcoin', submission.transactionId))
            return
          }
        } catch (handoffError) {
          await bitcoinAdapter.transaction.reject(submission.transactionId)
          throw handoffError
        }
        window.close()
        return
      }
      onSubmitted(submission)
    } catch (approveError) {
      const current = review
      pendingReview.current = null
      setReview(null)
      setError(getBitcoinSendApprovalError(approveError))
      void bitcoinAdapter.transaction.reject(current.value.graph.root.id).catch(() => {})
    } finally {
      setApproving(false)
    }
  }

  const testnet = chain.chain.network.kind === 'testnet'
  const input: Omit<SendTransferViewState, 'review'> = {
    family: 'bitcoin',
    asset: {
      assetId: asset.asset.id,
      symbol: 'BTC',
      icon: asset.metadata.iconUrl,
      nativeChain: 'bitcoin'
    },
    networkName: formatPortfolioNetworkName(chain),
    recipientPlaceholder: testnet ? 'Bitcoin testnet address' : 'Bitcoin address',
    invalidRecipientMessage: testnet
      ? 'Enter a valid Bitcoin testnet address.'
      : 'Enter a valid Bitcoin address.',
    reviewDescription:
      'Review the Bitcoin recipient, inputs, and exact network fee before sending.',
    feeSymbol: 'BTC',
    totalLabel: 'Total',
    amount,
    decimals: asset.metadata.decimals,
    recipient,
    selectedRecipient,
    recipientInvalid: Boolean(recipient && !parsedRecipient),
    availableDisplay,
    balanceKnown,
    insufficientBalance:
      balanceKnown &&
      !sendMaximum &&
      amountRaw !== null &&
      BigInt(amountRaw) > BigInt(selectedAvailableRaw),
    maxSelected: sendMaximum,
    maxDisabled:
      !balanceKnown || BigInt(selectedAvailableRaw) <= 0n || !parsedRecipient || maximum.loading,
    feePreviewLoading: feePreview.loading,
    previewFee,
    continueDisabled: !intent || maximum.loading || feePreview.loading,
    continueLoading: preparing || maximum.loading || feePreview.loading,
    approving,
    error: error === null ? null : { message: error },
    setInputAmount: value => {
      setAmount(value)
      clearMaximum()
    },
    setInputRecipient: value => {
      setRecipient(value.trim())
      setSelectedRecipient(null)
    },
    selectRecipient: handleSelectRecipient,
    selectMaximum: () => {
      setAmount('')
      captureMaximum()
    },
    continueTransfer: handleContinue,
    closeReview: handleCloseReview,
    approveTransfer: handleApprove
  }

  return {
    input,
    feeTier,
    bitcoinAddressType,
    changeFeeTier: (nextTier: NetworkFeeTier) => {
      setFeeTier(nextTier)
      clearMaximum()
    },
    review: review && { ...review.display, feeTier: review.feeTier },
    updatingFee,
    changeReviewFeeTier: handleReviewFeeTierChange
  }
}
