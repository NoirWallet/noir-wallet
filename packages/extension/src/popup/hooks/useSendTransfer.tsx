import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import { findAssetPrice } from '@/core/prices'
import type { TransactionGraph, TransactionId } from '@/core/transactions/domain'
import {
  fallbackTransferMaximum,
  isTransferAmountSpendable,
  selectNativeMaximumRaw
} from '@/core/transactions/transfer-maximum'
import { formatBaseUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import type {
  SendTransferNotice,
  SendTransferViewState
} from '@/popup/components/transaction/SendTransferView'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { formatPortfolioNetworkName } from '@/popup/services/portfolio-format'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { useTransferFeePreview } from '@/popup/hooks/useTransferFeePreview'
import { openModal } from '@/popup/provider/ModalManager'
import {
  createNativeTransferSource,
  estimateNativeTransferMaximum
} from '@/popup/services/transfer-maximum'
import { resolvePortfolioTransferAvailability } from '@/popup/services/transfer-availability'
import { formatSendReviewAmounts, parseSendAmount } from '@/popup/services/send-transfer-model'
import { isWalletPopupHandoff } from '@/popup/services/wallet-signing'
import { useWalletStore } from '@/store/wallet-store'

interface TransferReview {
  readonly graph: TransactionGraph
  readonly review: { readonly payloadFingerprint: { readonly digestHex: string } }
}

interface TransferSubmission {
  readonly graph: TransactionGraph
}

export interface SendTransferConfig<R extends TransferReview, S extends TransferSubmission> {
  readonly family: 'solana' | 'near'
  readonly selection: { readonly asset: PortfolioAssetView; readonly chain: PortfolioChainView }
  readonly initialRecipient?: string
  readonly initialAmount?: string
  readonly onSubmitted: (submission: S) => void
  readonly parseRecipient: (value: string) => string
  readonly recipientPlaceholder: string
  readonly invalidRecipientMessage: string
  readonly reviewDescription: string
  readonly reviewMismatchMessage: string
  readonly feeDecimals: number
  readonly feeSymbol: string
  readonly totalLabel: string
  readonly prepare: (intent: {
    assetId: string
    recipient: string
    amountRaw: string
  }) => Promise<R>
  readonly approve: (id: TransactionId, fingerprint: string) => Promise<S>
  readonly reject: (id: TransactionId) => Promise<TransactionGraph>
  readonly estimateFeeRaw: (
    review: R,
    chainId: string
  ) =>
    | string
    | {
        readonly amountRaw: string
        readonly details: { readonly registrationDepositRaw: string }
      }
  readonly registrationDepositRaw?: (review: R) => string | null
  readonly matchesReview: (
    review: R,
    asset: PortfolioAssetView,
    recipient: string,
    amountRaw: string
  ) => boolean
  readonly reviewSender: (review: R) => string
  readonly prepareError: (
    error: unknown,
    networkName: string,
    symbol: string
  ) => string | SendTransferNotice
  readonly approvalError: (error: unknown) => string
  readonly blockPublicPrepare?: (input: {
    readonly recipient: string
    readonly amountRaw: string
  }) => string | null
  readonly onDraftChange?: (draft: { readonly recipient: string; readonly amount: string }) => void
  readonly onSelectAsset?: (draft: { readonly recipient: string; readonly amount: string }) => void
  readonly privacy?: { readonly checked: boolean; readonly onChange: () => void }
  readonly recipientSelection?: {
    readonly sendingAddress?: string
    readonly disablePrivateExecutionAddresses?: boolean
    readonly recipientExecutionMode?: 'main' | 'private'
  }
  readonly estimateNativeMaximum?: (input: { readonly recipient: string }) => Promise<{
    readonly amountRaw: string
    readonly networkFeeRaw: string
    readonly networkFeeSymbol: string
    readonly networkFeeDecimals: number
  }>
}

export function useSendTransfer<R extends TransferReview, S extends TransferSubmission>(
  config: SendTransferConfig<R, S>
): SendTransferViewState {
  const [manualAmount, setAmount] = useState(config.initialAmount ?? '')
  const [recipient, setRecipient] = useState(config.initialRecipient ?? '')
  const [selectedRecipient, setSelectedRecipient] = useState<{
    address: string
    name: string
  } | null>(null)
  const [error, setError] = useState<SendTransferNotice | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [approving, setApproving] = useState(false)
  const [review, setReview] = useState<{ recipient: string; amountRaw: string; value: R } | null>(
    null
  )
  const pendingReview = useRef<R | null>(null)
  const { asset, chain } = config.selection
  const isNative = asset.asset.kind === 'native'
  const network = useWalletStore(state => state.currentNetwork)
  const priceUsd = findAssetPrice(useAssetPrices(network, isNative), asset.asset.id)?.priceUsd
  const networkName = formatPortfolioNetworkName(chain)

  const reject = config.reject
  useEffect(
    () => () => {
      const pending = pendingReview.current
      if (pending) void reject(pending.graph.root.id).catch(() => {})
    },
    [reject]
  )

  const parsedRecipient = useMemo(() => {
    try {
      return config.parseRecipient(recipient)
    } catch {
      return null
    }
  }, [recipient, config.parseRecipient])
  const {
    maxSelected,
    selectableAmount,
    selectedAmount,
    selectedRaw,
    maximumPending,
    estimation: maximum,
    selectMaximum: captureMaximum,
    clearMaximum
  } = useMaximumSelection({
    scope: `${chain.chain.id}:${asset.asset.id}`,
    reserve: isNative
      ? undefined
      : {
          availableRaw: asset.balance.availableRaw,
          decimals: asset.metadata.decimals,
          payFeeFromAsset: false
        },
    estimate: isNative
      ? {
          decimals: asset.metadata.decimals,
          enabled:
            parsedRecipient !== null &&
            BigInt(asset.balance.availableRaw) > 0n &&
            review === null &&
            !preparing,
          requestKey: `${asset.asset.id}:${asset.balance.availableRaw}:${parsedRecipient}`,
          fallback:
            config.family === 'near'
              ? undefined
              : () =>
                  fallbackTransferMaximum(
                    createNativeTransferSource({
                      asset,
                      chain,
                      availableRaw: asset.balance.availableRaw,
                      sender: ''
                    }),
                    priceUsd
                  ),
          estimate: () =>
            config.estimateNativeMaximum
              ? config.estimateNativeMaximum({ recipient: parsedRecipient ?? '' })
              : estimateNativeTransferMaximum({
                  source: createNativeTransferSource({
                    asset,
                    chain,
                    availableRaw: asset.balance.availableRaw,
                    sender: ''
                  }),
                  recipient: parsedRecipient ?? ''
                })
        }
      : undefined
  })
  const nativeMaximumRaw = isNative ? selectNativeMaximumRaw(maximum.value?.amountRaw) : null
  const availability = resolvePortfolioTransferAvailability({
    balanceRaw: asset.balance.availableRaw,
    decimals: asset.metadata.decimals,
    isNative,
    maximumRaw: isNative ? nativeMaximumRaw : (maximum.value?.amountRaw ?? null)
  })
  const amount = maxSelected
    ? isNative
      ? nativeMaximumRaw === null
        ? ''
        : formatBaseUnitDecimalAmount(nativeMaximumRaw, asset.metadata.decimals)
      : (selectedAmount ?? '')
    : manualAmount
  const amountRaw = maxSelected
    ? isNative
      ? nativeMaximumRaw
      : selectedRaw
    : parseSendAmount(manualAmount, asset.metadata.decimals)
  const maximumNotice =
    isNative &&
    maxSelected &&
    !maximum.loading &&
    nativeMaximumRaw === null &&
    maximum.error != null
      ? asSendNotice(config.prepareError(maximum.error, networkName, asset.metadata.symbol))
      : null
  const amountWithinBalance = isTransferAmountSpendable(amountRaw, availability.amountRaw)
  const publicBlock =
    parsedRecipient && amountRaw
      ? (config.blockPublicPrepare?.({ recipient: parsedRecipient, amountRaw }) ?? null)
      : null

  const setInputAmount = (value: string) => {
    if (!/^\d*\.?\d*$/.test(value)) return
    clearMaximum()
    setAmount(value)
  }
  const setInputRecipient = (value: string) => {
    clearMaximum()
    setRecipient(value.trim())
    setSelectedRecipient(null)
  }
  const selectRecipient = async () => {
    await openModal<string | undefined>({
      title: 'Select Recipient',
      showCloseButton: true,
      scroll: 'body',
      fixedHeight: true,
      body: resolve => (
        <RecipientSelector
          chainId={chain.chain.id}
          sendingAddress={config.recipientSelection?.sendingAddress}
          disablePrivateExecutionAddresses={
            config.recipientSelection?.disablePrivateExecutionAddresses
          }
          recipientExecutionMode={config.recipientSelection?.recipientExecutionMode}
          onSelect={(address, name) => {
            clearMaximum()
            setRecipient(address)
            setSelectedRecipient(name ? { address, name } : null)
            resolve(address)
          }}
        />
      )
    })
  }
  const selectMaximum = () => {
    if (isNative) setError(null)
    setAmount('')
    captureMaximum()
  }

  const onDraftChange = config.onDraftChange
  useEffect(() => {
    onDraftChange?.({ recipient, amount })
  }, [amount, onDraftChange, recipient])

  const estimateFee = useCallback(async () => {
    if (publicBlock) throw new Error(publicBlock)
    if (!amountWithinBalance || !amountRaw || !parsedRecipient) {
      throw new Error(`Incomplete ${config.feeSymbol} transfer`)
    }
    let value: R | null = null
    try {
      value = await config.prepare({
        assetId: asset.asset.id,
        recipient: parsedRecipient,
        amountRaw
      })
      return config.estimateFeeRaw(value, chain.chain.id)
    } finally {
      if (value) await config.reject(value.graph.root.id).catch(() => {})
    }
  }, [
    amountRaw,
    amountWithinBalance,
    asset.asset.id,
    chain.chain.id,
    config,
    parsedRecipient,
    publicBlock
  ])
  const feePreview = useTransferFeePreview<{ readonly registrationDepositRaw: string }>({
    enabled:
      publicBlock === null &&
      amountWithinBalance &&
      parsedRecipient !== null &&
      !preparing &&
      !maximum.loading &&
      review === null,
    requestKey: `${asset.asset.id}:${parsedRecipient ?? ''}:${amountRaw ?? ''}`,
    estimate: estimateFee
  })

  const rejectPrepared = async (value: R) => {
    pendingReview.current = null
    await config.reject(value.graph.root.id).catch(() => {})
  }
  const continueTransfer = async () => {
    if (publicBlock) return
    if (!amountWithinBalance || !amountRaw || !parsedRecipient || maximumPending) return
    setPreparing(true)
    setError(null)
    let value: R | null = null
    try {
      value = await config.prepare({
        assetId: asset.asset.id,
        recipient: parsedRecipient,
        amountRaw
      })
      if (!config.matchesReview(value, asset, parsedRecipient, amountRaw)) {
        await rejectPrepared(value)
        setError({ message: config.reviewMismatchMessage })
        return
      }
      pendingReview.current = value
      setReview({ recipient: parsedRecipient, amountRaw, value })
    } catch (prepareError) {
      if (value) await rejectPrepared(value)
      setError(asSendNotice(config.prepareError(prepareError, networkName, asset.metadata.symbol)))
    } finally {
      setPreparing(false)
    }
  }
  const closeReview = async () => {
    const current = review
    setReview(null)
    if (current) await rejectPrepared(current.value)
  }
  const approveTransfer = async () => {
    if (!review) return
    setApproving(true)
    setError(null)
    try {
      const submission = await config.approve(
        review.value.graph.root.id,
        review.value.review.payloadFingerprint.digestHex
      )
      pendingReview.current = null
      setReview(null)
      config.onSubmitted(submission)
    } catch (approvalError) {
      if (isWalletPopupHandoff(approvalError)) return
      const current = review
      pendingReview.current = null
      setReview(null)
      setError({ message: config.approvalError(approvalError) })
      void config.reject(current.value.graph.root.id).catch(() => {})
    } finally {
      setApproving(false)
    }
  }

  const registrationRaw = review ? (config.registrationDepositRaw?.(review.value) ?? null) : null
  const reviewAmounts = review
    ? formatSendReviewAmounts(
        review.amountRaw,
        review.value.graph.root.intent?.networkFee?.amountRaw ??
          review.value.graph.root.intent?.feeLimit?.amountRaw ??
          '0',
        asset.metadata.decimals,
        config.feeDecimals,
        asset.asset.kind === 'native'
      )
    : null

  return {
    family: config.family,
    asset: {
      assetId: asset.asset.id,
      symbol: asset.metadata.symbol,
      icon: asset.metadata.iconUrl,
      nativeChain: asset.asset.kind === 'native' ? config.family : undefined,
      blockchain: asset.asset.kind === 'token' ? config.family : undefined,
      onSelectAsset: config.onSelectAsset
        ? () => config.onSelectAsset?.({ recipient, amount: maxSelected ? '' : amount })
        : undefined
    },
    networkName,
    recipientPlaceholder: config.recipientPlaceholder,
    invalidRecipientMessage: config.invalidRecipientMessage,
    reviewDescription: config.reviewDescription,
    feeSymbol: config.feeSymbol,
    totalLabel: config.totalLabel,
    amount,
    recipient,
    selectedRecipient,
    recipientInvalid: Boolean(recipient && !parsedRecipient),
    insufficientBalance: amountRaw !== null && !amountWithinBalance,
    availableDisplay: selectableAmount ?? availability.display,
    maxSelected,
    maxDisabled: isNative
      ? BigInt(asset.balance.availableRaw) <= 0n || !parsedRecipient || maximum.loading
      : selectableAmount === null,
    continueDisabled:
      publicBlock !== null ||
      !amountWithinBalance ||
      !parsedRecipient ||
      maximumPending ||
      feePreview.loading,
    continueLoading: preparing || (maxSelected && maximum.loading) || feePreview.loading,
    feePreviewLoading: feePreview.loading,
    previewFee: feePreview.amountRaw
      ? formatBaseUnitAmount(feePreview.amountRaw, config.feeDecimals)
      : '—',
    previewRegistration: feePreview.details?.registrationDepositRaw
      ? formatBaseUnitAmount(feePreview.details.registrationDepositRaw, config.feeDecimals)
      : null,
    approving,
    privacy: config.privacy,
    error: publicBlock === null ? (error ?? maximumNotice) : { message: publicBlock },
    review:
      review && reviewAmounts
        ? {
            recipient: review.recipient,
            sender: config.reviewSender(review.value),
            registration: registrationRaw
              ? formatBaseUnitAmount(registrationRaw, config.feeDecimals)
              : null,
            ...reviewAmounts
          }
        : null,
    setInputAmount,
    setInputRecipient,
    selectRecipient,
    selectMaximum,
    continueTransfer,
    closeReview,
    approveTransfer
  }
}

function asSendNotice(value: string | SendTransferNotice): SendTransferNotice {
  return typeof value === 'string' ? { message: value } : value
}
