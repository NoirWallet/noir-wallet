import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { formatFiatAmount } from '@/lib/number-format'
import { Tooltip } from '@/popup/components/ui/tooltip'
import { Dialog, DialogContent, DialogTitle } from '../../../components/ui/dialog'
import { useGasStationMerge } from '../hooks/use-merge'

export function GasStationMergeBalance({ onMerged }: { onMerged?: () => void }) {
  const { t } = useTranslation()
  const mergeState = useGasStationMerge(onMerged)
  const [confirmOpen, setConfirmOpen] = useState(false)
  if (!mergeState.balance) return null
  const amount = formatFiatAmount(mergeState.balance, { showSign: true })
  const errorMessage =
    mergeState.errorCode === 600010
      ? t('gasStation.mergeFrozen')
      : mergeState.errorCode === 600004
        ? t('gasStation.mergeDebt')
        : mergeState.error
          ? t('gasStation.mergeFailed')
          : null

  return (
    <>
      <Tooltip
        content={t('gasStation.mergeToMainAccount')}
        side="bottom"
        sideOffset={8}
        className="rounded-md bg-[#313141] px-2 py-1.5 text-xs font-normal leading-[18px] text-white"
      >
        <button
          type="button"
          className="mt-3 rounded-lg px-2 py-1 text-sm font-medium leading-[18px] text-[#00D18A] hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          aria-label={t('gasStation.mergeBalance', { amount })}
          disabled={mergeState.merging}
          onClick={() => setConfirmOpen(true)}
        >
          {amount}
        </button>
      </Tooltip>
      <Dialog
        open={confirmOpen}
        onOpenChange={open => {
          if (!mergeState.merging) setConfirmOpen(open)
        }}
      >
        <DialogContent
          position="bottom"
          showCloseButton={false}
          className="gap-0 rounded-none border-0 bg-[#1E1E27] px-4 pb-[19px] pt-[18px] text-white shadow-none"
        >
          <div className="flex h-[34px] items-start justify-between px-1">
            <DialogTitle className="text-lg font-medium leading-[23px]">
              {t('gasStation.confirmMerge')}
            </DialogTitle>
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              disabled={mergeState.merging}
              className="flex size-6 items-center justify-center text-white disabled:opacity-50"
              aria-label={t('gasStation.closeMerge')}
            >
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
                <path
                  d="M1 1 11 11M11 1 1 11"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
          <p className="mt-4 text-sm leading-5 text-[#A7A9AF]">
            {t('gasStation.confirmMergeDetail')}
          </p>
          <p className="mt-3 text-[28px] font-medium leading-9">{amount}</p>
          {errorMessage && (
            <p role="alert" className="mt-3 text-sm text-[#FFB5B5]">
              {errorMessage}
            </p>
          )}
          <button
            type="button"
            disabled={mergeState.merging}
            onClick={() => {
              void mergeState.merge().then(success => {
                if (success) setConfirmOpen(false)
              })
            }}
            className="mt-6 flex h-[45px] w-full items-center justify-center rounded-lg bg-[#00D18A] text-base font-semibold text-black disabled:cursor-not-allowed disabled:opacity-50"
          >
            {mergeState.merging ? t('gasStation.mergingBalance') : t('gasStation.confirmMerge')}
          </button>
        </DialogContent>
      </Dialog>
    </>
  )
}
