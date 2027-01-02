import { useTranslation } from '@/i18n'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { Dialog, DialogContent, DialogTitle } from '@/popup/components/ui/dialog'

export function Unavailable({ onLeave }: { readonly onLeave: () => void }) {
  const { t } = useTranslation()
  return (
    <Dialog open onOpenChange={onLeave}>
      <DialogContent position="bottom" aria-describedby={undefined}>
        <DialogTitle>Quantum-Safe</DialogTitle>
        <TransactionNotice message={t('transaction.quantumUnavailable')} />
      </DialogContent>
    </Dialog>
  )
}
