import { useTranslation } from '@/i18n'
import { LowBalanceIcon } from '../icons/low-balance'

export function GasStationLowBalanceHint() {
  const { t } = useTranslation()
  return (
    <div
      role="status"
      className="flex items-start gap-[7px] rounded-[10px] border border-[#FEBC50]/30 bg-[#FEBC50]/5 px-3 py-[9px] text-warning"
    >
      <span className="shrink-0">
        <LowBalanceIcon />
      </span>
      <p className="text-[14px] leading-[1.2]">{t('gasStation.lowBalance')}</p>
    </div>
  )
}
