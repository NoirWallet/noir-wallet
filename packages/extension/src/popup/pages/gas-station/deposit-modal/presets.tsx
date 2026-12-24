import { useTranslation } from '@/i18n'
import Big from '@/lib/big'

const presets = ['2', '10', '20']

function formatPresetTokenAmount(amount: string | null): string {
  return amount === null ? '—' : new Big(amount).toFixed(4)
}

interface GasStationDepositPresetsProps {
  amountUnit: 'usd' | 'token'
  selectedAmount: string | null
  onSelect: (amount: string) => void
  toTokenAmount: (amount: string) => string | null
}

export function GasStationDepositPresets({
  amountUnit,
  selectedAmount,
  onSelect,
  toTokenAmount
}: GasStationDepositPresetsProps) {
  const { t } = useTranslation()
  const usdMode = amountUnit === 'usd'
  return (
    <div
      className="mt-4 grid grid-cols-3 gap-[10px]"
      role="group"
      aria-label={t('gasStation.quickDepositAmounts')}
    >
      {presets.map(amount => {
        const tokenAmount = formatPresetTokenAmount(toTokenAmount(amount))
        const primary = usdMode ? `$${amount}` : tokenAmount
        const secondary = usdMode ? tokenAmount : `$${amount}`
        return (
          <button
            key={amount}
            type="button"
            aria-pressed={selectedAmount === amount}
            onClick={() => onSelect(amount)}
            className={`flex h-9 min-w-0 items-center justify-between gap-1 rounded-lg border px-[7px] text-xs leading-4 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00D18A] ${
              selectedAmount === amount ? 'border-[#00D18A]' : 'border-white/10'
            }`}
          >
            <span className="truncate font-medium text-white">{primary}</span>
            <span className="truncate text-[#8B8E93]">{secondary}</span>
          </button>
        )
      })}
    </div>
  )
}
