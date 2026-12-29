import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { useAccountRoute } from '../use-account-route'
import { useCatalog } from './hooks/use-catalog'
import { useExport } from './hooks/use-export'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { InlineError } from '@/popup/components/common/InlineError'
import { Button } from '@/popup/components/ui/button'
import { WalletPasswordField } from '@/popup/components/auth/WalletPasswordField'
import { BitcoinTypePicker, type BitcoinAddressType } from './components/bitcoin-type-picker'
import { NetworkPicker } from './components/network-picker'
import { RevealedKey } from './components/revealed-key'

export function ExportPrivateKey() {
  const { t } = useTranslation()
  const route = useAccountRoute()
  const walletId = route.walletId ?? ''
  const accountId = route.accountId ?? ''
  const catalog = useCatalog(walletId, accountId, route.requestedChain)
  const [bitcoinAddressType, setBitcoinAddressType] = useState<BitcoinAddressType>('p2wpkh')
  const selected = catalog.selectedGroup?.networks[0]
  const exportState = useExport({
    walletId,
    accountId,
    selected,
    bitcoinAddressType,
    footerAction: catalog.footerAction,
    loadAttempt: catalog.loadAttempt
  })

  const error =
    exportState.errorMessage ??
    catalog.catalogError?.message ??
    (catalog.catalogError ? t('account.unavailable') : null)

  if (exportState.privateKey) {
    return (
      <RevealedKey
        privateKey={exportState.privateKey}
        format={exportState.format}
        visible={exportState.visible}
        selectedGroup={catalog.selectedGroup}
        showToast={exportState.showToast}
        copied={exportState.copiedKey === 'default'}
        onVisibleChange={exportState.setVisible}
        onCopy={() => void exportState.copyToClipboard(exportState.privateKey)}
      />
    )
  }

  return (
    <div className="page-container">
      <PageHeader
        title={t(
          catalog.hasNear ? 'nearAccessKey.privateKeyManagement' : 'account.exportPrivateKey'
        )}
        showBack
      />
      <div className="page-content space-y-5">
        <NetworkPicker
          loading={catalog.loading}
          groups={catalog.groups}
          selectedGroupId={catalog.selectedGroup?.id}
          onSelect={catalog.setChainId}
        />
        {selected?.chain.family === 'bitcoin' && (
          <BitcoinTypePicker value={bitcoinAddressType} onChange={setBitcoinAddressType} />
        )}
        <WalletPasswordField
          id="private-key-export-password"
          label={t('account.enterPassword')}
          value={exportState.password}
          placeholder={t('account.walletPassword')}
          onChange={exportState.changePassword}
          onEnter={exportState.submitFooter}
        />
        {catalog.groups.length === 0 && !catalog.loading && !error && (
          <p className="text-sm text-muted">{t('account.noExportableAccount')}</p>
        )}
        {error && (
          <InlineError
            message={error}
            onRetry={catalog.catalogError && !catalog.loading ? catalog.retry : undefined}
          />
        )}
      </div>
      <div className="page-footer">
        <Button
          className="h-[45px] w-full"
          disabled={
            !selected ||
            !exportState.password ||
            exportState.exporting ||
            (catalog.footerAction === 'manage' && selected.chain.family !== 'near')
          }
          isLoading={exportState.exporting}
          onClick={exportState.submitFooter}
        >
          {catalog.footerAction === 'manage' ? 'Manage Private Key' : t('account.revealPrivateKey')}
        </Button>
      </div>
    </div>
  )
}
