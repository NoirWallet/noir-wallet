import { useSearchParams } from 'react-router-dom'
import { ShieldFundsForm } from '../form'
import { readShieldRoute } from './route'

export function ShieldFundsPage() {
  const [params] = useSearchParams()
  const { assetId, provider } = readShieldRoute(params)
  return <ShieldFundsForm direction="shield" assetId={assetId} provider={provider} />
}
