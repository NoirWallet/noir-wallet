import type { ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { cn } from '@/lib/utils'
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
  body,
  appearance = 'default',
  layout = 'default',
  frame = 'default'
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
  readonly appearance?: 'default' | 'secret'
  readonly layout?: 'default' | 'choices'
  readonly frame?: 'default' | 'mnemonic'
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  const secret = appearance === 'secret'
  const mnemonic = frame === 'mnemonic' && !secret
  const choices = layout === 'choices' && !secret
  const showBack = choices && Boolean(onBack) && !busy
  const sheetBody = body ?? (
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
        disabled={busy}
        invalid={errorMessage === t('incorrectPassword')}
        onChange={onPassword}
        onEnter={onConfirm}
      />
      {errorMessage ? <InlineError message={errorMessage} /> : null}
      <div className="grid grid-cols-2 gap-2">
        <Button
          type="button"
          variant="outline"
          className="h-[45px]"
          disabled={busy}
          onClick={onClose}
        >
          {t('cancel')}
        </Button>
        <Button
          type="submit"
          variant={confirmVariant}
          className="h-[45px]"
          disabled={password.length === 0 || busy}
          isLoading={busy}
        >
          {confirmLabel ?? t('confirm')}
        </Button>
      </div>
    </form>
  )
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next && !busy) onClose()
      }}
    >
      <DialogContent
        position="bottom"
        scroll={secret || mnemonic ? 'body' : 'content'}
        showCloseButton={!secret}
        closeDisabled={busy}
        overlayClassName={secret ? 'bg-black/50 backdrop-blur-none' : undefined}
        className={
          secret
            ? 'gap-0 rounded-t-[20px] border-0 bg-[#1E1E27] !px-4 !pt-[14px] !pb-[55px] shadow-none'
            : mnemonic
              ? 'gap-3 !px-4 !pt-3.5 !pb-5'
              : choices
                ? 'px-3'
                : undefined
        }
        style={
          secret
            ? { maxHeight: 'calc(100% - 16px)' }
            : mnemonic
              ? { height: 'calc(100% - 16px)', maxHeight: 'calc(100% - 16px)' }
              : undefined
        }
        aria-describedby={undefined}
        onBack={busy ? undefined : onBack}
        backLabel={t('cancel')}
      >
        {secret ? (
          <button
            type="button"
            className="absolute top-[18px] right-[19px] z-10 flex size-6 items-start justify-end focus-visible:outline-2 focus-visible:outline-ring"
            onClick={onClose}
          >
            <Icon icon="lucide:x" width={12} height={12} className="text-white" />
            <span className="sr-only">Close</span>
          </button>
        ) : null}
        <DialogHeader className={secret || choices || mnemonic ? 'shrink-0 text-left' : undefined}>
          <DialogTitle
            className={cn(
              secret
                ? 'text-base font-bold leading-[21px]'
                : choices || mnemonic
                  ? 'text-base font-medium'
                  : undefined,
              showBack && 'pl-10'
            )}
          >
            {title}
          </DialogTitle>
          <DialogDescription className="sr-only">{title}</DialogDescription>
        </DialogHeader>
        <div className={cn('min-w-0', mnemonic && 'flex min-h-0 flex-1 flex-col')}>{sheetBody}</div>
      </DialogContent>
    </Dialog>
  )
}
