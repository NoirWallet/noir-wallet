import { useTranslation } from '@/i18n'

export function GasStationIndependentAccountHint() {
  const { t } = useTranslation()
  return (
    <div
      role="status"
      className="mb-4 rounded-[10px] border border-white/10 bg-white/5 px-3 py-[9px] text-sm leading-[1.2] text-[#BCBCC8]"
    >
      {t('gasStation.independentAccount')}
    </div>
  )
}
