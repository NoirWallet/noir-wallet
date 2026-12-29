import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { TransferIntent } from '@/core/chains/contracts/transaction'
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
import { formatPortfolioNetworkName } from '@/services/portfolio/portfolio-format'
import { useMaximumSelection } from '@/popup/hooks/useMaximumSelection'
import { useTransferFeePreview } from '@/popup/hooks/useTransferFeePreview'
import { openModal } from '@/popup/provider/ModalManager'
import {
  createNativeTransferSource,
  type TransferMaximum,
  type TransferMaximumInput
} from '@/services/send/transfer-maximum'
import { resolvePortfolioTransferAvailability } from '@/services/send/transfer-availability'
import { getFundedTransfer } from '@/services/gas-station/funding-client'
import { formatSendReviewAmounts } from '@/services/send/send-transfer-model'
import {
  buildPublicSendGasSubmission,
  nearGasStationReviewDraft
} from '@/services/gas-station/review'
import { useSendReview } from './useSendReview'
import { getAccountDisplayName } from '@/lib/format'
import { useWalletStore } from '@/store/wallet-store'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { nearGasStationPreviewFundingAmount } from '@/services/gas-station/requirement'
import {
  createNearGasStationPreview,
  resolveGasPayerBalanceNotice,
  useGasStationFormFeeBalance,
  useGasStationPayment,
  useGasStationSupport
} from '@/popup/pages/gas-station/gas-panel'
import type { NearTransferReview } from '@/services/chains/near/near-wallet-client'
import { useTranslation } from '@/i18n'

import type { TransferReview, TransferSubmission } from '@/services/chains/wallet-runtime-client'

export interface SendTransferConfig<R extends TransferReview> {
  readonly family: SendTransferViewState['family']
  readonly nativeChain?: SendTransferViewState['asset']['nativeChain']
  readonly gasStation?: {
    readonly prepare: (intent: TransferIntent) => Promise<R>
    readonly estimateFee: (intent: TransferIntent) => Promise<{
      fee: string | { amountRaw: string; details: { registrationDepositRaw: string } }
      debit: NearTransferReview['debit']
    }>
    readonly debit: (review: R) => NearTransferReview['debit']
  }
  readonly allowMaximumFallback?: boolean
  readonly selection: { readonly asset: PortfolioAssetView; readonly chain: PortfolioChainView }
  readonly initialRecipient?: string
  readonly initialAmount?: string
  readonly onSubmitted: (submission: TransferSubmission) => void
  readonly parseRecipient: (value: string) => string
  readonly recipientPlaceholder: string
  readonly invalidRecipientMessage: string
  readonly reviewDescription: string
  readonly reviewMismatchMessage: string
  readonly feeDecimals: number
  readonly feeSymbol: string
  readonly totalLabel: string
  readonly hostedSigning: boolean
  readonly transaction: () => {
    buildTransaction(intent: TransferIntent): Promise<R>
    estimateMax(input: TransferMaximumInput): Promise<TransferMaximum>
    estimateFee(intent: TransferIntent): Promise<{
      fee: string | { amountRaw: string; details: { registrationDepositRaw: string } }
    }>
    sendTransaction(review: R): Promise<TransferSubmission>
  }
  readonly reject: (id: TransactionId) => Promise<TransactionGraph>
  readonly registrationDepositRaw?: (review: R) => string | null
  readonly matchesReview: (
    review: R,
    asset: PortfolioAssetView,
    recipient: string,
    amountRaw: string
  ) => boolean
  readonly reviewSender: (review: R) => string
  readonly reviewFee: (review: R) => { readonly amountRaw: string } | undefined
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

export function useSendTransfer<R extends TransferReview>(
  config: SendTransferConfig<R>
): SendTransferViewState {
  const [manualAmount, setAmount] = useState(config.initialAmount ?? '')
  const [recipient, setRecipient] = useState(config.initialRecipient ?? '')
  const [selectedRecipient, setSelectedRecipient] = useState<{
    address: string
    name: string
  } | null>(null)
  const [error, setError] = useState<SendTransferNotice | null>(null)
  const lastNearDebit = useRef<NearTransferReview['debit'] | null>(null)
  const { asset, chain } = config.selection
  const isNative = asset.asset.kind === 'native'
  const network = useWalletStore(state => state.currentNetwork)
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const {
    review,
    preparing,
    approving,
    setApproving,
    beginPreparation,
    discard,
    closeReview: releaseReview,
    approve
  } = useSendReview<{
    recipient: string
    amountRaw: string
    value: R
  }>(config.reject, `${network}:${walletId}:${accountId}:${asset.asset.id}`)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const accountDisplayName =
    walletId && accountId && currentAccount
      ? getAccountDisplayName(walletId, accountId, currentAccount.name, accountDisplayNames)
      : undefined
  const priceUsd = findAssetPrice(useAssetPrices(network, isNative), asset.asset.id)?.priceUsd
  const networkName = formatPortfolioNetworkName(chain)
  const { t } = useTranslation()
  const nearGasStation = Boolean(config.gasStation)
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
          fallback: !config.allowMaximumFallback
            ? undefined
            : () =>
                fallbackTransferMaximum(
                  createNativeTransferSource({
                    asset,
                    chain,
                    availableRaw: asset.balance.availableRaw
                  }),
                  priceUsd
                ),
          estimate: () =>
            config.transaction().estimateMax({
              source: createNativeTransferSource({
                asset,
                chain,
                availableRaw: asset.balance.availableRaw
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

  const estimateFee = useCallback(async () => {
    if (publicBlock) throw new Error(publicBlock)
    if (!amountWithinBalance || !amountRaw || !parsedRecipient) {
      throw new Error(`Incomplete ${config.feeSymbol} transfer`)
    }
    const intent = { assetId: asset.asset.id, recipient: parsedRecipient, amountRaw }
    if (stationPaysGas && config.gasStation) {
      const { fee, debit } = await config.gasStation.estimateFee(intent)
      lastNearDebit.current = debit
      return fee
    }
    lastNearDebit.current = null
    return (await config.transaction().estimateFee(intent)).fee
  }, [
    amountRaw,
    amountWithinBalance,
    asset.asset.id,
    chain.chain.id,
    config,
    parsedRecipient,
    publicBlock,
    stationPaysGas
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

  const continueTransfer = async () => {
    if (publicBlock || preparing || approving || review) return
    if (!amountWithinBalance || !amountRaw || !parsedRecipient || maximumPending) return
    const station = stationPaysGas && gas.payer === 'station' ? config.gasStation : undefined
    const attempt = beginPreparation()
    setError(null)
    let value: R | null = null
    try {
      const intent = { assetId: asset.asset.id, recipient: parsedRecipient, amountRaw }
      value = station
        ? await station.prepare(intent)
        : await config.transaction().buildTransaction(intent)
      if (!attempt.isCurrent() || !config.matchesReview(value, asset, parsedRecipient, amountRaw)) {
        await discard(value)
        if (attempt.isCurrent()) setError({ message: config.reviewMismatchMessage })
        return
      }
      if (station) {
        const debit = station.debit(value)
        const opened = gas.openReview(
          nearGasStationReviewDraft({
            intentKey,
            sourceAddress: config.reviewSender(value),
            nativeBalance: nativeAvailableRaw,
            nativePrincipal: isNative ? amountRaw : '0',
            maximumNetworkFee: debit.maximumFeeRaw,
            storageReserve: debit.storageReserveRaw,
            attachedDeposits: debit.attachedDepositsRaw,
            chainId: chain.chain.id,
            feeKey: intentKey
          })
        )
        await discard(value)
        if (attempt.isCurrent() && !opened.ok) setError({ message: opened.error })
        return
      }
      attempt.publish({ recipient: parsedRecipient, amountRaw, value })
    } catch (prepareError) {
      if (value) await discard(value)
      if (attempt.isCurrent())
        setError(
          asSendNotice(config.prepareError(prepareError, networkName, asset.metadata.symbol))
        )
    } finally {
      attempt.finish()
    }
  }
  const closeReview = async () => {
    gas.dismiss()
    await releaseReview()
  }
  const approveTransfer = async () => {
    if (gas.review && !review && amountRaw && parsedRecipient) {
      setApproving(true)
      setError(null)
      try {
        const result = await gas.confirm({
          ...buildPublicSendGasSubmission(
            gas.review,
            { assetId: asset.asset.id, recipient: parsedRecipient, amountRaw },
            nativeFeeAsset?.asset.id ?? asset.asset.id,
            intentKey
          ),
          describeError: cause =>
            asSendNotice(config.prepareError(cause, networkName, asset.metadata.symbol)).message,
          continue: async task => {
            const submission = getFundedTransfer(task)
            if (submission) config.onSubmitted(submission)
          }
        })
        if (result?.error) setError({ message: result.error })
      } finally {
        setApproving(false)
      }
      return
    }
    if (!review) return
    setError(null)
    try {
      await approve(review, {
        hosted: config.hostedSigning,
        send: () => config.transaction().sendTransaction(review.value),
        onSubmitted: config.onSubmitted
      })
    } catch (approvalError) {
      setError({ message: config.approvalError(approvalError) })
      void releaseReview()
    }
  }

  const nearFundingAmount =
    nearGasStation && lastNearDebit.current
      ? nearGasStationPreviewFundingAmount({
          nativeBalance: nativeAvailableRaw,
          nativePrincipal: isNative ? (amountRaw ?? '0') : '0',
          maximumNetworkFee: lastNearDebit.current.maximumFeeRaw,
          storageReserve: lastNearDebit.current.storageReserveRaw,
          attachedDeposits: lastNearDebit.current.attachedDepositsRaw
        })
      : null
  const stationFee = useGasStationFormFeeBalance({
    enabled: stationPaysGas && Boolean(nearFundingAmount) && !feePreview.loading,
    walletId,
    networkMode: network,
    chainId: chain.chain.id,
    feeAmountRaw: nearFundingAmount,
    nativeDecimals: config.feeDecimals,
    feeLoading: feePreview.loading,
    payer: gas.payer
  })
  const gasStationNotice =
    stationPaysGas && feePreview.amountRaw && !feePreview.loading
      ? resolveGasPayerBalanceNotice(
          {
            payer: gas.payer,
            nativeSymbol: config.feeSymbol,
            nativeAvailableRaw,
            feeRaw: nearFundingAmount ?? feePreview.amountRaw,
            stationAvailable: stationFee.available,
            stationFreezeUsd: stationFee.freezeUsd
          },
          t
        )
      : null
  const registrationRaw = review ? (config.registrationDepositRaw?.(review.value) ?? null) : null
  const reviewAmounts = review
    ? formatSendReviewAmounts(
        review.amountRaw,
        config.reviewFee(review.value)?.amountRaw ?? '0',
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
      nativeChain: asset.asset.kind === 'native' ? config.nativeChain : undefined,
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
    approving: approving || gas.fundingPhase !== null,
    fundingPhase: gas.fundingPhase,
    fundingStatus: gas.fundingStatus,
    stationReview: Boolean(gas.review && !review),
    accountDisplayName,
    privacy: config.privacy,
    error:
      publicBlock === null
        ? (error ?? maximumNotice ?? (gasStationNotice ? { message: gasStationNotice } : null))
        : { message: publicBlock },
    setInputAmount,
    setInputRecipient,
    selectRecipient,
    selectMaximum,
    continueTransfer,
    closeReview,
    approveTransfer,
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
                amountRaw: feePreview.amountRaw,
                fundingAmountRaw: nearFundingAmount,
                loading: feePreview.loading
              },
              nativeDecimals: config.feeDecimals,
              payer: gas.payer,
              onPayerChange: gas.setPayer,
              onSelectSpeed: () => undefined
            }),
            notice: gasStationNotice
          }
        }
      : {}),
    review:
      gas.review && !review
        ? {
            recipient: parsedRecipient ?? recipient,
            sender: gas.review.sourceAddress,
            amount: amount,
            fee: formatBaseUnitAmount(gas.review.feeRaw, config.feeDecimals),
            total: null
          }
        : review && reviewAmounts
          ? {
              recipient: review.recipient,
              sender: config.reviewSender(review.value),
              registration: registrationRaw
                ? formatBaseUnitAmount(registrationRaw, config.feeDecimals)
                : null,
              ...reviewAmounts
            }
          : null
  }
}

function asSendNotice(value: string | SendTransferNotice): SendTransferNotice {
  return typeof value === 'string' ? { message: value } : value
}
