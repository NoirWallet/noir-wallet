import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { AddressPreview } from './components/address-preview'
import { FamilyCard } from './components/family-card'
import { ImportFooter } from './components/import-footer'
import { KeyField } from './components/key-field'
import { NearDiscovery } from './components/near-discovery'
import { WalletNameField } from './components/wallet-name-field'
import type { useImport } from './hooks/use-import'

export function PageShell({ importState }: { readonly importState: ReturnType<typeof useImport> }) {
  const { t } = useTranslation()
  const {
    privateKey,
    displayName,
    visible,
    preview,
    selectedAccountIds,
    previewing,
    submitting,
    error,
    detection,
    chainFamily,
    familyOverride,
    showFamilyPicker,
    networkMode,
    showingNearAccounts,
    openTarget,
    footerDisabled,
    goBack,
    changePrivateKey,
    changeDisplayName,
    setVisible,
    setShowFamilyPicker,
    setSelectedAccountIds,
    chooseFamily,
    previewKey,
    submit,
    refreshNearPreview,
    useImplicitAccount,
    openImportedAccount,
    returnToPrivateKey,
    changePreviewFamily
  } = importState

  return (
    <div className="page-container">
      <PageHeader
        title={t(
          showingNearAccounts ? 'onboarding.nearAccountKindLabel' : 'account.importPrivateKey'
        )}
        showBack
        onBack={showingNearAccounts ? returnToPrivateKey : goBack}
      />
      <div
        className={
          showingNearAccounts ? 'page-content px-4 pb-5 pt-4' : 'page-content space-y-5 !pt-8'
        }
      >
        {!preview && (
          <KeyField
            privateKey={privateKey}
            visible={visible}
            disabled={previewing || submitting}
            onChange={changePrivateKey}
            onVisibleChange={setVisible}
          />
        )}
        {preview && !preview.nearDiscovery && (
          <WalletNameField displayName={displayName} onChange={changeDisplayName} />
        )}
        {privateKey.trim() && !preview && (
          <FamilyCard
            detection={detection}
            familyOverride={familyOverride}
            chainFamily={chainFamily}
            networkMode={networkMode}
            showFamilyPicker={showFamilyPicker}
            onTogglePicker={() => setShowFamilyPicker(value => !value)}
            onChooseFamily={chooseFamily}
          />
        )}
        {preview?.nearDiscovery && (
          <NearDiscovery
            preview={preview}
            selectedAccountIds={selectedAccountIds}
            networkMode={networkMode}
            onSelectedAccountIdsChange={setSelectedAccountIds}
            onRetry={refreshNearPreview}
            onUseImplicitAccount={useImplicitAccount}
          />
        )}
        {preview && !preview.nearDiscovery && (
          <AddressPreview preview={preview} onChangeFamily={changePreviewFamily} />
        )}
        {error && (
          <p className={cn('text-sm text-danger', showingNearAccounts && 'mt-3')}>{error}</p>
        )}
      </div>
      <ImportFooter
        preview={preview}
        selectedAccountCount={selectedAccountIds.length}
        showingNearAccounts={showingNearAccounts}
        disabled={footerDisabled}
        loading={previewing || submitting}
        submitting={submitting}
        openTarget={openTarget}
        onSubmit={() => {
          void (preview ? submit() : previewKey())
        }}
        onOpenImportedAccount={() => {
          void openImportedAccount()
        }}
      />
    </div>
  )
}
