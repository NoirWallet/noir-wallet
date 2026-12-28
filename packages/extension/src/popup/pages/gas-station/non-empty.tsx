import { useState } from 'react'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { isMainWalletWithdrawalAccount } from '@/core/gas-station/withdrawal-eligibility'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/core/gas-station/primary-account'
import type { useHistory } from './hooks/use-history'
import { GasStationBalance } from './components/balance'
import { GasStationHeader } from './components/header'
import { GasStationHistory } from './components/history'
import { GasStationLowBalanceHint } from './components/low-balance-hint'
import { GasStationWithdrawButton } from './components/withdraw-button'
import { GasStationDepositButton } from './deposit-modal/button'
import { GasStationDepositDialog } from './deposit-modal/dialog'
import { GasStationWithdrawDialog } from './withdraw-modal/dialog'
import { isLowGasStationBalance } from '@/services/gas-station/low-balance'

export function GasStationNonEmpty({
  balance,
  history,
  onHistoryUpdate
}: {
  balance: string
  history: ReturnType<typeof useHistory>
  onHistoryUpdate: () => void
}) {
  const [depositOpen, setDepositOpen] = useState(false)
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const { catalog, activeAccount, contextChanging } = useActiveAccountNetworks()
  const canWithdraw =
    !contextChanging &&
    !!catalog &&
    !!activeAccount &&
    isMainWalletWithdrawalAccount({
      mainKeyDomainId: resolveGasStationPrimaryAccountFromCatalog(catalog)?.walletId,
      keyDomainId: activeAccount.walletId
    })
  const lowBalance = isLowGasStationBalance(balance)
  return (
    <>
      <div className="flex h-full min-h-0 w-full flex-col bg-[#12121C] text-white">
        <GasStationHeader />
        <main className="min-h-0 flex-1 overflow-y-auto px-4">
          <GasStationBalance available={balance} onMerged={onHistoryUpdate} />
          <GasStationHistory {...history} />
        </main>
        <div className="shrink-0 px-4 pt-4 pb-[19px]">
          {lowBalance && (
            <div className="mb-[14px]">
              <GasStationLowBalanceHint />
            </div>
          )}
          <div className="flex gap-3">
            {canWithdraw && <GasStationWithdrawButton onClick={() => setWithdrawOpen(true)} />}
            <GasStationDepositButton onClick={() => setDepositOpen(true)} />
          </div>
        </div>
      </div>
      <GasStationDepositDialog
        open={depositOpen}
        onOpenChange={setDepositOpen}
        onUpdate={onHistoryUpdate}
      />
      <GasStationWithdrawDialog
        open={withdrawOpen && canWithdraw}
        onOpenChange={setWithdrawOpen}
        onUpdate={onHistoryUpdate}
      />
    </>
  )
}
