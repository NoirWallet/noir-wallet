import { useLocation } from '@/popup/provider/Router'
import { IncognitoDepositPage } from '@/popup/pages/incognito/deposit/page'
import { IncognitoWithdrawPage } from '@/popup/pages/incognito/withdraw/page'
import { isWithdrawTransferRoute } from './route'

export function TransferPage() {
  const { search } = useLocation()
  const params = new URLSearchParams(search)
  if (isWithdrawTransferRoute(params)) {
    return <IncognitoWithdrawPage />
  }
  return <IncognitoDepositPage />
}
