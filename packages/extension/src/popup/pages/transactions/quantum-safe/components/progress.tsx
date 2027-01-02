import { Icon } from '@iconify/react'
import type { ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'

export function MigrationProgress({
  shield,
  submitted,
  uncertain,
  children
}: {
  readonly shield: boolean
  readonly submitted: boolean
  readonly uncertain: boolean
  readonly children: ReactNode
}) {
  const { t } = useTranslation()
  const steps = [
    t('transaction.buildMigration'),
    t(shield ? 'transaction.signShielded' : 'transaction.signLegacy'),
    t('transaction.broadcastZcash'),
    t('transaction.waitConfirmation')
  ]
  return (
    <ol className="mx-auto mt-8 max-w-[264px] space-y-7 text-sm font-medium">
      {steps.map((label, index) => {
        const complete = submitted && index < 3
        const current = index === (submitted ? 3 : uncertain ? 2 : 0)
        return (
          <li key={label} className="grid grid-cols-[24px_1fr] items-center gap-x-3">
            <span
              className={cn(
                'grid size-6 place-items-center rounded-full bg-foreground/10',
                (complete || current) && 'bg-primary/15 text-primary'
              )}
            >
              {complete ? (
                <Icon icon="lucide:check" />
              ) : (
                current && <Icon icon="lucide:loader-circle" className="animate-spin" />
              )}
            </span>
            {label}
            {index === steps.length - 1 && children && (
              <div className="col-start-2">{children}</div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
