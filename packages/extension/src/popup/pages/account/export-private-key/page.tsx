import { useEffect } from 'react'
import { useTranslation } from '@/i18n'
import { useScope } from './hooks/use-scope'
import { useCatalog } from './hooks/use-catalog'
import { useExport } from './hooks/use-export'
import { PageShell } from './page-shell'

export function ExportPrivateKey() {
  const { t } = useTranslation()
  const { walletId, accountId } = useScope()
  const catalog = useCatalog(walletId, accountId)
  const exportState = useExport({
    walletId,
    accountId,
    selected: catalog.selected,
    bitcoinAddressType: catalog.bitcoinAddressType,
    footerAction: catalog.footerAction
  })

  useEffect(() => {
    exportState.clearError()
  }, [accountId, catalog.loadAttempt, exportState.clearError, walletId])

  const error =
    exportState.errorMessage ??
    catalog.catalogErrorMessage ??
    (catalog.catalogLoadFailed ? t('account.unavailable') : null)

  return (
    <PageShell
      privateKey={exportState.privateKey}
      format={exportState.format}
      visible={exportState.visible}
      selectedGroup={catalog.selectedGroup}
      selected={catalog.selected}
      selectedLabel={catalog.selectedLabel}
      hasNear={catalog.hasNear}
      loading={catalog.loading}
      groups={catalog.groups}
      bitcoinAddressType={catalog.bitcoinAddressType}
      password={exportState.password}
      networksEmpty={catalog.networks.length === 0}
      error={error}
      catalogLoadFailed={catalog.catalogLoadFailed}
      exporting={exportState.exporting}
      footerAction={catalog.footerAction}
      showToast={exportState.showToast}
      copied={exportState.copiedKey === 'default'}
      onSelectChain={catalog.setChainId}
      onBitcoinTypeChange={catalog.setBitcoinAddressType}
      onPasswordChange={exportState.changePassword}
      onRetry={catalog.retry}
      onSubmit={exportState.submitFooter}
      onVisibleChange={exportState.setVisible}
      onCopy={() => void exportState.copyToClipboard(exportState.privateKey)}
    />
  )
}
