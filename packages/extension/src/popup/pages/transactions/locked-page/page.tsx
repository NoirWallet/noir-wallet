import { useNavigate } from '@/popup/provider/Router'
import { useLockedQuoteApproval } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-approval'
import { useIncognitoTransfer } from './hooks/use-incognito-transfer'
import { PageShell } from './page-shell'

export function IncognitoTransferPage() {
  const { goBack } = useNavigate()
  const transfer = useIncognitoTransfer()
  const approval = useLockedQuoteApproval(transfer.flow)

  return <PageShell transfer={transfer} approval={approval} onBack={goBack} />
}
