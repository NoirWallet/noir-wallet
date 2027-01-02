import { useEffect } from 'react'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { useTranslation } from '@/i18n'
import { useNavigate } from '@/popup/provider/Router'
import { nearAccessKeysPath } from './access-key-screen'
import { useNearAccessKeyRoute } from './use-near-access-key-route'

export function NearAccessKeyAddPage() {
  return <NearAccessKeySheetEntry sheet="add" />
}

export function NearAccessKeySheetEntry({ sheet }: { sheet: 'add' | 'import' }) {
  const route = useNearAccessKeyRoute()
  const { replace } = useNavigate()
  const { t } = useTranslation()
  useEffect(() => {
    if (!route.scope) return
    replace(`${nearAccessKeysPath(route.scope)}&sheet=${sheet}`)
  }, [route.scope, replace, sheet])
  if (!route.scope) {
    return (
      <div className="page-container">
        <PageHeader
          title={t(sheet === 'add' ? 'nearAccessKey.addKey' : 'nearAccessKey.importKey')}
          showBack
        />
        <div className="page-content">
          <InlineError message={t('nearAccessKey.reopenToContinue')} />
        </div>
      </div>
    )
  }
  return null
}
