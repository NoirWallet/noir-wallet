import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { useBitcoinSendTransfer } from '@/popup/hooks/useBitcoinSendTransfer'
import { estimateBitcoinSendTime } from '@/services/send/send-time-estimate'
import { NetworkFeeTierPicker } from '../transaction/NetworkFeeTierPicker'
import { SendTransferView } from '../transaction/SendTransferView'
import type { RegisteredNetworkSendFormProps } from '../transaction/network-send-form-shared'
import { bitcoinAccountTypeDescription } from './BitcoinAccountTypeSelector'

export function BitcoinNetworkSendForm({ selection, flow }: RegisteredNetworkSendFormProps) {
  const { t } = useTranslation()
  const {
    input,
    feeTier,
    bitcoinAddressType,
    changeFeeTier,
    review,
    updatingFee,
    changeReviewFeeTier
  } = useBitcoinSendTransfer({
    selection,
    onSubmitted: value => flow.setSubmission({ family: 'bitcoin', value })
  })

  return (
    <SendTransferView
      state={{
        ...input,
        review: review && {
          ...review,
          asset: { symbol: 'BTC', nativeChain: 'bitcoin' },
          beforeFeeRows: [{ label: t('transaction.inputs'), content: review.inputCount }],
          afterTotalRows: [{ label: t('account.addressType'), content: review.inputAddressType }],
          preparing: updatingFee,
          feeContent: (
            <NetworkFeeTierPicker
              chainFamily="bitcoin"
              tier={review.feeTier}
              amount={review.fee}
              symbol="BTC"
              onTierChange={changeReviewFeeTier}
              disabled={updatingFee || input.approving}
            />
          )
        }
      }}
      routeInfo={{
        fee: (
          <div className="flex min-w-0 items-center gap-1.5">
            {input.feePreviewLoading && (
              <Icon
                icon="lucide:loader-circle"
                width={14}
                height={14}
                className="animate-spin text-muted"
              />
            )}
            <NetworkFeeTierPicker
              chainFamily="bitcoin"
              tier={feeTier}
              amount={input.previewFee}
              symbol="BTC"
              layout="inline"
              onTierChange={changeFeeTier}
            />
          </div>
        ),
        time: estimateBitcoinSendTime(feeTier),
        extra: (
          <div className="border-t border-white/10 pt-3 text-muted">
            {bitcoinAccountTypeDescription(bitcoinAddressType)}
          </div>
        )
      }}
    />
  )
}
