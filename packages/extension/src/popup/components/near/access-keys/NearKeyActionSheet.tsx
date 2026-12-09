import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/popup/components/ui/dialog'
import type { NearKeySheetAction, NearKeySheetActionId } from './types'

const ACTION_ORDER = [
  'set-primary',
  'export',
  'revoke'
] as const satisfies readonly NearKeySheetActionId[]

const ACTION_LABEL = {
  'set-primary': 'setAsPrimary',
  export: 'exportPrivateKey',
  revoke: 'revoke'
} as const satisfies Record<NearKeySheetActionId, keyof typeof nearAccessKeyMessages>

function NearKeyActionSheetContent({
  actions,
  reason
}: {
  readonly actions: readonly NearKeySheetAction[]
  readonly reason?: string
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  const byId = new Map<NearKeySheetActionId, NearKeySheetAction>()
  for (const action of actions) byId.set(action.id, action)
  const visible = ACTION_ORDER.flatMap(id => {
    const action = byId.get(id)
    return action ? [action] : []
  })

  return (
    <>
      <div className="flex flex-col">
        {visible.map(action => (
          <button
            key={action.id}
            type="button"
            disabled={action.disabled}
            onClick={action.onSelect}
            className={cn(
              'flex min-h-12 w-full items-center text-left text-base disabled:cursor-not-allowed disabled:opacity-50',
              action.id === 'revoke' ? 'text-danger' : 'text-foreground'
            )}
          >
            {t(ACTION_LABEL[action.id])}
          </button>
        ))}
      </div>
      {reason ? <p className="text-xs text-muted">{reason}</p> : null}
    </>
  )
}

export function NearKeyActionSheet({
  open,
  onOpenChange,
  actions,
  reason
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly actions: readonly NearKeySheetAction[]
  readonly reason?: string
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  const content = <NearKeyActionSheetContent actions={actions} reason={reason} />
  // Node 测试没有 document。Radix portal 要等 layout effect 才会挂上内容，静态渲染看不到操作。
  // 扩展页面始终有 document，用户看到的仍是底部 Dialog。
  if (typeof document === 'undefined') return open ? content : null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent position="bottom" aria-describedby={undefined}>
        <DialogHeader className="sr-only">
          <DialogTitle>{t('accessKeys')}</DialogTitle>
        </DialogHeader>
        {content}
      </DialogContent>
    </Dialog>
  )
}
