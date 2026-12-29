import { useNavigate } from '@/popup/provider/Router'
import { useLockedQuoteApproval } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-approval'
import { useIncognitoTransfer } from './hooks/use-incognito-transfer'
import { LockedQuoteShell } from './components/shell'

export function IncognitoTransferPage() {
  const { goBack } = useNavigate()
  const transfer = useIncognitoTransfer()
  const approval = useLockedQuoteApproval(transfer.flow)
  const cancel = () => {
    if (transfer.flow.readState().sending) return
    transfer.flow.returnToInput()
    goBack()
  }

  return (
    <LockedQuoteShell
      flow={transfer.flow}
      title={transfer.title}
      sourceAccountName={transfer.accountName}
      onBack={cancel}
      onApprovalClose={goBack}
      sourceNetworkFee={transfer.sourceNetworkFee}
      insufficient={transfer.flow.state.insufficient || transfer.flow.preparedFeeUnaffordable}
      insufficientSymbol={transfer.flow.reviewBalanceSymbol}
      onContinueApproval={approval.continueAfterApproval}
    />
  )
}
