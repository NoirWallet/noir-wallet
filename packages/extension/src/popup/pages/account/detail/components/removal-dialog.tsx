import { useTranslation } from '@/i18n'
import { useNavigate } from '@/popup/provider/Router'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'
import { Button } from '@/popup/components/ui/button'
import { RemoveWalletContent } from '@/popup/components/account/RemoveWalletContent'
import type { useRemoval } from '../hooks/use-removal'
import type { FullDetailScope } from '../hooks/use-scope'

export function RemovalDialog({
  scope,
  removal
}: {
  scope: FullDetailScope
  removal: ReturnType<typeof useRemoval>
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { walletId, accountId } = scope
  const { pending, removing, cancel, execute, onBusyChange } = removal
  const onOpenChange = (open: boolean) => {
    if (!open) cancel()
  }
  if (!pending || pending.kind === 'verify') {
    if (!scope.wallet) return null
    return (
      <Dialog open={Boolean(pending)} onOpenChange={onOpenChange}>
        <DialogContent position="bottom" closeDisabled={removing}>
          <DialogHeader>
            <DialogTitle>{t('account.removeWallet')}</DialogTitle>
            <DialogDescription className="sr-only">{t('account.verifyPhrase')}</DialogDescription>
          </DialogHeader>
          <RemoveWalletContent
            walletId={walletId}
            accountId={accountId}
            removesLastWallet={pending?.removesLastWallet ?? false}
            onRemove={verification => execute(scope, verification)}
            onCancel={cancel}
            onViewBackup={() =>
              navigate(`/view-seed-phrase?walletId=${encodeURIComponent(walletId)}`)
            }
            onBusyChange={onBusyChange}
          />
        </DialogContent>
      </Dialog>
    )
  }
  return (
    <Dialog key="confirm" open onOpenChange={onOpenChange}>
      <DialogContent position="bottom" showCloseButton={false} closeDisabled={removing}>
        <DialogHeader>
          <DialogTitle>{pending.title}</DialogTitle>
          <DialogDescription className="text-foreground/80 text-sm">
            {pending.message}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-2">
          <Button variant="outline" disabled={removing} onClick={cancel}>
            {t('common.cancel')}
          </Button>
          <Button
            className="bg-danger hover:bg-danger/90 text-white"
            isLoading={removing}
            onClick={() => void execute(scope)}
          >
            {t('common.remove')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
