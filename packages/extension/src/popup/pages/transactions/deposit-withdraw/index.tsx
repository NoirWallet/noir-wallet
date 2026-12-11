import { useSearchParams } from 'react-router-dom'
import { useWalletStore } from '@/store/wallet-store'
import type { ShieldFundsFormProps } from '@/popup/pages/shield/model/funds-route'
import { DepositWithdrawForm } from './views/deposit-withdraw-form'

export function DepositWithdraw({
  receiveEntry = false,
  fixedShield
}: {
  readonly receiveEntry?: boolean
  readonly fixedShield?: ShieldFundsFormProps
}) {
  const [params] = useSearchParams()
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  const scope = `${network}:${walletId}:${accountId}`
  const entryKey = fixedShield
    ? JSON.stringify([fixedShield.direction, fixedShield.assetId, fixedShield.provider])
    : params.toString()
  return (
    <DepositWithdrawForm
      key={`${scope}:${entryKey}`}
      receiveEntry={receiveEntry}
      fixedShield={fixedShield}
    />
  )
}
