import { useSearchParams } from 'react-router-dom'
import { DepositWithdraw } from '@/popup/components/deposit-withdraw/form'
import { readWithdrawRoute } from './route'

export function PageShell() {
  const [params] = useSearchParams()
  const route = readWithdrawRoute(params)
  return (
    <DepositWithdraw intent="withdraw" key={`${route.from}:${route.to}:${route.assetId ?? ''}`} />
  )
}
