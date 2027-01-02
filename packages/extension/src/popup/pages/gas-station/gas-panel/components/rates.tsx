import { useTranslation } from '@/i18n'
import { feeGwei, fixedFour } from '@/services/gas-station/fee-display'
import { SelectedIcon } from '../icons/selected'
import { ChevronRightIcon } from '../icons/chevron-right'

type GasSpeed = 'low' | 'standard' | 'fast' | 'custom'
const defaultSpeeds: readonly GasSpeed[] = ['low', 'standard', 'fast', 'custom']

export function GasStationPanelRates({
  selected,
  loading,
  onSelect,
  onEditCustom,
  canEditCustom,
  source,
  stationCosts,
  tierRates,
  customFee,
  insufficient,
  speeds = defaultSpeeds,
  appearance = 'wallet'
}: {
  selected: GasSpeed
  loading: boolean
  onSelect: (speed: Exclude<GasSpeed, 'custom'>) => void | Promise<void>
  onEditCustom: () => void
  canEditCustom: boolean
  source: 'token' | 'station'
  stationCosts?: Partial<Record<GasSpeed, string>>
  tierRates?: Partial<Record<GasSpeed, { readonly feeWei: string; readonly gasLimit: string }>>
  customFee: boolean
  insufficient?: Partial<Record<GasSpeed, boolean>>
  speeds?: readonly GasSpeed[]
  appearance?: 'wallet' | 'approval'
}) {
  const { t } = useTranslation()
  const speedLabel = {
    low: t('send.feeLow'),
    standard: t('send.feeStandard'),
    fast: t('send.feeFast'),
    custom: t('send.customToken')
  } as const
  return (
    <div role="radiogroup" aria-label={t('gasStation.gasSpeed')} className="mt-[7px]">
      {speeds.map(speed => {
        const cost = stationCosts?.[speed]
        const rate = tierRates?.[speed]
        const displayedRate = rate ? feeGwei(rate.feeWei, rate.gasLimit) : null
        const displayedCost =
          cost && /^\d+(?:\.\d+)?$/.test(cost) ? `$${fixedFour(cost)}` : undefined
        const customUnset = speed === 'custom' && !customFee
        const unaffordable = Boolean(insufficient?.[speed])
        const disabled =
          unaffordable ||
          (speed === 'custom'
            ? !canEditCustom
            : (source === 'token' && loading && !displayedCost) ||
              (source === 'station' && !stationCosts?.[speed]))
        return (
          <span
            key={speed}
            title={unaffordable ? t('swap.insufficient') : undefined}
            className="block"
          >
            <button
              type="button"
              role="radio"
              aria-checked={selected === speed}
              aria-disabled={disabled}
              disabled={disabled}
              onClick={() => {
                if (disabled) return
                if (speed === 'custom') onEditCustom()
                else void onSelect(speed)
              }}
              className={`flex h-12 w-full items-center justify-between rounded-md px-2 text-left text-sm hover:bg-foreground/5 disabled:pointer-events-none disabled:cursor-default disabled:opacity-60 ${appearance === 'approval' ? `text-foreground ${selected === speed ? 'bg-foreground/5' : ''}` : `text-white hover:bg-[#3E3E4F] ${selected === speed ? 'bg-[#3E3E4F]' : ''}`}`}
            >
              <span className="flex min-w-0 items-center gap-1">
                <span className="font-medium">{speedLabel[speed]}</span>
                {displayedRate && (
                  <span
                    className={`whitespace-nowrap text-xs ${appearance === 'approval' ? 'text-muted' : 'text-[#8B8E93]'}`}
                  >
                    {displayedRate}
                  </span>
                )}
                {selected === speed && <SelectedIcon />}
              </span>
              <span
                className={`flex min-w-0 shrink-0 items-center gap-1 text-xs ${appearance === 'approval' ? 'text-foreground' : 'text-white'}`}
                title={customUnset ? undefined : displayedCost}
              >
                {customUnset ? (
                  <>
                    {t('common.edit')}
                    <ChevronRightIcon />
                  </>
                ) : (
                  <>
                    {displayedCost ?? (loading ? t('gasStation.calculating') : '—')}
                    {speed === 'custom' && <ChevronRightIcon />}
                  </>
                )}
              </span>
            </button>
          </span>
        )
      })}
    </div>
  )
}
