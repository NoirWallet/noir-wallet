import { useSearchParams } from 'react-router-dom'
import { ShieldFundsForm } from '../form'
import { readUnshieldRoute } from './route'

export function PageShell() {
  const [params] = useSearchParams()
  const route = readUnshieldRoute(params)
  return <ShieldFundsForm direction="unshield" assetId={route.assetId} provider={route.provider} />
}
