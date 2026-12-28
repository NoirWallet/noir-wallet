import { useTranslation } from '@/i18n'
import { Tooltip } from '@/popup/components/ui/tooltip'
import { WithdrawIcon } from '../icons/withdraw'

interface GasStationWithdrawButtonProps {
  onClick?: () => void
  disabledReason?: string
}

export function GasStationWithdrawButton({
  onClick,
  disabledReason
}: GasStationWithdrawButtonProps) {
  const { t } = useTranslation()
  const disabled = !onClick
  const button = (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex size-[45px] shrink-0 items-center justify-center rounded-[9px] bg-white/10 text-[#D9D9D9] enabled:hover:bg-white/15 disabled:pointer-events-none disabled:cursor-not-allowed"
      aria-label={disabledReason ?? t('portfolio.withdraw')}
    >
      <WithdrawIcon />
    </button>
  )
  if (!disabledReason) return button
  return (
    <Tooltip content={disabledReason} side="top" className="max-w-[240px] bg-[#313141] text-white">
      <span className="inline-flex cursor-not-allowed">{button}</span>
    </Tooltip>
  )
}
