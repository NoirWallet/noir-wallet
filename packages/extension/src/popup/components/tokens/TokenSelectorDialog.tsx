import type { ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import { PageHeader } from '../common/PageHeader'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog'

export function TokenSelectorContent({
  title: customTitle,
  onBack,
  children
}: {
  readonly title?: string
  readonly onBack: () => void
  readonly children: ReactNode
}) {
  const { t } = useTranslation()
  const title = customTitle ?? t('common.selectToken')
  return (
    <>
      <DialogTitle className="sr-only">{title}</DialogTitle>
      <PageHeader title={title} showBack onBack={onBack} />
      <div className="flex min-h-0 flex-1 flex-col px-4 pb-2">{children}</div>
    </>
  )
}

export function TokenSelectorDialog({
  open,
  onOpenChange,
  position = 'fullscreen',
  title,
  children
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly position?: 'fullscreen' | 'bottom'
  readonly title?: string
  readonly children: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        position={position}
        fixedHeight={position === 'bottom'}
        scroll="body"
        showCloseButton={false}
        className="gap-0 p-0"
      >
        <DialogDescription className="sr-only">
          {position === 'bottom' ? t('common.modal') : t('common.chooseAsset')}
        </DialogDescription>
        <TokenSelectorContent title={title} onBack={() => onOpenChange(false)}>
          {children}
        </TokenSelectorContent>
      </DialogContent>
    </Dialog>
  )
}
