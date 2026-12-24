import { useState } from 'react'
import { useTranslation, type MessageKey } from '@/i18n'
import { GasStationDepositDialog } from './deposit-modal/dialog'
import { GasStationDepositButton } from './deposit-modal/button'
import { GasStationHeader } from './components/header'
import { GasStationIndependentAccountHint } from './components/independent-account-hint'
import { GasStationCheckIcon } from './icons/check'
import { GasStationIcon } from './icons/pump'
import { useIndependentAccountHint } from './hooks/use-independent-account-hint'

const benefits: readonly MessageKey[] = [
  'gasStation.benefitNoExtraFees',
  'gasStation.benefitAllNetworks',
  'gasStation.benefitAllWallets',
  'gasStation.benefitAllTransactions'
]

export function GasStationEmpty({ onUpdate }: { onUpdate?: () => void }) {
  const { t } = useTranslation()
  const [depositOpen, setDepositOpen] = useState(false)
  const showIndependentAccountHint = useIndependentAccountHint(true)

  return (
    <>
      <div className="flex h-full min-h-0 w-full flex-col bg-[#12121C] text-white">
        <GasStationHeader />
        <main className="min-h-0 flex-1 overflow-y-auto px-[21px]">
          {showIndependentAccountHint && (
            <div className="mt-4">
              <GasStationIndependentAccountHint />
            </div>
          )}
          <div className="mt-11 flex flex-col items-center">
            <div className="flex size-14 items-center justify-center rounded-full bg-[#00D18A]/20 text-[#00D18A]">
              <GasStationIcon />
            </div>
            <h2 className="mt-5 max-w-[194px] text-center text-lg font-medium leading-[23px]">
              {t('gasStation.emptyTitle')}
            </h2>
          </div>
          <ul className="mt-[35px] space-y-[30px] pl-8">
            {benefits.map(benefit => (
              <li
                key={benefit}
                className="flex items-center gap-[13px] text-sm font-medium leading-[18px]"
              >
                <span className="flex size-[25px] shrink-0 items-center justify-center rounded-full bg-[#00D18A]/20 text-[#00D18A]">
                  <GasStationCheckIcon />
                </span>
                <span>{t(benefit)}</span>
              </li>
            ))}
          </ul>
        </main>
        <div className="flex shrink-0 px-4 pt-4 pb-[19px]">
          <GasStationDepositButton onClick={() => setDepositOpen(true)} />
        </div>
      </div>
      <GasStationDepositDialog
        open={depositOpen}
        onOpenChange={setDepositOpen}
        onUpdate={onUpdate}
      />
    </>
  )
}
