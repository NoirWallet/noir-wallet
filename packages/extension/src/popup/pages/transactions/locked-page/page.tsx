import { useNavigate } from '@/popup/provider/Router'
import { useLockedQuoteApproval } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-approval'
import { useIncognitoTransfer } from './hooks/use-incognito-transfer'
import { LockedQuoteShell } from './components/shell'

export function IncognitoTransferPage() {
  const { goBack } = useNavigate()
  const transfer = useIncognitoTransfer()
  const approval = useLockedQuoteApproval(transfer.flow)

  return (
    <LockedQuoteShell
      flow={transfer.flow}
      title={transfer.title}
      customRecipient={transfer.customRecipient}
      onBack={goBack}
      onContinueApproval={approval.continueAfterApproval}
    />
  )
}
