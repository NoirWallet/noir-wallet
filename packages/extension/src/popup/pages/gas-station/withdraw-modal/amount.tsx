import { useTranslation } from '@/i18n'
import type { GasStationWithdrawAsset } from '@/services/gas-station/withdraw-assets'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { AmountInput } from '@/popup/components/ui/amount-input'
import {
  isGasStationWithdrawalAmountDraft,
  WITHDRAW_USD_DECIMALS
} from '@/core/gas-station/withdrawal-amount'

interface GasStationWithdrawAmountProps {
  amount: string
  available: string | null
  onAmountChange: (amount: string) => void
  asset: GasStationWithdrawAsset | undefined
  onSelectAsset: () => void
}

export function GasStationWithdrawAmount({
  amount,
  available,
  onAmountChange,
  asset,
  onSelectAsset
}: GasStationWithdrawAmountProps) {
  const { t } = useTranslation()
  return (
    <section className="flex flex-col items-center">
      <button
        type="button"
        onClick={onSelectAsset}
        className="flex h-8 max-w-full items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-2 text-sm font-medium leading-[18px] text-white"
        aria-label={t('gasStation.withdrawalAsset')}
      >
        {asset ? (
          <TokenIcon
            assetId={asset.kind === 'asset' ? asset.assetId : asset.iconAssetId}
            token={asset.iconToken}
            symbol={asset.symbol}
            blockchain={asset.iconChain}
            size={20}
          />
        ) : null}
        <span className="min-w-0 truncate">
          {asset ? `${asset.symbol} · ${asset.chainLabel}` : t('common.selectToken')}
        </span>
      </button>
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
          disabled={!available || !isGasStationWithdrawalAmountDraft(available)}
          onClick={() => available !== null && onAmountChange(available)}
          className="rounded-md bg-white/5 px-2 py-0.5 disabled:cursor-not-allowed"
        >
          {t('send.max')}
        </button>
      </div>
    </section>
  )
}
