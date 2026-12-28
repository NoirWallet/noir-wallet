import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import type { GasStationWithdrawAsset } from './assets'

interface GasStationWithdrawDestinationProps {
  asset: GasStationWithdrawAsset | undefined
  destination: string
}

export function GasStationWithdrawDestination({
  asset,
  destination
}: GasStationWithdrawDestinationProps) {
  const { t } = useTranslation()
  return (
    <section className="mt-[32px]">
      <div className="flex items-center justify-between gap-2 text-sm leading-[18px]">
        <span className="font-medium text-[#A7A9AF]">{t('gasStation.sendTo')}</span>
        <span className="truncate text-sm font-medium text-white">
          {asset?.chainLabel ?? t('common.selectNetwork')}
        </span>
      </div>
      <div
        className="mt-[9px] flex h-[54px] w-full items-center rounded-[10px] border border-white/10 bg-white/5 px-[14px] text-left text-base font-medium text-white"
        title={destination || undefined}
      >
        <span className="min-w-0 truncate font-mono text-sm">
          {destination ? formatSortAddress(destination) : '—'}
        </span>
      </div>
    </section>
  )
}
