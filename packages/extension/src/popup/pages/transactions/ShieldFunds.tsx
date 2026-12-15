import { useSearchParams } from 'react-router-dom'
import { DepositWithdraw } from './DepositWithdraw'
import type { ShieldFundsFormProps } from '@/popup/services/shield-funds-route'
import { SolanaShieldDepositForm } from '@/popup/components/portfolio/SolanaShieldDepositForm'

export function ShieldFundsForm(props: ShieldFundsFormProps) {
  // SOL and Solana USDC enter Shield through a one-time deposit address the wallet pays itself.
  if (
    props.direction === 'shield' &&
    props.provider !== 'zcash-shield' &&
    props.assetId?.startsWith('solana:')
  ) {
    return (
      <SolanaShieldDepositForm
        assetId={props.assetId}
        onBack={props.onBack}
        onStateChange={props.onStateChange}
      />
    )
  }
  return <DepositWithdraw fixedShield={props} />
}

function ShieldFundsRoute({ direction }: Pick<ShieldFundsFormProps, 'direction'>) {
  const [params] = useSearchParams()
  const provider = params.get('provider')
  return (
    <ShieldFundsForm
      direction={direction}
      assetId={params.get('assetId')}
      provider={provider === 'zcash-shield' || provider === 'near-confidential' ? provider : null}
    />
  )
}

export function ShieldFundsPage() {
  return <ShieldFundsRoute direction="shield" />
}

export function UnshieldFundsPage() {
  return <ShieldFundsRoute direction="unshield" />
}
