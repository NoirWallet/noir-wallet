import { useEffect, useMemo, useState } from 'react'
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
import { openModal } from '@/popup/provider/ModalManager'
import {
  createNativeTransferSource,
  type TransferMaximum,
  type TransferMaximumInput
} from '@/services/send/transfer-maximum'
import { resolvePortfolioTransferAvailability } from '@/services/send/transfer-availability'
import { getFundedTransfer } from '@/services/gas-station/funding-client'
import { formatSendReviewAmounts } from '@/services/send/send-transfer-model'
import { useSendReview } from './useSendReview'
import { getAccountDisplayName } from '@/lib/format'
import { useWalletStore } from '@/store/wallet-store'
import { usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import type {
  NetworkFeeConfirmInput,
  NetworkFeeQuote,
  NetworkFeeTransaction
} from '@/popup/pages/gas-station/gas-panel'

import type { TransferReview, TransferSubmission } from '@/services/chains/wallet-runtime-client'

export interface SendTransferConfig<R extends TransferReview> {
  readonly family: SendTransferViewState['family']
  readonly nativeChain?: SendTransferViewState['asset']['nativeChain']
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
    sendTransaction(review: R): Promise<TransferSubmission>
  }
  readonly reject: (id: TransactionId) => Promise<TransactionGraph>
  readonly registrationDepositRaw?: (review: R) => string | null
  readonly gasStation?: {
    readonly buildTransaction: (intent: TransferIntent) => Promise<R>
    readonly attachedDepositsRaw: (review: R) => string
  }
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
  const { asset, chain } = config.selection
  const isNative = asset.asset.kind === 'native'
  const network = useWalletStore(state => state.currentNetwork)
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const { review, preparing, approving, forget, beginPreparation, discard, closeReview, approve } =
    useSendReview<{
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
  const nearGasStation = Boolean(config.gasStation)
  const portfolio = usePortfolioSnapshot(walletId, accountId, {
    enabled: !isNative,
    focusedChainId: chain.chain.id
  })
  const nativeFeeAsset =
    portfolio.model?.assets.find(
      item => item.asset.chainId === chain.chain.id && item.asset.kind === 'native'
    ) ?? (isNative ? asset : null)
  const nativeAvailableRaw = nativeFeeAsset?.balance.availableRaw ?? null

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
              ...(nearGasStation ? { stationPaysGas: true } : {})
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

  const continueTransfer = async () => {
    if (publicBlock || preparing || approving || review) return
    if (!amountWithinBalance || !amountRaw || !parsedRecipient || maximumPending) return
    const attempt = beginPreparation()
    setError(null)
    let value: R | null = null
    try {
      const intent = { assetId: asset.asset.id, recipient: parsedRecipient, amountRaw }
      value = await (config.gasStation ?? config.transaction()).buildTransaction(intent)
      if (!attempt.isCurrent() || !config.matchesReview(value, asset, parsedRecipient, amountRaw)) {
        await discard(value)
        if (attempt.isCurrent()) setError({ message: config.reviewMismatchMessage })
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
  const intentKey = JSON.stringify([
    network,
    walletId,
    accountId,
    chain.chain.id,
    asset.asset.id,
    review?.recipient,
    review?.amountRaw
  ])
  const reviewFeeRaw = review ? config.reviewFee(review.value)?.amountRaw : null
  const approveTransfer = async () => {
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
      void closeReview()
    }
  }

  const stationConfirm: NetworkFeeConfirmInput['station'] | undefined =
    nearGasStation && review && reviewFeeRaw
      ? {
          continuation: {
            kind: 'public-send',
            assetId: asset.asset.id,
            recipient: review.recipient,
            amountRaw: review.amountRaw,
            sourceAddress: config.reviewSender(review.value)
          },
          activity: {
            kind: 'transfer',
            senderAddress: config.reviewSender(review.value),
            recipientAddress: review.recipient,
            recipientChainId: chain.chain.id,
            assetId: asset.asset.id,
            amountRaw: review.amountRaw,
            feeAssetId: nativeFeeAsset?.asset.id ?? asset.asset.id,
            feeLimitRaw: reviewFeeRaw ?? '0'
          },
          expiresAt: Date.now() + 10 * 60_000,
          beforeFund: async () => {
            await discard(review.value)
          },
          onFundFailed: () => forget(review),
          onComplete: async task => {
            forget(review)
            if (!task) return
            const submission = getFundedTransfer(task)
            if (submission) config.onSubmitted(submission)
          },
          describeError: cause => {
            const described = config.prepareError(cause, networkName, asset.metadata.symbol)
            return typeof described === 'string' ? described : described.message
          }
        }
      : undefined
  const networkFeeTransaction: NetworkFeeTransaction | undefined = review
    ? {
        intentKey,
        chainId: chain.chain.id,
        family: chain.chain.family,
        sourceDomain: 'public',
        assetKind: asset.asset.kind,
        amountRaw: review.amountRaw,
        action: nearGasStation
          ? { kind: 'near-transfer', transactionId: review.value.graph.root.id }
          : null,
        sourceAddress: config.reviewSender(review.value),
        nativeAvailableRaw,
        // Token transfers can still attach native deposits, such as recipient registration.
        nativePrincipalRaw: isNative
          ? review.amountRaw
          : (config.gasStation?.attachedDepositsRaw(review.value) ?? '0'),
        nativeSymbol: config.feeSymbol,
        nativeDecimals: config.feeDecimals
      }
    : undefined
  const networkFeeQuote: NetworkFeeQuote | null = reviewFeeRaw
    ? {
        raw: reviewFeeRaw,
        symbol: config.feeSymbol,
        decimals: config.feeDecimals
      }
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
    chainId: chain.chain.id,
    chainFamily: chain.chain.family,
    sourceDomain: 'public',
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
      publicBlock !== null || !amountWithinBalance || !parsedRecipient || maximumPending,
    continueLoading: preparing || (maxSelected && maximum.loading),
    approving,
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
    setError,
    networkFeeTransaction,
    networkFeeQuote,
    stationConfirm,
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
        : null
  }
}

function asSendNotice(value: string | SendTransferNotice): SendTransferNotice {
  return typeof value === 'string' ? { message: value } : value
}
