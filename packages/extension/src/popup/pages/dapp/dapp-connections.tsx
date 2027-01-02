import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { DAppConnectionModal } from '@/popup/components/dapp/DAppConnectionModal'

export function DAppConnections() {
  const { t } = useTranslation()
  return (
    <div className="page-container">
      <PageHeader title={t('dapp.connections')} showBack />
      <DAppConnectionModal />
    </div>
  )
}
