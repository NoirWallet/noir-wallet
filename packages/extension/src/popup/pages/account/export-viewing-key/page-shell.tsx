import { CopyToast } from '@/popup/components/common/CopyToast'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { useTranslation } from '@/i18n'
import { Expired } from './components/expired'
import { ExportForm } from './components/export-form'
import type { useExport } from './hooks/use-export'
import type { ReadyExportViewingKeyScope } from './utils/scope'

export function PageShell({
  scope,
  exportState
}: {
  readonly scope: ReadyExportViewingKeyScope
  readonly exportState: ReturnType<typeof useExport>
}) {
  const { t } = useTranslation()

  return (
    <div className="page-container">
      <PageHeader title={t('account.viewingKeyTitle')} showBack />
      {exportState.expired ? (
        <Expired />
      ) : (
        <ExportForm
          accountName={scope.accountName}
          network={scope.network}
          password={exportState.password}
          viewingKey={exportState.viewingKey}
          error={exportState.error}
          exporting={exportState.exporting}
          onPasswordChange={exportState.setPassword}
          onReveal={event => void exportState.reveal(event)}
          onCopy={exportState.copy}
        />
      )}
      <CopyToast
        show={!exportState.expired && exportState.showToast}
        error={exportState.copyFailed}
      />
    </div>
  )
}
