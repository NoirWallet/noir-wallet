import { DepositWithdraw } from '@/popup/components/deposit-withdraw/form'
import type { ShieldFundsFormProps } from '@/services/confidential/shield-funds-route'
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
