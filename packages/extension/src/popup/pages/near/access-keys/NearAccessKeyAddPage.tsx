import { useEffect } from 'react'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { useNavigate } from '@/popup/provider/Router'
import { nearAccessKeysPath } from './access-key-screen'
import { useNearAccessKeyRoute } from './use-near-access-key-route'

export function NearAccessKeyAddPage() {
  const route = useNearAccessKeyRoute()
  const { replace } = useNavigate()
  const { t } = useTranslation(nearAccessKeyMessages)
  useEffect(() => {
    if (!route.scope) return
    replace(`${nearAccessKeysPath(route.scope)}&sheet=add`)
  }, [route.scope, replace])
  if (!route.scope) {
    return (
      <div className="page-container">
        <PageHeader title={t('addKey')} showBack />
        <div className="page-content">
          <InlineError message={t('reopenToContinue')} />
        </div>
      </div>
    )
  }
  return null
}
