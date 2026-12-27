import { useSearchParams } from 'react-router-dom'
import { ShieldFundsForm } from '../form'
import { readShieldEntry } from '@/services/shield/provider-registry'

export function UnshieldFundsPage() {
  const [params] = useSearchParams()
  const { assetId, provider } = readShieldEntry(params)
  return <ShieldFundsForm direction="unshield" assetId={assetId} provider={provider} />
}
