import { useEffect, useMemo, useRef, useState } from 'react'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import { findAssetPrice } from '@/core/prices'
import type { TransactionGraph, TransactionId } from '@/core/transactions/domain'
import {
  fallbackTransferMaximum,
  isTransferAmountSpendable,
  selectNativeMaximumRaw
} from '@/core/transactions/transfer-maximum'
import {
  formatBaseUnitAmount,
  formatBaseUnitDecimalAmount,
  parsePositiveDisplayUnitAmount
} from '@/lib/number-format'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import type {
  SendTransferNotice,
  SendTransferViewState
} from '@/popup/components/transaction/SendTransferView'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { formatPortfolioNetworkName } from '@/popup/services/portfolio-format'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { openModal } from '@/popup/provider/ModalManager'
import {
  createNativeTransferSource,
  estimateNativeTransferMaximum
} from '@/popup/services/transfer-maximum'
import { resolvePortfolioTransferAvailability } from '@/popup/services/transfer-availability'
import { getAccountDisplayName } from '@/lib/format'
import { formatSendReviewAmounts } from '@/popup/services/send-transfer-model'
import { isWalletPopupHandoff } from '@/popup/services/wallet-signing'
import { useWalletStore } from '@/store/wallet-store'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import {
  createNearGasStationPreview,
  nearGasStationPreviewFundingAmount,
  nearGasStationReviewDraft,
  resolveContinueGasPayer,
  resolveFormGasPayerBalanceNotice,
  useGasStationFormFeeBalance,
  useGasStationPayment,
  useGasStationSupport
} from '@/popup/pages/gas-station/gas-panel'
import type { NearTransferReview } from '@/popup/services/near-wallet-client'
import { useTranslation } from '@/i18n'

interface TransferReview {
  readonly graph: TransactionGraph
  readonly review: { readonly payloadFingerprint: { readonly digestHex: string } }
}

interface TransferSubmission {
  readonly status: string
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
  readonly prepare: (
    intent: {
      assetId: string
      recipient: string
      amountRaw: string
    },
    options?: Readonly<{ stationPaysGas?: boolean }>
  ) => Promise<R>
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
  const lastNearDebit = useRef<NearTransferReview['debit'] | null>(null)
  const { asset, chain } = config.selection
  const isNative = asset.asset.kind === 'native'
  const network = useWalletStore(state => state.currentNetwork)
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const accountDisplayName =
    walletId && accountId && currentAccount
      ? getAccountDisplayName(walletId, accountId, currentAccount.name, accountDisplayNames)
      : undefined
  const priceUsd = findAssetPrice(useAssetPrices(network, isNative), asset.asset.id)?.priceUsd
  const networkName = formatPortfolioNetworkName(chain)
  const { t } = useTranslation()
  const nearGasStation = config.family === 'near'
  const gasStationSupported = useGasStationSupport({
    chainId: chain.chain.id,
    family: chain.chain.family,
    sourceDomain: 'public'
  })
  const portfolio = usePortfolioSnapshot(walletId, accountId, {
    enabled: nearGasStation,
    focusedChainId: chain.chain.id
  })
  const nativeFeeAsset =
    portfolio.model?.assets.find(
      item => item.asset.chainId === chain.chain.id && item.asset.kind === 'native'
    ) ?? (isNative ? asset : null)
  const nativeAvailableRaw = nativeFeeAsset?.balance.availableRaw ?? asset.balance.availableRaw
  const intentKey = `${chain.chain.id}:${asset.asset.id}:${recipient}:${manualAmount}`
  const gas = useGasStationPayment({
    active: nearGasStation,
    intentKey,
    chainId: chain.chain.id
  })
  const stationPaysGas = nearGasStation && gasStationSupported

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
            estimateNativeTransferMaximum({
              source: createNativeTransferSource({
                asset,
                chain,
                availableRaw: asset.balance.availableRaw,
                sender: ''
              }),
              recipient: parsedRecipient ?? '',
              ...(stationPaysGas ? { stationPaysGas: true } : {})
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
    : parsePositiveDisplayUnitAmount(manualAmount, asset.metadata.decimals)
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

  const rejectPrepared = async (value: R) => {
    pendingReview.current = null
    await config.reject(value.graph.root.id).catch(() => {})
  }
  const nearDebit = (value: R) =>
    'debit' in value ? (value as unknown as NearTransferReview).debit : null
  const reviewFeeRaw =
    review?.value.graph.root.intent?.networkFee?.amountRaw ??
    review?.value.graph.root.intent?.feeLimit?.amountRaw ??
    gas.review?.feeRaw ??
    null
  const nearFundingAmount =
    nearGasStation && lastNearDebit.current && reviewFeeRaw
      ? nearGasStationPreviewFundingAmount({
          nativeBalance: nativeAvailableRaw,
          nativePrincipal: isNative ? (amountRaw ?? '0') : '0',
          maximumNetworkFee: lastNearDebit.current.maximumFeeRaw,
          storageReserve: lastNearDebit.current.storageReserveRaw,
          attachedDeposits: lastNearDebit.current.attachedDepositsRaw
        })
      : null
  const stationFee = useGasStationFormFeeBalance({
    enabled: stationPaysGas && Boolean(nearFundingAmount ?? reviewFeeRaw) && !preparing,
    walletId,
    networkMode: network,
    chainId: chain.chain.id,
    feeAmountRaw: nearFundingAmount ?? reviewFeeRaw,
    nativeDecimals: config.feeDecimals,
    feeLoading: preparing,
    payer: gas.payer
  })
  const openNearStationReview = async (reuseCurrentReview = false) => {
    if (!amountRaw || !parsedRecipient) return
    let value: R | null = null
    try {
      const current = reuseCurrentReview ? review : null
      const debit = current ? (lastNearDebit.current ?? nearDebit(current.value)) : null
      if (current && debit) {
        lastNearDebit.current = debit
        const opened = gas.openReview(
          nearGasStationReviewDraft({
            intentKey,
            sourceAddress: config.reviewSender(current.value),
            nativeBalance: nativeAvailableRaw,
            nativePrincipal: isNative ? amountRaw : '0',
            maximumNetworkFee: debit.maximumFeeRaw,
            storageReserve: debit.storageReserveRaw,
            attachedDeposits: debit.attachedDepositsRaw,
            scope: JSON.stringify([network, walletId, accountId, chain.chain.id]),
            chainId: chain.chain.id,
            feeKey: intentKey
          })
        )
        if (!opened.ok) {
          setError({ message: opened.error })
          gas.setPayer('token')
          return
        }
        // Keep the wallet review mounted until the station review is ready so Confirm Send stays open.
        setReview(null)
        await rejectPrepared(current.value)
        return
      }
      value = await config.prepare(
        {
          assetId: asset.asset.id,
          recipient: parsedRecipient,
          amountRaw
        },
        { stationPaysGas: true }
      )
      const preparedDebit = nearDebit(value)
      if (!preparedDebit) throw new Error(config.reviewMismatchMessage)
      lastNearDebit.current = preparedDebit
      const opened = gas.openReview(
        nearGasStationReviewDraft({
          intentKey,
          sourceAddress: config.reviewSender(value),
          nativeBalance: nativeAvailableRaw,
          nativePrincipal: isNative ? amountRaw : '0',
          maximumNetworkFee: preparedDebit.maximumFeeRaw,
          storageReserve: preparedDebit.storageReserveRaw,
          attachedDeposits: preparedDebit.attachedDepositsRaw,
          scope: JSON.stringify([network, walletId, accountId, chain.chain.id]),
          chainId: chain.chain.id,
          feeKey: intentKey
        })
      )
      await config.reject(value.graph.root.id).catch(() => {})
      value = null
      if (!opened.ok) setError({ message: opened.error })
    } catch (prepareError) {
      if (value) await rejectPrepared(value)
      setError(asSendNotice(config.prepareError(prepareError, networkName, asset.metadata.symbol)))
    }
  }
  const prepareWalletReview = async () => {
    if (!amountRaw || !parsedRecipient) return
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
      lastNearDebit.current = nearGasStation ? nearDebit(value) : null
      setReview({ recipient: parsedRecipient, amountRaw, value })
      gas.dismiss()
    } catch (prepareError) {
      if (value) await rejectPrepared(value)
      setError(asSendNotice(config.prepareError(prepareError, networkName, asset.metadata.symbol)))
    }
  }
  const continueTransfer = async () => {
    if (publicBlock) return
    if (!amountWithinBalance || !amountRaw || !parsedRecipient || maximumPending) return
    if (stationPaysGas && gas.payer === 'station') {
      setPreparing(true)
      setError(null)
      try {
        await openNearStationReview()
      } finally {
        setPreparing(false)
      }
      return
    }
    setPreparing(true)
    setError(null)
    try {
      await prepareWalletReview()
    } finally {
      setPreparing(false)
    }
  }
  const closeReview = async () => {
    gas.dismiss()
    const current = review
    setReview(null)
    if (current) await rejectPrepared(current.value)
  }
  const handleReviewGasPayerChange = async (next: 'token' | 'station') => {
    if (!stationPaysGas || next === gas.payer || preparing || approving) return
    gas.setPayer(next)
    setPreparing(true)
    setError(null)
    try {
      if (next === 'station') {
        await openNearStationReview(Boolean(review))
        return
      }
      await prepareWalletReview()
    } finally {
      setPreparing(false)
    }
  }
  const approveTransfer = async () => {
    if (stationPaysGas && gas.payer === 'station' && amountRaw && parsedRecipient) {
      const sourceAddress = review ? config.reviewSender(review.value) : gas.review?.sourceAddress
      const feeLimitRaw = reviewFeeRaw
      if (!sourceAddress || !feeLimitRaw) return
      if (!gas.review) {
        await openNearStationReview(Boolean(review))
        return
      }
      if (review) {
        const current = review
        setReview(null)
        await rejectPrepared(current.value)
      }
      setApproving(true)
      setError(null)
      try {
        const result = await gas.confirm({
          feeKey: intentKey,
          describeError: cause =>
            typeof config.prepareError(cause, networkName, asset.metadata.symbol) === 'string'
              ? (config.prepareError(cause, networkName, asset.metadata.symbol) as string)
              : (
                  config.prepareError(
                    cause,
                    networkName,
                    asset.metadata.symbol
                  ) as SendTransferNotice
                ).message,
          expiresAt: Date.now() + 10 * 60_000,
          continuation: {
            kind: 'public-send',
            assetId: asset.asset.id,
            recipient: parsedRecipient,
            amountRaw,
            sourceAddress
          },
          activity: {
            kind: 'transfer',
            senderAddress: sourceAddress,
            recipientAddress: parsedRecipient,
            recipientChainId: chain.chain.id,
            assetId: asset.asset.id,
            amountRaw,
            feeAssetId: nativeFeeAsset?.asset.id ?? asset.asset.id,
            feeLimitRaw
          },
          continue: async task => {
            if (task?.result?.kind === 'public-send' && task.result.graph) {
              config.onSubmitted({
                status:
                  task.result.status === 'signed-pending-broadcast'
                    ? 'signed-pending-broadcast'
                    : 'broadcast',
                graph: task.result.graph
              } as S)
            }
          }
        })
        if (result?.error) setError({ message: result.error })
      } finally {
        setApproving(false)
      }
      return
    }
    const currentReview = review
    if (!currentReview) {
      if (!amountRaw || !parsedRecipient) return
      setApproving(true)
      setError(null)
      try {
        await prepareWalletReview()
      } finally {
        setApproving(false)
      }
      return
    }
    setApproving(true)
    setError(null)
    try {
      const submission = await config.approve(
        currentReview.value.graph.root.id,
        currentReview.value.review.payloadFingerprint.digestHex
      )
      pendingReview.current = null
      setReview(null)
      config.onSubmitted(submission)
    } catch (approvalError) {
      if (isWalletPopupHandoff(approvalError)) return
      pendingReview.current = null
      setReview(null)
      setError({ message: config.approvalError(approvalError) })
      void config.reject(currentReview.value.graph.root.id).catch(() => {})
    } finally {
      setApproving(false)
    }
  }

  const gasStationNotice =
    stationPaysGas && reviewFeeRaw && !preparing
      ? resolveFormGasPayerBalanceNotice(
          {
            gasStationSupported: true,
            nativeSymbol: config.feeSymbol,
            nativeAvailableRaw,
            feeRaw: nearFundingAmount ?? reviewFeeRaw,
            stationAvailable: stationFee.available,
            stationFreezeUsd: stationFee.freezeUsd
          },
          t
        )
      : null
  useEffect(() => {
    if (!stationPaysGas || preparing || approving || !reviewFeeRaw) return
    if (stationFee.freezeUsd === null && stationFee.available !== '0') return
    const next = resolveContinueGasPayer({
      supported: true,
      payer: gas.payer,
      nativeAvailableRaw,
      feeRaw: nearFundingAmount ?? reviewFeeRaw,
      stationAvailable: stationFee.available,
      stationFreezeUsd: stationFee.freezeUsd
    })
    if (next !== gas.payer) void handleReviewGasPayerChange(next)
  }, [
    approving,
    gas.payer,
    nativeAvailableRaw,
    nearFundingAmount,
    preparing,
    reviewFeeRaw,
    stationFee.available,
    stationFee.freezeUsd,
    stationPaysGas
  ])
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
    chainId: chain.chain.id,
    chainFamily: chain.chain.family,
    sourceDomain: 'public',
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
    decimals: asset.metadata.decimals,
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
      publicBlock !== null || !amountWithinBalance || !parsedRecipient || maximumPending,
    continueLoading: preparing || (maxSelected && maximum.loading),
    feePreviewLoading: false,
    previewFee: '—',
    previewRegistration: null,
    approving: approving || gas.fundingPhase !== null,
    fundingPhase: gas.fundingPhase,
    fundingStatus: gas.fundingStatus,
    stationReview: Boolean(gas.review && !review),
    accountDisplayName,
    privacy: config.privacy,
    error: publicBlock === null ? (error ?? maximumNotice) : { message: publicBlock },
    setInputAmount,
    setInputRecipient,
    selectRecipient,
    selectMaximum,
    continueTransfer,
    closeReview,
    approveTransfer,
    handleReviewGasPayerChange,
    ...(stationPaysGas
      ? {
          gasStation: {
            feeUsd: stationFee.displayUsd,
            preview: createNearGasStationPreview({
              walletId,
              accountId,
              networkMode: network,
              chainId: chain.chain.id,
              feePreview: {
                amountRaw: reviewFeeRaw,
                fundingAmountRaw: nearFundingAmount,
                loading: preparing
              },
              nativeDecimals: config.feeDecimals,
              payer: gas.payer,
              onPayerChange: next => void handleReviewGasPayerChange(next),
              onSelectSpeed: () => undefined
            }),
            notice: gasStationNotice
          }
        }
      : {}),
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
        : gas.review
          ? {
              recipient: parsedRecipient ?? recipient,
              sender: gas.review.sourceAddress,
              amount: amount,
              fee: formatBaseUnitAmount(gas.review.feeRaw, config.feeDecimals),
              total: null
            }
          : null
  }
}

function asSendNotice(value: string | SendTransferNotice): SendTransferNotice {
  return typeof value === 'string' ? { message: value } : value
}
