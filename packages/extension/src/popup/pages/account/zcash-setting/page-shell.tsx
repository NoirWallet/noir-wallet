import { useTranslation } from '@/i18n'
import { CopyToast, useCopyToClipboard } from '@/popup/components/common/CopyToast'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { ShieldedAddressHistorySheet } from '@/popup/components/zcash/ShieldedAddressHistorySheet'
import { useResyncZcash } from '@/popup/hooks/useResyncZcash'
import { receivingAddresses } from '@/services/account/account-network-presentation'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { getZcashDerivationPaths } from '@/lib/zcash-derivation'
import { AccountSummary } from './components/account-summary'
import { AddressesSection } from './components/addresses-section'
import { BirthdaySection } from './components/birthday-section'
import { DerivationPaths } from './components/derivation-paths'
import type { useBirthday } from './hooks/use-birthday'
import type { useCatalog } from './hooks/use-catalog'
import type { useShielded } from './hooks/use-shielded'
import type { ReadyZcashSettingsScope } from './utils/scope'

export function PageShell({
  scope,
  catalog,
  birthday,
  shielded,
  bonsai
}: {
  readonly scope: ReadyZcashSettingsScope
  readonly catalog: ReturnType<typeof useCatalog>
  readonly birthday: ReturnType<typeof useBirthday>
  readonly shielded: ReturnType<typeof useShielded>
  readonly bonsai: string | undefined
}) {
  const { t } = useTranslation()
  const openResyncZcash = useResyncZcash()
  const { copyToClipboard, showToast, isCopied } = useCopyToClipboard()
  const { addresses: orderedAddresses } = receivingAddresses(catalog.network, bonsai)
  const derivationPaths = getZcashDerivationPaths(
    DEFAULT_NETWORK,
    catalog.network?.accountDerivationPath,
    scope.currentAddresses,
    catalog.network?.addresses.find(address => address.scheme === 'zcash-transparent-p2pkh')?.value
  )

  return (
    <div className="page-container">
      <CopyToast show={showToast} />
      <PageHeader title={t('portfolio.zcashSettings')} showBack />
      <ShieldedAddressHistorySheet
        open={shielded.historyOpen}
        onOpenChange={shielded.setHistoryOpen}
        addresses={scope.shieldedAddresses}
        current={scope.currentAddresses}
        disabled={!catalog.activeAccount || shielded.isRotatingShielded}
        selectingAddress={shielded.selectingAddress}
        error={shielded.historyError}
        onSelect={address => void shielded.selectHistoryAddress(address)}
        onCopy={(address, index) => void copyToClipboard(address, `history-${index}`)}
        isCopied={index => isCopied(`history-${index}`)}
      />
      <div className="page-content space-y-3 pt-4">
        <AccountSummary accountName={scope.accountName} network={catalog.network} />
        <BirthdaySection
          birthdayLoading={birthday.birthdayLoading}
          birthdayDate={birthday.birthdayDate}
          birthdayHeight={birthday.birthdayHeight}
          isCurrentAccount={scope.isCurrentAccount}
          birthdayCopied={isCopied('birthday')}
          onCopyHeight={() => {
            if (birthday.birthdayHeight) {
              void copyToClipboard(String(birthday.birthdayHeight), 'birthday')
            }
          }}
          onResync={() =>
            void openResyncZcash(
              scope.wallet.id,
              scope.account.id,
              scope.account.birthdayHeight || 0
            )
          }
        />
        <AddressesSection
          addressLoading={catalog.addressLoading}
          addressError={catalog.addressError}
          network={catalog.network}
          orderedAddresses={orderedAddresses}
          isCurrentAccount={scope.isCurrentAccount}
          activeAccount={catalog.activeAccount}
          canRotateShielded={catalog.canRotateShielded}
          isRotatingShielded={shielded.isRotatingShielded}
          selectingAddress={shielded.selectingAddress}
          waitingForSync={shielded.waitingForSync}
          rotationError={shielded.rotationError}
          isCopied={isCopied}
          onCopyAddress={(address, scheme) => void copyToClipboard(address, `zcash-${scheme}`)}
          onRotate={() => void shielded.rotateShieldedAddress()}
          onOpenHistory={shielded.openHistory}
        />
        {derivationPaths.account && (
          <DerivationPaths
            accountPath={derivationPaths.account}
            transparentPath={derivationPaths.transparent}
            accountPathCopied={isCopied('account-path')}
            transparentPathCopied={isCopied('transparent-path')}
            onCopyAccountPath={() => void copyToClipboard(derivationPaths.account!, 'account-path')}
            onCopyTransparentPath={() =>
              void copyToClipboard(derivationPaths.transparent!, 'transparent-path')
            }
          />
        )}
      </div>
    </div>
  )
}
