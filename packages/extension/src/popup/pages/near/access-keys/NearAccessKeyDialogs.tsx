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
import { NearKeyOpProgress } from '@/popup/components/near/access-keys/NearKeyOpProgress'
import type { NearAccessKeyOpPhaseName } from './access-key-client'
import type { NearAccessKeyCopyKey } from './access-key-client'
import type { NearAccessKeyCardModel } from './access-key-screen'
import { revokeNoticeKeys, setPrimaryNoticeKeys } from './access-key-screen'

export function SetPrimaryDialogBody({
  card,
  phase,
  password,
  errorKey,
  busy,
  onPassword,
  onCancel,
  onConfirm
}: {
  readonly card: NearAccessKeyCardModel
  readonly phase: 'form' | NearAccessKeyOpPhaseName
  readonly password: string
  readonly errorKey: NearAccessKeyCopyKey | null
  readonly busy: boolean
  readonly onPassword: (value: string) => void
  readonly onCancel: () => void
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  if (phase === 'adding' || phase === 'confirming') return <NearKeyOpProgress phase={phase} />
  return (
    <form
      className="space-y-4"
      onSubmit={event => {
        event.preventDefault()
      }}
    >
      {setPrimaryNoticeKeys(card).map(key => (
        <p key={key} className="text-xs text-muted">
          {t(key)}
        </p>
      ))}
      <WalletPasswordField
        id="near-set-primary-password"
        label={t('walletPassword')}
        value={password}
        invalid={errorKey === 'incorrectPassword'}
        onChange={onPassword}
        onEnter={onConfirm}
      />
      {errorKey ? <InlineError message={t(errorKey)} /> : null}
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" className="h-[45px]" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button
          type="button"
          className="h-[45px]"
          disabled={password.length === 0}
          isLoading={busy}
          onClick={onConfirm}
        >
          {t('confirm')}
        </Button>
      </div>
    </form>
  )
}

export function NearSetPrimaryDialog({
  card,
  open,
  onOpenChange,
  phase,
  password,
  errorKey,
  busy,
  onPassword,
  onConfirm
}: {
  readonly card: NearAccessKeyCardModel | null
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly phase: 'form' | NearAccessKeyOpPhaseName
  readonly password: string
  readonly errorKey: NearAccessKeyCopyKey | null
  readonly busy: boolean
  readonly onPassword: (value: string) => void
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent position="bottom" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('setAsPrimary')}</DialogTitle>
          <DialogDescription className="sr-only">{t('setAsPrimary')}</DialogDescription>
        </DialogHeader>
        {card ? (
          <SetPrimaryDialogBody
            card={card}
            phase={phase}
            password={password}
            errorKey={errorKey}
            busy={busy}
            onPassword={onPassword}
            onCancel={() => onOpenChange(false)}
            onConfirm={onConfirm}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export function NearRevokeDialog({
  card,
  open,
  onOpenChange,
  password,
  errorKey,
  busy,
  onPassword,
  onConfirm
}: {
  readonly card: NearAccessKeyCardModel | null
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly password: string
  readonly errorKey: NearAccessKeyCopyKey | null
  readonly busy: boolean
  readonly onPassword: (value: string) => void
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent position="bottom" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('revoke')}</DialogTitle>
          <DialogDescription className="sr-only">{t('revoke')}</DialogDescription>
        </DialogHeader>
        {card ? (
          <form
            className="space-y-4"
            onSubmit={event => {
              event.preventDefault()
            }}
          >
            {revokeNoticeKeys(card).map(key => (
              <p key={key} className="text-xs text-muted">
                {t(key)}
              </p>
            ))}
            <WalletPasswordField
              id="near-revoke-password"
              label={t('walletPassword')}
              value={password}
              invalid={errorKey === 'incorrectPassword'}
              onChange={onPassword}
              onEnter={onConfirm}
            />
            {errorKey ? <InlineError message={t(errorKey)} /> : null}
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-[45px]"
                onClick={() => onOpenChange(false)}
              >
                {t('cancel')}
              </Button>
              <Button
                type="button"
                variant="destructive"
                className="h-[45px]"
                disabled={password.length === 0}
                isLoading={busy}
                onClick={onConfirm}
              >
                {t('revoke')}
              </Button>
            </div>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
