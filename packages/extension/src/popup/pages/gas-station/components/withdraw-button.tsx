import { WithdrawIcon } from '../icons/withdraw'

interface GasStationWithdrawButtonProps {
  onClick?: () => void
}

export function GasStationWithdrawButton({ onClick }: GasStationWithdrawButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className="flex size-[45px] shrink-0 items-center justify-center rounded-[9px] bg-white/10 text-[#D9D9D9] enabled:hover:bg-white/15 disabled:cursor-not-allowed"
      aria-label="Withdraw"
    >
      <WithdrawIcon />
    </button>
  )
}
