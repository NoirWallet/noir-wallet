import { useState } from 'react'
import type { HistoryPage } from './api/endpoints'
import { GasStationBalance } from './components/balance'
import { GasStationHeader } from './components/header'
import { GasStationHistory } from './components/history'
import { GasStationIndependentAccountHint } from './components/independent-account-hint'
import { GasStationLowBalanceHint } from './components/low-balance-hint'
import { useIndependentAccountHint } from './hooks/use-independent-account-hint'
import { GasStationWithdrawButton } from './components/withdraw-button'
import { GasStationDepositButton } from './deposit-modal/button'
import { GasStationDepositDialog } from './deposit-modal/dialog'
import { GasStationWithdrawDialog } from './withdraw-modal/dialog'
import { isLowGasStationBalance } from './low-balance'

export function GasStationNonEmpty({
  balance,
  history,
  onHistoryUpdate
}: {
  balance: string
  history: {
    result: HistoryPage | null
    loading: boolean
    loadingMore: boolean
    error: unknown
    loadMore: () => Promise<void>
  }
  onHistoryUpdate: () => void
}) {
  const [depositOpen, setDepositOpen] = useState(false)
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const lowBalance = isLowGasStationBalance(balance)
  const showIndependentAccountHint = useIndependentAccountHint(true)
  return (
    <>
      <div className="flex h-full min-h-0 w-full flex-col bg-[#12121C] text-white">
        <GasStationHeader />
        <main className="min-h-0 flex-1 overflow-y-auto px-4">
          {showIndependentAccountHint && <GasStationIndependentAccountHint />}
          <GasStationBalance available={balance} />
          <GasStationHistory
            result={history.result}
            loading={history.loading}
            loadingMore={history.loadingMore}
            error={history.error}
            loadMore={history.loadMore}
          />
        </main>
        <div className="shrink-0 px-4 pt-4 pb-[19px]">
          {lowBalance && (
            <div className="mb-[14px]">
              <GasStationLowBalanceHint />
            </div>
          )}
          <div className="flex gap-3">
            <GasStationWithdrawButton onClick={() => setWithdrawOpen(true)} />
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
        open={withdrawOpen}
        onOpenChange={setWithdrawOpen}
        onUpdate={onHistoryUpdate}
      />
    </>
  )
}
