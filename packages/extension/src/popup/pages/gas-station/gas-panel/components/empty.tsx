import { useTranslation } from '@/i18n'
import { GasStationIcon } from '../../icons/pump'

export function GasStationPanelEmpty({
  onDeposit,
  message
}: {
  onDeposit: () => void
  message?: string
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-1 flex-col items-center justify-center pb-3 text-center">
      <span className="flex size-9 items-center justify-center rounded-[10px] bg-white/5 text-[#BCBCC8]">
        <GasStationIcon size={16} />
      </span>
      <p className="mt-[11px] text-sm leading-[18px] text-[#BCBCC8]">
        {message ?? t('gasStation.noStationBalance')}
      </p>
      <button
        type="button"
        onClick={onDeposit}
        className="mt-[9px] text-sm font-medium leading-[18px] text-[#00D18A] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00D18A]"
      >
        {t('gasStation.depositNow')}
      </button>
    </div>
  )
}
