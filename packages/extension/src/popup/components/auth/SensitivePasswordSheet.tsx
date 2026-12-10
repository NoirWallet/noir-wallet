import type { ReactNode } from 'react'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { InlineError } from '@/popup/components/common/InlineError'
import { WalletPasswordField } from '@/popup/components/auth/WalletPasswordField'
import { Button } from '@/popup/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'

export function SensitivePasswordSheet({
  open,
  title,
  notices,
  password,
  errorMessage,
  busy,
  confirmLabel,
  confirmVariant = 'default',
  onPassword,
  onConfirm,
  onClose,
  onBack,
  body
}: {
  readonly open: boolean
  readonly title: string
  readonly notices?: readonly string[]
  readonly password: string
  readonly errorMessage: string | null
  readonly busy: boolean
  readonly confirmLabel?: string
  readonly confirmVariant?: 'default' | 'destructive'
  readonly onPassword: (value: string) => void
  readonly onConfirm: () => void
  readonly onClose: () => void
  readonly onBack?: () => void
  readonly body?: ReactNode
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next && !busy) onClose()
      }}
    >
      <DialogContent
        position="bottom"
        aria-describedby={undefined}
        onBack={onBack}
        backLabel={t('cancel')}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{title}</DialogDescription>
        </DialogHeader>
        {body ?? (
          <form
            className="space-y-4"
            onSubmit={event => {
              event.preventDefault()
              onConfirm()
            }}
          >
            {notices?.map(notice => (
              <p key={notice} className="text-xs text-muted">
                {notice}
              </p>
            ))}
            <WalletPasswordField
              id="sensitive-wallet-password"
              label={t('walletPassword')}
              value={password}
              invalid={errorMessage === t('incorrectPassword')}
              onChange={onPassword}
              onEnter={onConfirm}
            />
            {errorMessage ? <InlineError message={errorMessage} /> : null}
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant="outline" className="h-[45px]" onClick={onClose}>
                {t('cancel')}
              </Button>
              <Button
                type="submit"
                variant={confirmVariant}
                className="h-[45px]"
                disabled={password.length === 0}
                isLoading={busy}
              >
                {confirmLabel ?? t('confirm')}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
