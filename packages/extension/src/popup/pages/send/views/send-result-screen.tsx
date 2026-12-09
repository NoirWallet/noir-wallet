import { SendCopyScope } from '@/popup/i18n/send-scope'
import type { SendAsset } from '@/popup/services/send-asset-order'
import { OnchainTransactionResult } from '../../transactions/OnchainTransactionResult'
import type { SendSubmission } from '../types'
import type { useSendDestinations } from '../hooks/use-send-destinations'

export function SendResultScreen({
  selection,
  submission,
  onDone,
  onViewActivity
}: {
  readonly selection: SendAsset
  readonly submission: SendSubmission
  readonly onDone: ReturnType<typeof useSendDestinations>['leaveOnchainResult']
  readonly onViewActivity: (transactionId: string) => void
}) {
  if (submission.family !== selection.chain.chain.family) return null
  return (
    <SendCopyScope>
      <OnchainTransactionResult
        key={submission.value.graph.root.id}
        family={submission.family}
        asset={selection.asset}
        chain={selection.chain}
        submission={submission.value}
        onDone={outcome => onDone(null, outcome !== 'failed')}
        onViewActivity={onViewActivity}
      />
    </SendCopyScope>
  )
}
