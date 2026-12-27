import { useTranslation } from '@/i18n'
import { InlineError } from '@/popup/components/common/InlineError'
import { WalletPasswordField } from '@/popup/components/auth/WalletPasswordField'
import { Button } from '@/popup/components/ui/button'
import { Checkbox } from '@/popup/components/ui/checkbox'
import { NearKeyOpProgress } from '@/popup/components/near/access-keys/NearKeyOpProgress'
import type { NearAccessKeyOpPhaseName } from '@/services/chains/near/near-access-key-client'
import type { NearAccessKeyCopyKey } from '@/services/chains/near/near-access-key-client'
import type { NearAccessKeyCardModel } from './access-key-screen'
import { setPrimaryNoticeKeys } from './access-key-screen'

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
  const { t } = useTranslation()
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
          {t(`nearAccessKey.${key}`)}
        </p>
      ))}
      <WalletPasswordField
        id="near-set-primary-password"
        label={t('nearAccessKey.walletPassword')}
        value={password}
        invalid={errorKey === 'incorrectPassword'}
        onChange={onPassword}
        onEnter={onConfirm}
      />
      {errorKey ? <InlineError message={t(`nearAccessKey.${errorKey}`)} /> : null}
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" className="h-[45px]" onClick={onCancel}>
          {t('nearAccessKey.cancel')}
        </Button>
        <Button
          type="button"
          className="h-[45px]"
          disabled={password.length === 0}
          isLoading={busy}
          onClick={onConfirm}
        >
          {t('nearAccessKey.confirm')}
        </Button>
      </div>
    </form>
  )
}

export function RevokeConfirmBody({
  card,
  acknowledged,
  onAcknowledged,
  onCancel,
  onConfirm
}: {
  readonly card: NearAccessKeyCardModel
  readonly acknowledged: boolean
  readonly onAcknowledged: (value: boolean) => void
  readonly onCancel: () => void
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation()
  const ack = card.recovery?.ack
  return (
    <div className="space-y-4">
      <p className="text-sm text-foreground">{t('nearAccessKey.revokeConfirmBody')}</p>
      <p className="text-sm text-danger">{t('nearAccessKey.revokeConfirmWarning')}</p>
      {card.otherWalletPrimary ? (
        <p className="text-sm text-muted">{t('nearAccessKey.otherWalletPrimaryWarning')}</p>
      ) : null}
      {ack ? (
        <label className="flex items-start gap-2 text-left">
          <Checkbox
            checked={acknowledged}
            onCheckedChange={value => onAcknowledged(value === true)}
          />
          <span className="min-w-0 text-sm text-warning">{t(`nearAccessKey.${ack}`)}</span>
        </label>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" className="h-[45px]" onClick={onCancel}>
          {t('nearAccessKey.cancel')}
        </Button>
        <Button
          type="button"
          variant="destructive"
          className="h-[45px]"
          disabled={ack !== undefined && !acknowledged}
          onClick={onConfirm}
        >
          {t('nearAccessKey.removeKey')}
        </Button>
      </div>
    </div>
  )
}
