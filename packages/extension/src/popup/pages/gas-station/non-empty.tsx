import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { formatWalletName } from '@/lib/format'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { isMainWalletWithdrawalAccount } from '@/lib/gas-station-withdrawal-eligibility'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/lib/gas-station-primary-account'
import type { HistoryPage } from './api/endpoints'
import { GasStationBalance } from './components/balance'
import { GasStationHeader } from './components/header'
import { GasStationHistory } from './components/history'
import { GasStationLowBalanceHint } from './components/low-balance-hint'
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
  const { t } = useTranslation()
  const [depositOpen, setDepositOpen] = useState(false)
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const { catalog, activeAccount, contextChanging } = useActiveAccountNetworks()
  const wallets = useWalletStore(state => state.wallets)
  const primaryAccount = resolveGasStationPrimaryAccountFromCatalog(catalog)
  const canWithdraw =
    !contextChanging &&
    !!catalog &&
    !!activeAccount &&
    isMainWalletWithdrawalAccount({
      mainKeyDomainId: primaryAccount?.walletId,
      keyDomainId: activeAccount.walletId
    })
  const primaryWallet = primaryAccount
    ? wallets.find(wallet => wallet.id === primaryAccount.walletId)
    : undefined
  const mainWalletName = primaryWallet
    ? formatWalletName(primaryWallet, wallets)
    : primaryAccount
      ? catalog?.accounts.find(account => account.walletId === primaryAccount.walletId)
          ?.walletDisplayName
      : undefined
  const withdrawDisabledReason =
    !canWithdraw && mainWalletName
      ? t('gasStation.withdrawMainAccountOnly', { walletName: mainWalletName })
      : undefined
  const lowBalance = isLowGasStationBalance(balance)
  return (
    <>
      <div className="flex h-full min-h-0 w-full flex-col bg-[#12121C] text-white">
        <GasStationHeader />
        <main className="min-h-0 flex-1 overflow-y-auto px-4">
          <GasStationBalance
            available={balance}
            onMerged={() => {
              onHistoryUpdate()
            }}
          />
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
            <GasStationWithdrawButton
              onClick={canWithdraw ? () => setWithdrawOpen(true) : undefined}
              disabledReason={withdrawDisabledReason}
            />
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
