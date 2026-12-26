import { useSearchParams } from 'react-router-dom'
import { DepositWithdraw } from '@/popup/components/deposit-withdraw/form'
import { readDepositRoute } from './route'

export function PageShell() {
  const [params] = useSearchParams()
  const route = readDepositRoute(params)
  return (
    <DepositWithdraw intent="deposit" key={`${route.from}:${route.to}:${route.assetId ?? ''}`} />
  )
}
