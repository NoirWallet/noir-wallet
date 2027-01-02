import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { Button } from '@/popup/components/ui/button'
import { WarningBox } from '@/popup/components/ui/WarningBox'
import { SecretTextBlock } from '@/popup/components/secret/SecretTextBlock'
import { CopyFeedbackIcon, CopyToast } from '@/popup/components/common/CopyToast'
import type { AccountNetworkDisplayGroup } from '@/services/account/account-network-presentation'
import type { PrivateKeyExportFormat } from '@/services/wallet/private-key-export'
import { NetworkIcon } from './network-icon'

export function RevealedKey({
  privateKey,
  format,
  visible,
  selectedGroup,
  showToast,
  copied,
  onVisibleChange,
  onCopy
}: {
  readonly privateKey: string
  readonly format: PrivateKeyExportFormat | null
  readonly visible: boolean
  readonly selectedGroup: AccountNetworkDisplayGroup | undefined
  readonly showToast: boolean
  readonly copied: boolean
  readonly onVisibleChange: (visible: boolean) => void
  readonly onCopy: () => void
}) {
  const { t } = useTranslation()
  const network = selectedGroup?.networks[0]
  return (
    <div className="page-container">
      <CopyToast show={showToast} />
      <PageHeader title={t('account.privateKey')} showBack />
      <div className="page-content space-y-5">
        <WarningBox>{t('account.privateKeyWarning')}</WarningBox>
        <SecretTextBlock
          value={privateKey}
          visible={visible}
          onVisibleChange={onVisibleChange}
          formatLabel={format ?? undefined}
          leading={selectedGroup ? <NetworkIcon group={selectedGroup} /> : undefined}
          title={
            network ? (
              <p className="truncate text-sm font-medium">
                {selectedGroup?.family === 'evm' ? 'EVM' : network.chain.displayName}
              </p>
            ) : undefined
          }
        />
      </div>
      <div className="page-footer">
        <Button className="h-[45px] w-full" onClick={onCopy}>
          <CopyFeedbackIcon copied={copied} width={16} height={16} />
          {copied ? t('common.copied') : t('account.copyPrivateKey')}
        </Button>
      </div>
    </div>
  )
}
