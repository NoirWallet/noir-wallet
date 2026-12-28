import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { Input } from '@/popup/components/ui/input'
import type { GasStationWithdrawAsset } from '@/services/gas-station/withdraw-assets'

interface GasStationWithdrawDestinationProps {
  asset: GasStationWithdrawAsset | undefined
  destination: string
  boundAddresses: readonly string[]
  editable: boolean
  invalid: boolean
  onDestinationChange: (value: string) => void
}

export function GasStationWithdrawDestination({
  asset,
  destination,
  boundAddresses,
  editable,
  invalid,
  onDestinationChange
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
      {/* Keep the 3px focus ring inside the overflow-hidden dialog scroller. */}
      <div className="mt-[9px] px-1">
        {editable ? (
          <Input
            value={destination}
            onChange={event => onDestinationChange(event.target.value)}
            placeholder={t('send.enterAddress')}
            aria-label={t('gasStation.sendTo')}
            aria-invalid={invalid || undefined}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="h-[54px] rounded-[10px] border-white/10 bg-white/5 px-[14px] font-mono text-sm text-white"
          />
        ) : (
          <div
            className="flex h-[54px] w-full items-center rounded-[10px] border border-white/10 bg-white/5 px-[14px] text-left text-base font-medium text-white"
            title={destination || undefined}
          >
            <span className="min-w-0 truncate font-mono text-sm">
              {destination ? formatSortAddress(destination) : ''}
            </span>
          </div>
        )}
      </div>
      {boundAddresses.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {boundAddresses.map(address => (
            <button
              key={address}
              type="button"
              onClick={() => onDestinationChange(address)}
              className={`max-w-full truncate rounded-md px-2 py-1 font-mono text-xs ${
                destination === address
                  ? 'bg-white/15 text-white'
                  : 'bg-white/5 text-[#A7A9AF] hover:bg-white/10'
              }`}
            >
              {formatSortAddress(address)}
            </button>
          ))}
        </div>
      )}
      {invalid && (
        <p role="alert" className="mt-2 text-sm text-[#FFB5B5]">
          {t('gasStation.invalidWithdrawalRecipient')}
        </p>
      )}
    </section>
  )
}
