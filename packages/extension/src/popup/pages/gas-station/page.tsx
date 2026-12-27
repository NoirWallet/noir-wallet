import { useTranslation } from '@/i18n'
import { GasStationEmpty } from './empty'
import { GasStationNonEmpty } from './non-empty'
import { HistorySkeleton } from './components/history'
import { GasStationHeader } from './components/header'
import { gasStationNetworkScope } from '@/store/gas-station-store'
import { gasStationApi } from '@/services/gas-station/api/popup-client'
import { useBalance } from './hooks/use-balance'
import { useHistory } from './hooks/use-history'
import { useGasStationAccountScope } from './hooks/use-gas-station-account-scope'

export function GasStation() {
  const { t } = useTranslation()
  const { network, walletId, loading: identityLoading } = useGasStationAccountScope()
  const scope = walletId ? gasStationNetworkScope(network) : null
  const {
    balance,
    loading: balanceLoading,
    refresh: refreshBalance
  } = useBalance(gasStationApi, scope)
  const history = useHistory(scope)
  if (identityLoading) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col bg-[#12121C] text-white">
        <GasStationHeader />
        <main className="min-h-0 flex-1 overflow-y-auto px-4">
          <HistorySkeleton />
        </main>
      </div>
    )
  }
  if (!scope) return null
  if (!history.result && history.loading) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col bg-[#12121C] text-white">
        <GasStationHeader />
        <main className="min-h-0 flex-1 overflow-y-auto px-4">
          <HistorySkeleton />
        </main>
      </div>
    )
  }
  if (!history.result) {
    return (
      <div role="alert" className="p-4 text-white">
        {t('gasStation.unableToLoadHistory')}
      </div>
    )
  }
  if (history.result.list.length === 0) {
    return (
      <GasStationEmpty
        onUpdate={() => {
          void history.poll()
          void refreshBalance()
        }}
      />
    )
  }
  if (!balance && balanceLoading) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col bg-[#12121C] text-white">
        <GasStationHeader />
        <main className="min-h-0 flex-1 overflow-y-auto px-4">
          <HistorySkeleton />
        </main>
      </div>
    )
  }
  if (!balance) {
    return (
      <div role="alert" className="p-4 text-white">
        {t('gasStation.balanceUnavailable')}
      </div>
    )
  }
  return (
    <GasStationNonEmpty
      balance={balance.available}
      history={history}
      onHistoryUpdate={() => {
        void history.poll()
        void refreshBalance()
      }}
    />
  )
}
