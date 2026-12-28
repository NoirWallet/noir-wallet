import { useTranslation } from '@/i18n'
import { Button } from '@/popup/components/ui/button'
import { Checkbox } from '@/popup/components/ui/checkbox'
import type { NearAccessKeyCardModel } from './access-key-screen'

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
