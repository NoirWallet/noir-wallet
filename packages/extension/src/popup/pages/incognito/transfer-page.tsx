import { useSearchParams } from 'react-router-dom'
import { DepositWithdraw } from '@/popup/components/deposit-withdraw/form'

export function IncognitoTransferPage({ intent }: { intent: 'deposit' | 'withdraw' }) {
  const [params] = useSearchParams()
  const from = params.get('from') ?? (intent === 'deposit' ? 'public' : 'private')
  const to = params.get('to') ?? (intent === 'deposit' ? 'private' : 'public')
  const assetId = params.get('assetId') ?? ''

  return <DepositWithdraw intent={intent} key={`${from}:${to}:${assetId}`} />
}
