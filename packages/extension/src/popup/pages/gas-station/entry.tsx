import { useTranslation } from '@/i18n'
import { formatFiatAmount } from '@/lib/number-format'
import { gasStationNetworkScope } from '@/store/gas-station-store'
import { gasStationApi } from '@/services/gas-station/api/popup-client'
import { useBalance } from './hooks/use-balance'
import { useGasStationAccountScope } from './hooks/use-gas-station-account-scope'
import { GasStationIcon } from './icons/pump'

export function GasStationEntry({
  onClick,
  switching
}: {
  onClick: () => void
  switching: boolean
}) {
  const { t } = useTranslation()
  const { network, walletId, loading: identityLoading } = useGasStationAccountScope()
  const scope = walletId ? gasStationNetworkScope(network) : null
  const { balance, loading } = useBalance(gasStationApi, scope)
  const pending = identityLoading || Boolean(scope && loading && !balance)
  const unavailable = !scope || !balance || switching
  const amount = balance ? formatFiatAmount(balance.available, { showSign: true }) : null
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={unavailable}
      className="group wallet-interactive relative w-fit shrink-0 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2 disabled:cursor-not-allowed"
      aria-label={
        amount ? t('gasStation.entryBalance', { amount }) : t('gasStation.entryUnavailable')
      }
      aria-busy={pending}
    >
      <div className="flex h-[30px] min-w-[75px] items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2 text-sm font-normal leading-[18px] text-white">
        <GasStationIcon size={12} className="shrink-0 text-[#BCBCC8]" />
        {pending ? (
          <span className="h-3 w-9 animate-pulse rounded bg-white/20" aria-hidden="true" />
        ) : (
          <span className="whitespace-nowrap">{amount ?? '—'}</span>
        )}
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-[42px] left-1/2 z-10 flex h-10 w-[105px] -translate-x-1/2 items-center rounded-lg bg-[#313141] px-[15px] text-sm font-normal leading-[18px] whitespace-nowrap text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus:opacity-100"
      >
        {t('gasStation.title')}
      </div>
    </button>
  )
}
