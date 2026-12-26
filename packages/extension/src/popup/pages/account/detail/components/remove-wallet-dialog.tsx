import { useTranslation } from '@/i18n'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'
import { RemoveWalletContent } from '@/popup/components/account/RemoveWalletContent'
import type { WalletBackupVerification } from '@/core/wallet/secret-phrase-backup'

export function RemoveWalletDialog({
  open,
  removing,
  walletId,
  accountId,
  removesLastWallet,
  onOpenChange,
  onRemove,
  onCancel,
  onViewBackup,
  onBusyChange
}: {
  readonly open: boolean
  readonly removing: boolean
  readonly walletId: string
  readonly accountId: string
  readonly removesLastWallet: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onRemove: (verification: WalletBackupVerification) => Promise<void>
  readonly onCancel: () => void
  readonly onViewBackup: () => void
  readonly onBusyChange: (busy: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent position="bottom" closeDisabled={removing}>
        <DialogHeader>
          <DialogTitle>{t('account.removeWallet')}</DialogTitle>
          <DialogDescription className="sr-only">{t('account.verifyPhrase')}</DialogDescription>
        </DialogHeader>
        <RemoveWalletContent
          walletId={walletId}
          accountId={accountId}
          removesLastWallet={removesLastWallet}
          onRemove={onRemove}
          onCancel={onCancel}
          onViewBackup={onViewBackup}
          onBusyChange={onBusyChange}
        />
      </DialogContent>
    </Dialog>
  )
}
