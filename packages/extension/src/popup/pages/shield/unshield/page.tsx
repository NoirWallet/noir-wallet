import { useSearchParams } from 'react-router-dom'
import { ShieldFundsForm } from '../form'
import { readUnshieldRoute } from './route'

export function UnshieldFundsPage() {
  const [params] = useSearchParams()
  const { assetId, provider } = readUnshieldRoute(params)
  return <ShieldFundsForm direction="unshield" assetId={assetId} provider={provider} />
}
