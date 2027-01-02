import { Icon } from '@iconify/react'
import { PRIVATE_KEY_IMPORT_MAX_CHARACTERS } from '@/core/keyring/application/private-key-import-detection'
import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { nearOpenImportedAccountText } from '@/popup/components/near/near-account-ui-model'
import { Button } from '@/popup/components/ui/button'
import { Input } from '@/popup/components/ui/input'
import { AddressPreview } from './components/address-preview'
import { FamilyCard } from './components/family-card'
import { NearDiscovery } from './components/near-discovery'
import { useImport } from './hooks/use-import'

export function ImportPrivateKey() {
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
    openImportedAccount,
    returnToPrivateKey,
    changePreviewFamily
  } = useImport()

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
          <div>
            <label htmlFor="private-key-value" className="mb-5 block text-sm leading-5 text-muted">
              {t('account.privateKey')}
            </label>
            <div className="relative">
              <textarea
                id="private-key-value"
                value={privateKey}
                maxLength={PRIVATE_KEY_IMPORT_MAX_CHARACTERS}
                spellCheck={false}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                disabled={previewing || submitting}
                onChange={event => changePrivateKey(event.target.value)}
                placeholder={t('account.enterPrivateKey')}
                className={cn(
                  'block h-[142px] w-full resize-none overflow-y-auto rounded-lg border-0 bg-popover px-3 py-3 pr-10 text-sm leading-5 placeholder:text-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
                  !visible && privateKey && '[-webkit-text-security:disc]'
                )}
              />
              {privateKey && (
                <button
                  type="button"
                  aria-label={visible ? t('account.hidePrivateKey') : t('account.showPrivateKey')}
                  onClick={() => setVisible(!visible)}
                  className="absolute right-2 top-2 flex size-7 items-center justify-center rounded text-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/60"
                >
                  <Icon icon={visible ? 'lucide:eye-off' : 'lucide:eye'} width={18} height={18} />
                </button>
              )}
            </div>
          </div>
        )}
        {preview && !preview.nearDiscovery && (
          <div>
            <label htmlFor="private-key-wallet-name" className="mb-2 block text-sm text-muted">
              {t('account.walletName')}
            </label>
            <Input
              id="private-key-wallet-name"
              value={displayName}
              maxLength={128}
              onChange={event => changeDisplayName(event.target.value)}
              className="h-[46px] rounded-xl"
            />
          </div>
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
          />
        )}
        {preview && !preview.nearDiscovery && (
          <AddressPreview preview={preview} onChangeFamily={changePreviewFamily} />
        )}
        {error && (
          <p className={cn('text-sm text-danger', showingNearAccounts && 'mt-3')}>{error}</p>
        )}
      </div>
      <div className="page-footer flex flex-col gap-1">
        <Button
          size={showingNearAccounts ? 'default' : 'wallet'}
          className="h-[45px] w-full"
          disabled={footerDisabled}
          isLoading={previewing || submitting}
          onClick={() => void (preview ? submit() : previewKey())}
        >
          {showingNearAccounts && selectedAccountIds.length > 1
            ? `Import ${selectedAccountIds.length} wallets`
            : preview
              ? t('onboarding.importWallet')
              : t('common.confirm')}
        </Button>
        {openTarget && (
          <Button
            type="button"
            variant="link"
            className="h-auto w-full"
            disabled={submitting}
            title={openTarget.label}
            onClick={() => void openImportedAccount()}
          >
            {t('onboarding.nearOpenImportedAccount', {
              account: nearOpenImportedAccountText(openTarget.label)
            })}
          </Button>
        )}
      </div>
    </div>
  )
}
