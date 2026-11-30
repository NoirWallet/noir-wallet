import { useEffect, useState } from 'react'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { ZEC_DECIMALS } from '@/config/wallet'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { MultisigBadge } from '@/popup/components/multisig/MultisigBadge'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import {
  TransactionReviewDialog,
  TransactionReviewView,
  type TransactionReviewRow
} from '@/popup/components/transaction/TransactionReviewView'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import type { VaultSendReview } from '@/core/multisig/send-rpc'
import type { MultisigGroupRecord, MultisigTransportKind } from '@/core/multisig/types'

const TITLE_ID = 'multisig-send-review-title'

interface SendReviewProps {
  review: VaultSendReview
  transport: MultisigTransportKind
  group: MultisigGroupRecord
  networkName: string
  fromAddress?: string
  fiatValue: string | null
  isCancelling: boolean
  feedback: string | null
  onApprove: () => void
  onCancel: () => void
}

/** Bottom-sheet review of the exact transfer Background prepared, shown over the send form. */
export function SendReview({
  review,
  transport,
  group,
  networkName,
  fromAddress,
  fiatValue,
  isCancelling,
  feedback,
  onApprove,
  onCancel
}: SendReviewProps) {
  const [isExpired, setIsExpired] = useState(() => Date.now() >= review.binding.expiresAt)
  useEffect(() => {
    setIsExpired(Date.now() >= review.binding.expiresAt)
    const timer = window.setTimeout(
      () => setIsExpired(true),
      Math.max(0, review.binding.expiresAt - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [review.binding.expiresAt])
  const selectedPhones = group.devices
    .filter(device => review.binding.selectedSlots.includes(device.slot - 1) && device.slot !== 1)
    .map(device => device.name)
    .join(', ')
  const chain = { name: networkName, icon: 'zcash' }
  const rows: TransactionReviewRow[] = [
    {
      label: 'From',
      content: (
        <TransactionReviewParty
          address={fromAddress}
          chain={chain}
          badge={<ZcashFundingBadge source="shielded" />}
        />
      )
    },
    {
      label: 'To',
      content: <TransactionReviewParty address={review.summary.recipient} fullAddress />
    },
    {
      label: 'Network fee',
      content: (
        <AmountDisplay
          value={formatBaseUnitDecimalAmount(review.summary.fee, ZEC_DECIMALS)}
          symbol="ZEC"
          profile="fee"
        />
      )
    },
    ...(review.summary.memo
      ? [
          {
            label: 'Memo',
            content: <span className="whitespace-pre-wrap break-words">{review.summary.memo}</span>
          }
        ]
      : []),
    {
      label: 'Multisig',
      content: (
        <span className="inline-flex max-w-full min-w-0 items-center justify-end gap-2">
          <span className="min-w-0 truncate" title={selectedPhones}>
            {selectedPhones}
          </span>
          <MultisigBadge threshold={group.threshold} />
        </span>
      )
    },
    { label: 'Signing method', content: transport === 'ble' ? 'Bluetooth' : 'QR code' }
  ]

  return (
    <TransactionReviewDialog
      open
      title="Review Send"
      titleId={TITLE_ID}
      description="Review this multisig transfer before the devices start signing."
      onOpenChange={open => {
        if (!open && !isCancelling) onCancel()
      }}
    >
      <TransactionReviewView
        title="Review Send"
        titleId={TITLE_ID}
        variant="figma"
        asset={{ symbol: 'ZEC', nativeChain: 'zcash', blockchain: 'zec' }}
        amount={formatBaseUnitDecimalAmount(review.summary.amount, ZEC_DECIMALS)}
        fiatValue={fiatValue}
        network={networkName}
        rows={rows}
        afterRows={
          !isExpired && (
            <p className="pt-3 text-xs text-muted">
              Review expires at {new Date(review.binding.expiresAt).toLocaleTimeString()}.
            </p>
          )
        }
        error={
          (isExpired || feedback) && (
            <TransactionNotice
              className="mt-3"
              tone="error"
              message={
                isExpired ? 'This transfer review expired. Close it and prepare again.' : feedback
              }
            />
          )
        }
        confirmLabel="MultiSig"
        confirmDisabled={isCancelling || isExpired}
        cancelDisabled={isCancelling}
        onCancel={onCancel}
        onConfirm={onApprove}
      />
    </TransactionReviewDialog>
  )
}
