import { useTranslation } from '@/i18n'
import { formatFiatAmount, formatTokenQuantity } from '@/lib/number-format'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { AmountInput } from '@/popup/components/ui/amount-input'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import { tokenToUsd, type DepositAsset } from '@/services/gas-station/deposit-assets'

interface GasStationDepositAmountProps {
  amount: string
  amountDecimals: number
  amountUnit: 'usd' | 'token'
  onAmountChange: (amount: string) => void
  asset: DepositAsset | null
  tokenAmount: string | null
  usdAmount: string | null
  price: string | null
  onSelectAsset: () => void
  onToggleAmountUnit: () => void
  onMax: () => void
  maxDisabled?: boolean
}

export function GasStationDepositAmount({
  amount,
  amountDecimals,
  amountUnit,
  onAmountChange,
  asset,
  tokenAmount,
  usdAmount,
  price,
  onSelectAsset,
  onToggleAmountUnit,
  onMax,
  maxDisabled = false
}: GasStationDepositAmountProps) {
  const { t } = useTranslation()
  const usdMode = amountUnit === 'usd'
  const secondaryAmount = usdMode
    ? tokenAmount === null
      ? '—'
      : `${tokenAmount} ${asset?.symbol ?? ''}`
    : usdAmount === null
      ? '—'
      : formatFiatAmount(usdAmount, { showSign: true })
  const availableUsd = asset ? tokenToUsd(asset.available, price) : null
  const availableLabel = !asset
    ? '—'
    : usdMode
      ? availableUsd === null
        ? '—'
        : formatFiatAmount(availableUsd, { showSign: true })
      : `${formatTokenQuantity(asset.available)} ${asset.symbol}`

  return (
    <div className="h-[94px] rounded-[10px] border border-white/10 bg-white/5 p-[9px]">
      <div className="flex items-center justify-between gap-2">
        <label className="flex min-w-0 flex-1 items-center text-xl font-semibold leading-[26px] text-white">
          <span className="sr-only">
            {usdMode ? t('gasStation.depositAmountUsd') : t('gasStation.depositAmountToken')}
          </span>
          {usdMode ? (
            <span aria-hidden="true" className={amount === '0' ? 'text-white/30' : undefined}>
              $
            </span>
          ) : null}
          <AmountInput
            decimals={amountDecimals}
            value={amount}
            placeholder="0.00"
            onValueChange={onAmountChange}
            className="min-w-0 w-full bg-transparent text-white outline-none placeholder:text-white/30"
            aria-label={
              usdMode ? t('gasStation.depositAmountUsd') : t('gasStation.depositAmountToken')
            }
          />
        </label>
        <button
          type="button"
          onClick={onSelectAsset}
          className={`flex h-9 shrink-0 items-center gap-2 rounded-full bg-white/[0.06] py-[5px] pl-1.5 pr-3 text-base font-medium leading-[21px] text-white focus-visible:outline-2 focus-visible:outline-[#00D18A] ${
            asset?.fundingSource ? 'min-w-[148px]' : 'min-w-[103px]'
          }`}
          aria-label={t('gasStation.selectDepositAsset')}
        >
          {asset ? (
            <TokenIcon
              assetId={asset.assetId}
              symbol={asset.symbol}
              icon={asset.iconUrl}
              blockchain={asset.chainIcon}
              size={26}
            />
          ) : null}
          <span className="max-w-[65px] truncate">{asset?.symbol ?? t('gasStation.select')}</span>
          {asset?.fundingSource ? <ZcashFundingBadge source={asset.fundingSource} /> : null}
          <svg
            aria-hidden="true"
            width="7.65079"
            height="4.03817"
            viewBox="0 0 7.65079 4.03817"
            fill="none"
            className="ml-auto shrink-0"
          >
            <path d="M0.325395 0.379629L3.82541 3.37963L7.3254 0.379629" stroke="currentColor" />
          </svg>
        </button>
      </div>
      <div className="mt-2 flex items-center justify-between text-xs leading-4 text-[#8B8E93]">
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate">{secondaryAmount}</span>
          <button
            type="button"
            onClick={onToggleAmountUnit}
            disabled={!asset}
            className="inline-flex size-4 shrink-0 items-center justify-center disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#00D18A]"
            aria-label={
              usdMode ? t('gasStation.switchToTokenAmount') : t('gasStation.switchToUsdAmount')
            }
          >
            <svg
              aria-hidden="true"
              xmlns="http://www.w3.org/2000/svg"
              width="11"
              height="9"
              viewBox="0 0 11 9"
              fill="none"
            >
              <path
                d="M3.59961 7.6001V0.600098L0.599609 3.48183"
                strokeWidth="1.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                stroke="#8B8E93"
              />
              <path
                d="M6.59961 0.600098V7.6001L9.59961 4.71837"
                strokeWidth="1.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                stroke="#8B8E93"
              />
            </svg>
          </button>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <span>{availableLabel}</span>
          <button
            type="button"
            onClick={onMax}
            disabled={!asset || maxDisabled}
            className="flex h-5 w-[39px] items-center justify-center rounded-[6px] bg-white/[0.06] text-xs font-medium leading-4 text-[#8B8E93] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[#00D18A]"
            aria-label={t('gasStation.useMaxBalance')}
          >
            {t('send.max')}
          </button>
        </span>
      </div>
    </div>
  )
}
