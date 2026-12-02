import type { ReactNode } from 'react'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatSortAddress } from '@/lib/format'
import { ZEC_DECIMALS } from '@/config/wallet'
import { getZcashChainId } from '@/core/chains/registry'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import {
  TransactionResult,
  TransactionResultDetailRow,
  type TransactionStatus
} from '@/popup/components/transaction/TransactionResult'
import { formatChainTransactionExplorerUrl } from '@/popup/services/chain-explorer'
import type { VaultSendTransaction } from '@/core/multisig/send-rpc'

const PHASE_VIEW: Record<
  VaultSendTransaction['phase'],
  { status: TransactionStatus; title: string; description: string }
> = {
  finalized: {
    status: 'warning',
    title: 'Transaction Saved',
    description:
      'The signed transaction is saved. Submission has not been confirmed, and recovery is required before it can continue.'
  },
  submission_unknown: {
    status: 'warning',
    title: 'Submission Status Unknown',
    description:
      'The same transaction is being checked. Do not start another payment. If the network never includes it, this account unlocks on its own after the transaction expires.'
  },
  broadcast: {
    status: 'loading',
    title: 'Transaction Broadcast',
    description: 'The network has received this transaction. Waiting for confirmation.'
  },
  confirmed: {
    status: 'success',
    title: 'Transaction Confirmed',
    description: 'Your transaction has been confirmed on the blockchain.'
  },
  expired: {
    status: 'failed',
    title: 'Transaction Expired',
    description:
      'The network did not include this transaction before it expired. No funds were moved, and this account can send again.'
  }
}

interface TransferSummary {
  recipient: string
  amount: string
  fee?: string
}

function TransferDetails({
  summary,
  startedAt,
  children
}: {
  summary?: TransferSummary
  startedAt?: number | null
  children?: ReactNode
}) {
  return (
    <div className="w-full">
      {summary && (
        <>
          <TransactionResultDetailRow label="Amount">
            <AmountDisplay
              value={formatBaseUnitDecimalAmount(summary.amount, ZEC_DECIMALS)}
              symbol="ZEC"
            />
          </TransactionResultDetailRow>
          <TransactionResultDetailRow label="To">
            <span className="font-mono" title={summary.recipient}>
              {formatSortAddress(summary.recipient)}
            </span>
          </TransactionResultDetailRow>
          {summary.fee !== undefined && (
            <TransactionResultDetailRow label="Network fee">
              <AmountDisplay
                value={formatBaseUnitDecimalAmount(summary.fee, ZEC_DECIMALS)}
                symbol="ZEC"
                profile="fee"
              />
            </TransactionResultDetailRow>
          )}
        </>
      )}
      {startedAt && (
        <TransactionResultDetailRow label="Time">
          <span className="text-muted">{new Date(startedAt).toLocaleString()}</span>
        </TransactionResultDetailRow>
      )}
      {children}
    </div>
  )
}

/** Shown from the moment the user confirms until Background returns a transaction record. */
export function SendTransactionProgress({
  title,
  summary,
  startedAt
}: {
  title: string
  summary: TransferSummary
  startedAt: number | null
}) {
  return (
    <TransactionResult
      status="loading"
      title={title}
      description="Building and broadcasting your transaction. This may take a few minutes."
      layout="single-asset"
    >
      <TransferDetails summary={summary} startedAt={startedAt} />
    </TransactionResult>
  )
}

/**
 * A signed transfer that has no usable transaction record: it is still being checked, or
 * (`isExpired`) it expired without ever being broadcast.
 */
export function SendTransactionRecovery({
  notice,
  reason,
  isExpired = false,
  footer
}: {
  notice: string
  isExpired?: boolean
  /** Why the send command failed, when Background reported a category for it. */
  reason?: string | null
  footer: ReactNode
}) {
  return (
    <TransactionResult
      status="warning"
      title={isExpired ? 'Transfer Expired' : 'Transfer Needs Checking'}
      layout="single-asset"
      footer={footer}
    >
      <div className="w-full space-y-3">
        <TransactionNotice tone="warning" message={notice} />
        {reason && <TransactionNotice tone="error" message={reason} />}
      </div>
    </TransactionResult>
  )
}

export function SendTransactionResult({
  transaction,
  notice,
  reason,
  startedAt,
  footer
}: {
  transaction: VaultSendTransaction
  notice?: string | null
  reason?: string | null
  startedAt?: number | null
  footer?: ReactNode
}) {
  const view = PHASE_VIEW[transaction.phase]
  const network = transaction.binding.network
  const explorerUrl = formatChainTransactionExplorerUrl(
    getZcashChainId(network),
    transaction.txId,
    network
  )
  return (
    <TransactionResult
      status={view.status}
      title={view.title}
      description={view.description}
      layout="single-asset"
      footer={footer}
    >
      {(notice || reason) && (
        <div className="w-full space-y-3">
          {notice && <TransactionNotice tone="warning" message={notice} />}
          {reason && <TransactionNotice tone="error" message={reason} />}
        </div>
      )}
      <TransferDetails summary={transaction.summary} startedAt={startedAt}>
        <TransactionResultDetailRow label="Transaction Hash">
          {explorerUrl ? (
            <a
              href={explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={transaction.txId}
              className="cursor-pointer font-mono text-primary hover:underline"
            >
              {formatSortAddress(transaction.txId)}
            </a>
          ) : (
            <span className="font-mono select-text" title={transaction.txId}>
              {formatSortAddress(transaction.txId)}
            </span>
          )}
        </TransactionResultDetailRow>
      </TransferDetails>
    </TransactionResult>
  )
}
