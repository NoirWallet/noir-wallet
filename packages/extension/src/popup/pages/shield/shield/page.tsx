import { useSearchParams } from 'react-router-dom'
import { ShieldFundsForm } from '../form'
import { readShieldEntry } from '@/services/shield/provider-registry'

export function ShieldFundsPage() {
  const [params] = useSearchParams()
  const { assetId, provider } = readShieldEntry(params)
  return <ShieldFundsForm direction="shield" assetId={assetId} provider={provider} />
}
