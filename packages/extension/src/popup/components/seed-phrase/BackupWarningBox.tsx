import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'

export function BackupWarningBox({
  title,
  children
}: {
  readonly title: ReactNode
  readonly children: ReactNode
}) {
  return (
    <div className="rounded-xl border border-danger/30 bg-danger/[0.08] p-4">
      <div className="mb-3 flex items-center gap-2 text-danger/90">
        <Icon icon="lucide:shield-alert" width={17} height={17} />
        <span className="text-sm font-semibold">{title}</span>
      </div>
      {children}
    </div>
  )
}
