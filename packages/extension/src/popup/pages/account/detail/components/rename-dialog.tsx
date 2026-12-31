import { presentError } from '@/lib/errors'
import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { toast } from '@/store/toast-store'
import type { FullDetailScope } from '../hooks/use-scope'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'
import { Input } from '@/popup/components/ui/input'
import { Button } from '@/popup/components/ui/button'
import { ActionRow } from './action-row'

export function RenameDialog({ scope }: { scope: FullDetailScope }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(scope.accountName)
  const [renaming, setRenaming] = useState(false)

  async function save() {
    if (!scope.walletId || !scope.accountId) return
    setRenaming(true)
    try {
      await zcashWalletRuntimeClient.renameAccount(scope.walletId, scope.accountId, draft.trim())
      setOpen(false)
    } catch (error) {
      toast.error(presentError(error, t, t('account.renameAccountFailed')))
    } finally {
      setRenaming(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <ActionRow
        icon="lucide:pencil-line"
        label={t('common.rename')}
        hover="card"
        onClick={() => {
          setDraft(scope.accountName)
          setOpen(true)
        }}
      />
      <DialogContent position="bottom" className="gap-4 p-5">
        <DialogHeader>
          <DialogTitle>{t('account.renameAccount')}</DialogTitle>
        </DialogHeader>
        <Input
          aria-label={t('onboarding.accountName')}
          value={draft}
          maxLength={128}
          onChange={event => setDraft(event.target.value)}
        />
        <DialogFooter>
          <Button disabled={!draft.trim()} isLoading={renaming} onClick={save}>
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
