import { useTranslation } from '@/i18n'
import { Button } from '@/popup/components/ui/button'
import { nearOpenImportedAccountText } from '@/popup/components/near/near-account-ui-model'
import type { PrivateKeyAddressPreview } from '@/services/wallet/private-key-preview'

export function ImportFooter({
  preview,
  selectedAccountCount,
  showingNearAccounts,
  disabled,
  loading,
  submitting,
  openTarget,
  onSubmit,
  onOpenImportedAccount
}: {
  readonly preview: PrivateKeyAddressPreview | null
  readonly selectedAccountCount: number
  readonly showingNearAccounts: boolean
  readonly disabled: boolean
  readonly loading: boolean
  readonly submitting: boolean
  readonly openTarget: {
    readonly walletId: string
    readonly accountId: string
    readonly label: string
  } | null
  readonly onSubmit: () => void
  readonly onOpenImportedAccount: () => void
}) {
  const { t } = useTranslation()

  return (
    <div className="page-footer flex flex-col gap-1">
      <Button
        size={showingNearAccounts ? 'default' : 'wallet'}
        className="h-[45px] w-full"
        disabled={disabled}
        isLoading={loading}
        onClick={onSubmit}
      >
        {preview && preview.nearDiscovery && selectedAccountCount > 1
          ? `Import ${selectedAccountCount} wallets`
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
          onClick={onOpenImportedAccount}
        >
          {t('onboarding.nearOpenImportedAccount', {
            account: nearOpenImportedAccountText(openTarget.label)
          })}
        </Button>
      )}
    </div>
  )
}
