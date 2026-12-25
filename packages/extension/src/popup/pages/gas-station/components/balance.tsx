import { useEffect, useState } from 'react'
import { useTranslation } from '@/i18n'
import { formatFiatAmount } from '@/lib/number-format'
import { Popover, PopoverContent, PopoverTrigger } from '@/popup/components/ui/popover'
import { useSettingsStore } from '@/store/settings-store'
import { gasStationNetworkScope } from '@/store/gas-station-store'
import { useGasStationAccountScope } from '../hooks/use-gas-station-account-scope'
import { GasStationIcon } from '../icons/pump'
import { PriorityInfoIcon } from '../icons/priority-info'
import { GasStationMergeBalance } from './merge-balance'

function PriorityUseHelp() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('gasStation.aboutPriorityUse')}
          className="inline-flex size-3.5 shrink-0 items-center justify-center text-[#8B8E93] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          onMouseEnter={() => setOpen(true)}
          onMouseLeave={() => setOpen(false)}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onClick={event => event.preventDefault()}
        >
          <PriorityInfoIcon />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        collisionPadding={16}
        onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={event => event.preventDefault()}
        className="pointer-events-none w-64 max-w-[calc(100vw-2rem)] p-3 text-xs leading-5"
      >
        {t('gasStation.priorityUseHelp')}
      </PopoverContent>
    </Popover>
  )
}

export function GasStationBalance({
  available,
  onMerged
}: {
  available: string
  onMerged?: () => void
}) {
  const { t } = useTranslation()
  const { network, walletId } = useGasStationAccountScope()
  const scope = walletId ? gasStationNetworkScope(network) : null
  const priorityUse = useSettingsStore(state =>
    Boolean(scope && state.gasStationPriorityUseScopes[scope])
  )
  const setPriorityUse = useSettingsStore(state => state.setGasStationPriorityUse)
  const [hydrated, setHydrated] = useState(() => useSettingsStore.persist.hasHydrated())

  useEffect(() => {
    if (useSettingsStore.persist.hasHydrated()) {
      setHydrated(true)
      return
    }
    void useSettingsStore.persist.rehydrate()
    return useSettingsStore.persist.onFinishHydration(() => {
      setHydrated(true)
    })
  }, [])

  return (
    <section className="flex flex-col items-center pt-6">
      <div className="flex size-14 items-center justify-center rounded-full bg-[#00D18A]/20 text-[#00D18A]">
        <GasStationIcon />
      </div>
      <div className="flex items-end">
        <p className="mt-5 text-[32px] font-medium leading-[42px]">
          {formatFiatAmount(available, { showSign: true })}
        </p>
        <div className="mb-1">
          <GasStationMergeBalance onMerged={onMerged} />
        </div>
      </div>
      <h2 className="text-sm font-medium leading-[18px] text-[#A7A9AF]">
        {t('gasStation.gasBalance')}
      </h2>
      <div className="mt-5 flex items-center gap-1">
        <span className="text-xs leading-4">{t('gasStation.priorityUse')}</span>
        <PriorityUseHelp />
        <button
          type="button"
          role="switch"
          aria-checked={priorityUse}
          aria-label={t('gasStation.priorityUse')}
          disabled={!hydrated || !scope}
          onClick={() => {
            if (scope) setPriorityUse(scope, !priorityUse)
          }}
          className={`ml-1 flex h-5 w-8 items-center rounded-full p-0.5 ${
            priorityUse ? 'justify-end bg-[#00D18A]' : 'justify-start bg-white/10'
          } disabled:opacity-60`}
        >
          <span className="size-4 rounded-full bg-white" />
        </button>
      </div>
    </section>
  )
}
