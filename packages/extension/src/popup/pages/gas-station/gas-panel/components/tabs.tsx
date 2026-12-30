import { useTranslation } from '@/i18n'

type PanelTab = 'token' | 'station'

export function GasStationPanelTabs({
  selected,
  stationOnly,
  onSelect
}: {
  selected: PanelTab
  stationOnly: boolean
  onSelect: (tab: PanelTab) => void
}) {
  const { t } = useTranslation()
  return (
    <div
      role="tablist"
      aria-label={t('gasStation.gasFeeSource')}
      className="flex h-[38px] rounded-lg bg-[#202029] p-1"
    >
      {(
        [
          ['token', t('gasStation.gasToken')],
          ['station', t('gasStation.title')]
        ] as const
      ).map(([tab, label]) => (
        <button
          key={tab}
          type="button"
          role="tab"
          aria-selected={selected === tab}
          disabled={stationOnly && tab === 'token'}
          title={stationOnly && tab === 'token' ? t('gasStation.inactiveAccountPayer') : undefined}
          onClick={() => onSelect(tab)}
          className={`flex h-[30px] flex-1 items-center justify-center rounded-md text-sm leading-[18px] ${selected === tab ? 'bg-[#414152] font-medium text-white' : 'text-[#8B8E93] enabled:hover:text-white disabled:cursor-not-allowed disabled:opacity-40'}`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
