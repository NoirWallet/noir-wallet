import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import type { ComponentProps, ReactNode } from 'react'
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
import { TransactionReviewParty } from './TransactionReviewParty'
import { GasStationNetworkFee, gasStationSubmissionCopy } from '@/popup/pages/gas-station/gas-panel'
import type { SendFamily } from '@/services/send/send-family'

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
  readonly family: SendFamily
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
  readonly fundingPhase?: 'funding' | 'submitting' | null
  readonly fundingStatus?: string | null
  readonly stationReview?: boolean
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
  readonly gasStation?: {
    readonly preview: import('@/popup/pages/gas-station/gas-panel').GasStationPanelPreviewModel
    readonly notice: string | null
    readonly feeUsd: string | null
  }
}

function buildSendReviewRows(input: {
  readonly review: SendTransferReviewState
  readonly state: SendTransferViewState
  readonly family: SendTransferViewState['family']
  readonly networkName: string
  readonly feeSymbol: string
  readonly selectedRecipient: SendTransferViewState['selectedRecipient']
  readonly t: ReturnType<typeof useTranslation>['t']
}): TransactionReviewRow[] {
  const { review, state, family, networkName, feeSymbol, selectedRecipient, t } = input
  const recipientParty = (
    <TransactionReviewParty
      address={review.recipient}
      chain={{ name: networkName, icon: family }}
      accountName={
        selectedRecipient?.address === review.recipient ? selectedRecipient.name : undefined
      }
    />
  )
  const feeContent =
    review.feeContent ??
    (state.gasStation ? (
      <GasStationNetworkFee preview={state.gasStation.preview} usd={state.gasStation.feeUsd} />
    ) : (
      <AmountDisplay value={review.fee} symbol={feeSymbol} profile="fee" />
    ))
  if (state.stationReview) {
    return [
      {
        label: t('send.sendFrom'),
        showDuringSubmission: true,
        content: (
          <TransactionReviewParty
            accountName={state.accountDisplayName}
            domain="public"
            address={review.sender}
            chain={{ name: networkName, icon: family }}
          />
        )
      },
      {
        label: t('send.recipient'),
        showDuringSubmission: true,
        content: recipientParty
      },
      {
        label: t('send.networkFee'),
        showDuringSubmission: true,
        content: feeContent
      }
    ]
  }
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
  const stationSubmission = gasStationSubmissionCopy(
    state.fundingPhase ?? null,
    state.fundingStatus ?? null,
    t
  )
  const titleId = `${family}-send-review-title`
  const balanceKnown = state.balanceKnown ?? true
  const insufficientBalance = balanceKnown && state.insufficientBalance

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
            : !state.recipientInvalid && state.gasStation?.notice
              ? { message: state.gasStation.notice, tone: 'warning' }
              : null,
        footer: (
          <SendFormActions
            disabled={state.continueDisabled}
            loading={state.continueLoading}
            onContinue={() => void state.continueTransfer()}
            privacy={state.privacy}
          />
        ),
        children: (
          <SendRouteInfoCard
            networkFee={
              state.gasStation ? (
                <GasStationNetworkFee
                  preview={state.gasStation.preview}
                  usd={state.gasStation.feeUsd}
                  loading={state.feePreviewLoading}
                />
              ) : (
                <span>
                  {state.feePreviewLoading && (
                    <Icon
                      icon="lucide:loader-circle"
                      width={14}
                      height={14}
                      className="mr-1 inline animate-spin"
                    />
                  )}
                  {state.previewFee === '—' ? state.previewFee : `${state.previewFee} ${feeSymbol}`}
                </span>
              )
            }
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
        approving,
        onCancel: () => void state.closeReview(),
        onConfirm: () => void state.approveTransfer(),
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
            t
          }),
          confirmLabel: t('common.confirm'),
          preparing: review.preparing,
          submissionTitle: stationSubmission?.submissionTitle,
          submissionDescription: stationSubmission?.submissionDescription
        }
      }}
    />
  )
}
