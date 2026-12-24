import { useTranslation } from '@/i18n'

interface GasStationDepositButtonProps {
  onClick?: () => void
  disabled?: boolean
}

export function GasStationDepositButton({
  onClick,
  disabled = false
}: GasStationDepositButtonProps) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || !onClick}
      className="wallet-interactive flex h-[45px] w-full items-center justify-center rounded-lg bg-[#00D18A] text-base font-semibold text-black enabled:hover:brightness-110 enabled:active:brightness-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00D18A] disabled:cursor-not-allowed"
    >
      {t('gasStation.depositNow')}
    </button>
  )
}
