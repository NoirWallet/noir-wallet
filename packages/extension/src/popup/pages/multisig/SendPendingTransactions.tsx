import { PageHeader } from '@/popup/components/common/PageHeader'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { FlowButton } from '@/popup/components/multisig/FlowButton'
import { SendTransactionResult } from './SendTransactionResult'
import type { VaultSendTransaction } from '@/core/multisig/send-rpc'
import type { VaultSendRecovery } from '@/core/multisig/send-rpc'

const RECOVERY_COPY = {
  signed_without_receipt:
    'A signed transfer has no saved transaction receipt. Its finalization and submission status need recovery before another payment.',
  finalization_incomplete:
    'Finalization recovery is incomplete. Transaction persistence and submission status need verification before another payment.',
  awaiting_expiry:
    'A signed transfer was never broadcast. This account unlocks on its own once that transfer has expired on chain, a few hours after it was signed.'
} as const

/** An earlier transfer that is not confirmed yet blocks the form until its status is settled. */
export function SendPendingTransactions({
  transactions,
  recoveryStatus,
  hasRefreshFailed,
  onRefresh
}: {
  transactions: readonly VaultSendTransaction[]
  recoveryStatus: VaultSendRecovery['status']
  hasRefreshFailed: boolean
  onRefresh: () => void
}) {
  return (
    <div className="page-container page-container--tab">
      <PageHeader title="Send" showBack onBack={() => window.close()} />
      <div className="page-content space-y-4 !p-0">
        {recoveryStatus !== 'none' && (
          <div className="px-5 pt-4">
            <TransactionNotice tone="warning" message={RECOVERY_COPY[recoveryStatus]} />
          </div>
        )}
        {transactions.map(transaction => (
          <SendTransactionResult key={transaction.binding.reviewId} transaction={transaction} />
        ))}
      </div>
      <div className="page-footer space-y-3">
        {hasRefreshFailed && (
          <TransactionNotice message="Unable to refresh transaction status. The pending transfer remains locked." />
        )}
        <FlowButton onClick={onRefresh}>Check status</FlowButton>
        <FlowButton variant="outline" onClick={() => window.close()}>
          Close
        </FlowButton>
      </div>
    </div>
  )
}
