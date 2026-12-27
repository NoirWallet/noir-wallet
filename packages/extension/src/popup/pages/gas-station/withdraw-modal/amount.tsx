import { useTranslation } from '@/i18n'
import { isAmountDraft } from '@/lib/number-format'
import { AmountInput } from '@/popup/components/ui/amount-input'
import { WITHDRAW_USD_DECIMALS } from '@/services/gas-station/withdraw-quote'

interface GasStationWithdrawAmountProps {
  amount: string
  available: string | null
  onAmountChange: (amount: string) => void
  asset: 'USDT' | 'USDC'
  assets: readonly string[]
  onAssetChange: (asset: 'USDT' | 'USDC') => void
}

export function GasStationWithdrawAmount({
  amount,
  available,
  onAmountChange,
  asset,
  assets,
  onAssetChange
}: GasStationWithdrawAmountProps) {
  const { t } = useTranslation()
  return (
    <section className="flex flex-col items-center">
      <div
        className="flex h-8 items-center rounded-lg border border-white/15 bg-white/5 p-[2px]"
        role="group"
        aria-label={t('gasStation.withdrawalAsset')}
      >
        {(['USDT', 'USDC'] as const).map(option => (
          <button
            key={option}
            type="button"
            disabled={!assets.includes(option)}
            aria-pressed={asset === option}
            onClick={() => onAssetChange(option)}
            className={`h-[26px] rounded-md px-[14px] text-sm font-medium leading-[18px] disabled:cursor-not-allowed disabled:opacity-40 ${
              asset === option ? 'border border-white/10 bg-[#414152] text-white' : 'text-white'
            }`}
          >
            {option}
          </button>
        ))}
      </div>
      <div className="mt-[25px] gap-[6px] flex max-w-full items-center justify-center text-[30px] font-semibold leading-[39px] text-white">
        <span aria-hidden="true" className="shrink-0">
          $
        </span>
        <span className="inline-grid max-w-full">
          {/* Mirror the typed value so the field grows with content and $ stays adjacent. */}
          <span aria-hidden="true" className="invisible col-start-1 row-start-1 whitespace-pre">
            {`${amount || '0.00'}\u00a0`}
          </span>
          <AmountInput
            decimals={WITHDRAW_USD_DECIMALS}
            size={1}
            value={amount}
            onValueChange={onAmountChange}
            placeholder="0.00"
            aria-label={t('gasStation.withdrawalAmount')}
            className="col-start-1 row-start-1 w-full min-w-0 bg-transparent outline-none placeholder:text-white/30"
          />
        </span>
      </div>
      <div className="mt-[9px] flex items-center gap-2 text-xs leading-4 text-[#8B8E93]">
        <span>{available === null ? '—' : `$${available}`}</span>
        <button
          type="button"
          disabled={!available || !isAmountDraft(available, WITHDRAW_USD_DECIMALS)}
          onClick={() => available !== null && onAmountChange(available)}
          className="rounded-md bg-white/5 px-2 py-0.5 disabled:cursor-not-allowed"
        >
          {t('send.max')}
        </button>
      </div>
    </section>
  )
}
