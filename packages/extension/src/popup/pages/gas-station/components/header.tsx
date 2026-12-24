import { useTranslation } from '@/i18n'
import { PageHeader } from '../../../components/common/PageHeader'

export function GasStationHeader() {
  const { t } = useTranslation()
  return <PageHeader title={t('gasStation.title')} showBack />
}
