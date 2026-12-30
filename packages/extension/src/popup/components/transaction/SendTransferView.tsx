import { useTranslation } from '@/i18n'
import { useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react'
import { formatInsufficientBalance } from '@/lib/format'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { ChainSelector } from '../common/ChainSelector'
import {
  SendReviewDialog,
  type TransactionReviewAsset,
  type TransactionReviewRow
} from './TransactionReviewView'
import { type SendFormAdapter, SendFormActions, SendRouteInfoCard } from './SendInputCards'
import { SendFormSlot } from './SendFormLayout'
import { TransactionNotice } from './TransactionNotice'
import { TransactionReviewParty } from './TransactionReviewParty'
import {
  useNetworkFeePayerReset,
  NetworkFee,
  type NetworkFeeConfirmInput,
  type NetworkFeeHandle,
  type NetworkFeeQuote,
  type NetworkFeeState,
  type NetworkFeeTransaction
} from '@/popup/pages/gas-station/gas-panel'

type DestinationPicker = Pick<
  ComponentProps<typeof ChainSelector>,
  'open' | 'onOpenChange' | 'selectedId' | 'options' | 'onSelect'
>

export function SendTransferScreen({
  form,
  review,
  destinationPicker
}: {
  readonly form: ComponentProps<typeof SendFormSlot>
  readonly review: ComponentProps<typeof SendReviewDialog>
  readonly destinationPicker?: DestinationPicker
}) {
  const { t } = useTranslation()
  return (
    <>
      <SendFormSlot {...form} />
      {destinationPicker && (
        <ChainSelector
          {...destinationPicker}
          enabledFirst
          label={t('send.networksFor', { symbol: form.adapter.asset.symbol })}
        />
      )}
      <SendReviewDialog {...review} />
    </>
  )
}

export interface SendTransferNotice {
  readonly message: string
  readonly action?: { readonly label: string; readonly onClick: () => void }
}

interface SendTransferReviewState {
  readonly recipient: string
  readonly sender: string
  readonly amount: string
  readonly fee: string
  readonly total: string | null
  readonly registration?: string | null
  readonly asset?: TransactionReviewAsset
  readonly feeContent?: ReactNode
  readonly beforeFeeRows?: readonly TransactionReviewRow[]
  readonly afterTotalRows?: readonly TransactionReviewRow[]
  readonly preparing?: boolean
}

export interface SendTransferViewState {
  readonly family: 'solana' | 'near' | 'bitcoin'
  readonly asset: Pick<
    SendFormAdapter['asset'],
    'assetId' | 'symbol' | 'icon' | 'nativeChain' | 'blockchain' | 'onSelectAsset'
  >
  readonly networkName: string
  readonly recipientPlaceholder: string
  readonly invalidRecipientMessage: string
  readonly reviewDescription: string
  readonly feeSymbol: string
  readonly totalLabel: string
  readonly amount: string
  readonly decimals: number
  readonly recipient: string
  readonly selectedRecipient: { readonly address: string; readonly name: string } | null
  readonly recipientInvalid: boolean
  readonly availableDisplay: string
  readonly balanceKnown?: boolean
  readonly insufficientBalance: boolean
  readonly maxSelected: boolean
  readonly maxDisabled: boolean
  readonly feePreviewLoading: boolean
  readonly previewFee: string
  readonly previewRegistration?: string | null
  readonly continueDisabled: boolean
  readonly continueLoading: boolean
  readonly approving: boolean
  readonly accountDisplayName?: string
  readonly privacy?: { readonly checked: boolean; readonly onChange: () => void }
  readonly error: SendTransferNotice | null
  readonly review: SendTransferReviewState | null
  readonly setInputAmount: (value: string) => void
  readonly setInputRecipient: (value: string) => void
  readonly selectRecipient: () => Promise<void>
  readonly selectMaximum: () => void
  readonly continueTransfer: () => Promise<void>
  readonly closeReview: () => Promise<void>
  readonly approveTransfer: () => Promise<void>
  readonly setError?: (notice: SendTransferNotice | null) => void
  readonly chainId?: string | null
  readonly chainFamily?: string | null
  readonly sourceDomain?: string | null
  readonly networkFeeTransaction?: NetworkFeeTransaction
  readonly networkFeeQuote?: NetworkFeeQuote | null
  readonly stationConfirm?: NetworkFeeConfirmInput['station']
}

function buildSendReviewRows(input: {
  readonly review: SendTransferReviewState
  readonly state: SendTransferViewState
  readonly family: SendTransferViewState['family']
  readonly networkName: string
  readonly feeSymbol: string
  readonly selectedRecipient: SendTransferViewState['selectedRecipient']
  readonly feeRef: RefObject<NetworkFeeHandle | null>
  readonly onFeeStateChange: (state: NetworkFeeState) => void
  readonly t: ReturnType<typeof useTranslation>['t']
}): TransactionReviewRow[] {
  const {
    review,
    state,
    family,
    networkName,
    feeSymbol,
    selectedRecipient,
    feeRef,
    onFeeStateChange,
    t
  } = input
  const recipientParty = (
    <TransactionReviewParty
      address={review.recipient}
      chain={{ name: networkName, icon: family }}
      accountName={
        selectedRecipient?.address === review.recipient ? selectedRecipient.name : undefined
      }
    />
  )
  const feeContent = review.feeContent ?? (
    <NetworkFee
      ref={feeRef}
      transaction={state.networkFeeTransaction}
      fee={state.networkFeeQuote}
      loading={state.continueLoading}
      onStateChange={onFeeStateChange}
      fallback={<AmountDisplay value={review.fee} symbol={feeSymbol} profile="fee" />}
    />
  )
  return [
    {
      label: t('send.recipient'),
      showDuringSubmission: true,
      content: recipientParty
    },
    {
      label: t('send.from'),
      showDuringSubmission: true,
      content: (
        <TransactionReviewParty
          domain="public"
          address={review.sender}
          chain={{ name: networkName, icon: family }}
        />
      )
    },
    ...(review.registration
      ? [
          {
            label: t('send.registration'),
            content: <AmountDisplay value={review.registration} symbol={feeSymbol} profile="fee" />
          }
        ]
      : []),
    ...(review.beforeFeeRows ?? []),
    {
      label: t('send.networkFee'),
      content: feeContent
    },
    ...(review.total !== null
      ? [
          {
            label: state.totalLabel,
            content: <AmountDisplay value={review.total} symbol={feeSymbol} />
          }
        ]
      : []),
    ...(review.afterTotalRows ?? [])
  ]
}

export function SendTransferView({
  state,
  shareForm = false,
  routeInfo,
  networkSelection
}: {
  readonly state: SendTransferViewState
  readonly shareForm?: boolean
  readonly routeInfo?: ComponentProps<typeof SendRouteInfoCard>
  readonly networkSelection?: {
    readonly trigger: Omit<SendFormAdapter['recipient']['network'], 'name'>
    readonly picker?: DestinationPicker
  }
}) {
  const { t } = useTranslation()
  const { asset, family, networkName, feeSymbol, review, selectedRecipient, approving } = state
  const feeRef = useRef<NetworkFeeHandle>(null)
  const [feeState, setFeeState] = useState<NetworkFeeState | null>(null)
  useNetworkFeePayerReset(setFeeState, state.review !== null)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const titleId = `${family}-send-review-title`
  const balanceKnown = state.balanceKnown ?? true
  const insufficientBalance = balanceKnown && state.insufficientBalance
  const notice = confirmError ?? feeState?.notice ?? null

  const confirm = async () => {
    setConfirmError(null)
    if (state.networkFeeTransaction) {
      const funded = await feeRef.current?.confirm({
        payWithWallet: state.approveTransfer,
        station: state.stationConfirm
      })
      if (funded?.error) {
        setConfirmError(funded.error)
        state.setError?.({ message: funded.error })
      }
      return
    }
    await state.approveTransfer()
  }

  return (
    <SendTransferScreen
      destinationPicker={networkSelection?.picker}
      form={{
        inline: !shareForm,
        adapter: {
          amount: {
            ariaLabel: t('send.assetAmount', { symbol: asset.symbol }),
            value: state.amount,
            decimals: state.decimals,
            invalid: insufficientBalance,
            onChange: state.setInputAmount,
            notice: insufficientBalance
              ? { message: formatInsufficientBalance(asset.symbol), tone: 'warning' }
              : null
          },
          asset: { ...asset, networkName },
          balance: { value: balanceKnown ? state.availableDisplay : null },
          maximum: {
            selected: state.maxSelected,
            disabled: state.maxDisabled,
            onClick: state.selectMaximum
          },
          recipient: {
            id: `${family}-send-recipient`,
            value: state.recipient,
            onChange: state.setInputRecipient,
            placeholder: state.recipientPlaceholder,
            invalid: state.recipientInvalid,
            network: { name: networkName, ...networkSelection?.trigger },
            onSelectRecipient: () => void state.selectRecipient(),
            notice: state.recipientInvalid ? { message: state.invalidRecipientMessage } : null
          }
        },
        globalNotice:
          !state.recipientInvalid && state.error
            ? { message: state.error.message, action: state.error.action }
            : null,
        footer: (
          <SendFormActions
            disabled={state.continueDisabled}
            loading={state.continueLoading}
            onContinue={() => {
              setConfirmError(null)
              void state.continueTransfer()
            }}
            privacy={state.privacy}
          />
        ),
        children: (
          <SendRouteInfoCard
            {...routeInfo}
            registration={
              state.previewRegistration
                ? `${state.previewRegistration} ${feeSymbol}`
                : routeInfo?.registration
            }
          />
        )
      }}
      review={{
        titleId,
        description: state.reviewDescription,
        approving: approving || Boolean(feeState?.submission),
        onCancel: () => {
          feeRef.current?.dismiss()
          void state.closeReview()
        },
        onConfirm: () => void confirm(),
        review: review && {
          asset: review.asset ?? asset,
          amount: review.amount,
          network: networkName,
          rows: buildSendReviewRows({
            review,
            state,
            family,
            networkName,
            feeSymbol,
            selectedRecipient,
            feeRef,
            onFeeStateChange: setFeeState,
            t
          }),
          confirmLabel: t('common.confirm'),
          preparing: review.preparing,
          confirmDisabled: Boolean(feeState?.blocked),
          error: notice ? (
            <TransactionNotice message={notice} tone="warning" className="mt-3" />
          ) : undefined,
          submissionTitle: feeState?.submission?.submissionTitle,
          submissionDescription: feeState?.submission?.submissionDescription,
          submissionAmount: feeState?.submission?.submissionAmount
        }
      }}
    />
  )
}
