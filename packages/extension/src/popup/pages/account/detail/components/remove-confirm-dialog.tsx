import { useTranslation } from '@/i18n'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'
import { Button } from '@/popup/components/ui/button'
import type { AccountRemovalPhase } from '../utils/scope'
import type { RemovalConfirmView } from '../hooks/use-removal'

export function RemoveConfirmDialog({
  confirm,
  phase,
  removing,
  onOpenChange,
  onCancel,
  onConfirm
}: {
  readonly confirm: RemovalConfirmView
  readonly phase: AccountRemovalPhase
  readonly removing: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onCancel: () => void
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation()
  return (
    <Dialog open={phase === 'confirming' || removing} onOpenChange={onOpenChange}>
      <DialogContent position="bottom" showCloseButton={false} closeDisabled={removing}>
        <DialogHeader>
          <DialogTitle>{confirm.title}</DialogTitle>
          <DialogDescription className="text-foreground/80 text-sm">
            {confirm.message}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-2">
          <Button variant="outline" disabled={removing} onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button
            className="bg-danger hover:bg-danger/90 text-white"
            isLoading={removing}
            onClick={onConfirm}
          >
            {t('common.remove')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
