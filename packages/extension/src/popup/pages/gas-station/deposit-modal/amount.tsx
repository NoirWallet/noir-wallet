import { formatTokenQuantity } from '@/lib/number-format'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import type { DepositAsset } from './deposit-assets'

interface GasStationDepositAmountProps {
  amount: string
  onAmountChange: (amount: string) => void
  asset: DepositAsset | null
  tokenAmount: string | null
  onSelectAsset: () => void
}

export function GasStationDepositAmount({
  amount,
  onAmountChange,
  asset,
  tokenAmount,
  onSelectAsset
}: GasStationDepositAmountProps) {
  return (
    <div className="h-[94px] rounded-[10px] border border-white/10 bg-white/5 p-[9px]">
      <div className="flex items-center justify-between gap-2">
        <label className="flex min-w-0 flex-1 items-center text-xl font-semibold leading-[26px] text-white">
          <span className="sr-only">Deposit amount in USD</span>
          <span aria-hidden="true" className={amount === '0' ? 'text-white/30' : undefined}>
            $
          </span>
          <input
            type="text"
            inputMode="decimal"
            value={amount}
            placeholder="0.00"
            onChange={event => onAmountChange(event.target.value)}
            className="min-w-0 w-full bg-transparent text-white outline-none placeholder:text-white/30"
            aria-label="Deposit amount in USD"
          />
        </label>
        <button
          type="button"
          onClick={onSelectAsset}
          className="flex h-9 min-w-[103px] shrink-0 items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-1.5 text-sm font-medium text-white focus-visible:outline-2 focus-visible:outline-[#00D18A]"
          aria-label="Select deposit asset"
        >
          {asset ? (
            <TokenIcon
              assetId={asset.assetId}
              symbol={asset.symbol}
              icon={asset.iconUrl}
              size={26}
            />
          ) : null}
          <span className="max-w-[65px] truncate">{asset?.symbol ?? 'Select'}</span>
          <svg aria-hidden="true" width="10" height="6" viewBox="0 0 10 6" className="ml-auto">
            <path d="m1 1 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </button>
      </div>
      <div className="mt-2 flex items-center justify-between text-xs leading-4 text-[#8B8E93]">
        <span>{tokenAmount === null ? '—' : `${tokenAmount} ${asset?.symbol ?? ''}`}</span>
        <span>
          {asset ? `${formatTokenQuantity(asset.available)} ${asset.symbol} available` : '—'}
        </span>
      </div>
    </div>
  )
}
