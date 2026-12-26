import { useTranslation } from '@/i18n'
import { AccountNetworkFamilyChoices } from '@/popup/components/account/AccountNetworkFamilyChoices'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { SaveFooter } from './components/save-footer'
import { ZcashHistorySection } from './components/zcash-history-section'
import { useAddressPreviews } from './hooks/use-address-previews'
import { useSave } from './hooks/use-save'
import { useSelection } from './hooks/use-selection'
import type { ReadyNetworksScope } from './hooks/use-scope'

export function PageShell({ scope }: { readonly scope: ReadyNetworksScope }) {
  const { t } = useTranslation()
  const selection = useSelection(scope)
  const previews = useAddressPreviews(scope.walletId, scope.accountId, scope.currentNetwork)
  const save = useSave(scope, selection, previews.refreshAddresses)

  return (
    <div className="page-container">
      <PageHeader
        title={t('account.addNetworksTitle')}
        showBack
        onBack={save.leave}
        backDisabled={save.saving}
      />
      <div className="page-content min-w-0 px-4 pb-4 pt-0">
        <AccountNetworkFamilyChoices
          availableFamilies={scope.available}
          selectedFamilies={selection.selected}
          initialSelectedFamilies={scope.initial}
          variant="management"
          disabled={save.saving}
          requireSelection
          addressPreviews={previews.addressPreviews}
          addressesLoading={previews.addressesLoading}
          hideMissingAddressPreviews
          onChange={selection.changeSelected}
        />
        {selection.choosingZcashHistory && (
          <ZcashHistorySection
            history={selection.history}
            date={selection.date}
            height={selection.height}
            recoveryFloor={selection.recoveryFloor}
            saving={save.saving}
            onHistoryChange={selection.setHistory}
            onDateChange={selection.setDate}
            onHeightChange={selection.setHeight}
          />
        )}
      </div>
      <SaveFooter
        error={selection.error}
        saving={save.saving}
        changed={selection.changed}
        selectedCount={selection.selected.length}
        guideMode={scope.guideMode}
        needsAccountSwitch={
          scope.currentWalletId !== scope.walletId || scope.currentAccountId !== scope.accountId
        }
        onSave={() => void save.save()}
        onLeave={save.leave}
      />
    </div>
  )
}
