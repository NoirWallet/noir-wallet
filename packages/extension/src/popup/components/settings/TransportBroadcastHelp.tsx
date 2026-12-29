import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'

export function TransportBroadcastHelp({ provider }: { provider: string }) {
  const { t } = useTranslation()
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('transport.help', { provider })}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Icon icon="lucide:circle-help" className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        collisionPadding={16}
        className="max-h-[min(28rem,70vh)] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto space-y-3 text-xs leading-5"
      >
        <div>
          <p className="font-medium">{t('transport.aboutTitle', { provider })}</p>
          <p>{t('transport.about', { provider })}</p>
          <p>{t('transport.aboutRouting', { provider })}</p>
        </div>
        <p>{t('transport.privacy', { provider })}</p>
        <p>{t('transport.routing')}</p>
        <p>{t('transport.failurePolicy')}</p>
      </PopoverContent>
    </Popover>
  )
}
