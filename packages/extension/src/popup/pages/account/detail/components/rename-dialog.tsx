import { useTranslation } from '@/i18n'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'
import { Input } from '@/popup/components/ui/input'
import { Button } from '@/popup/components/ui/button'

export function RenameDialog({
  open,
  draft,
  renaming,
  onOpenChange,
  onDraftChange,
  onSave
}: {
  readonly open: boolean
  readonly draft: string
  readonly renaming: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onDraftChange: (value: string) => void
  readonly onSave: () => void
}) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent position="bottom" className="gap-4 p-5">
        <DialogHeader>
          <DialogTitle>{t('account.renameAccount')}</DialogTitle>
        </DialogHeader>
        <Input
          aria-label={t('onboarding.accountName')}
          value={draft}
          maxLength={128}
          onChange={event => onDraftChange(event.target.value)}
        />
        <DialogFooter>
          <Button disabled={!draft.trim()} isLoading={renaming} onClick={onSave}>
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
