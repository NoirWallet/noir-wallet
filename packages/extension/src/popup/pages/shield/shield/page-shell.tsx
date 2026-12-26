import { useSearchParams } from 'react-router-dom'
import { ShieldFundsForm } from '../form'
import { readShieldRoute } from './route'

export function PageShell() {
  const [params] = useSearchParams()
  const route = readShieldRoute(params)
  return <ShieldFundsForm direction="shield" assetId={route.assetId} provider={route.provider} />
}
