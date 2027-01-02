import { DepositWithdraw } from '@/popup/components/deposit-withdraw/form'
import { resolveShieldFundsRoute, type ShieldFundsFormProps } from '@/services/shield/funds-route'
import { useWalletStore } from '@/store/wallet-store'
import { SolanaShieldDepositForm } from '@/popup/components/portfolio/SolanaShieldDepositForm'

export function ShieldFundsForm(props: ShieldFundsFormProps) {
  const network = useWalletStore(state => state.currentNetwork)
  const route = resolveShieldFundsRoute(props, network)
  if (route.kind === 'self-funded-deposit') {
    return (
      <SolanaShieldDepositForm
        key={route.assetId}
        assetId={route.assetId}
        onBack={props.onBack}
        onStateChange={props.onStateChange}
      />
    )
  }
  return <DepositWithdraw fixedShield={props} />
}
