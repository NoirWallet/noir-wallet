import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { SecretTextBlock } from '@/popup/components/secret/SecretTextBlock'
import { WarningBox } from '@/popup/components/ui/WarningBox'
import { Button } from '@/popup/components/ui/button'
import { exportFormatKey } from './access-key-screen'

export function ExportKeySecret({
  privateKey,
  publicKey,
  visible,
  onVisibleChange,
  onCopy
}: {
  readonly privateKey: string
  readonly publicKey: string
  readonly visible: boolean
  readonly onVisibleChange: (visible: boolean) => void
  readonly onCopy: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  const format = exportFormatKey(publicKey)
  return (
    <>
      <div className="page-content space-y-4">
        <WarningBox>{t('exportWarning')}</WarningBox>
        <SecretTextBlock
          value={privateKey}
          visible={visible}
          onVisibleChange={onVisibleChange}
          formatLabel={format ? t(format) : undefined}
        />
      </div>
      <div className="page-footer">
        <Button type="button" className="h-[45px] w-full" onClick={onCopy}>
          {t('copyPrivateKey')}
        </Button>
      </div>
    </>
  )
}
