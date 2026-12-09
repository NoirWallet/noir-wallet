import type { DepositWithdrawModel } from '../deposit-withdraw-model'
import { ConfidentialActivityView } from '@/popup/components/transaction/ConfidentialActivitySheet'
import { homeActivityPath, homeAssetDomainPath } from '@/popup/services/home-navigation'

export function DepositWithdrawActivity({ model }: { readonly model: DepositWithdrawModel }) {
  const { shieldActivity, fixedShield, navigate } = model
  if (!shieldActivity) return null
  const { plan, display } = shieldActivity
  return (
    <div className="page-container" data-wallet-mode="shield">
      <ConfidentialActivityView
        plan={plan}
        display={display}
        onDone={() => {
          fixedShield?.onBack?.()
          navigate(homeAssetDomainPath('', 'shield'), { replace: true })
        }}
        onViewActivity={() => navigate(homeActivityPath('shield', plan.transactionId))}
      />
    </div>
  )
}
