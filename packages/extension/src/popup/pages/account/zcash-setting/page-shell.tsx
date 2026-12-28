import { useTranslation } from '@/i18n'
import { ZcashBirthdayBackupSetting } from '@/popup/components/zcash/ZcashBirthdayBackupSetting'
import { getAccountDisplayName } from '@/lib/format'
import { CopyToast, useCopyToClipboard } from '@/popup/components/common/CopyToast'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { ShieldedAddressHistorySheet } from '@/popup/components/zcash/ShieldedAddressHistorySheet'
import { useResyncZcash } from '@/popup/hooks/useResyncZcash'
import { useBonsaiAddress } from '@/popup/hooks/usePortfolioSnapshot'
import { receivingAddresses } from '@/services/account/account-network-presentation'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { getZcashDerivationPaths } from '@/lib/zcash-derivation'
import { AccountSummary } from './components/account-summary'
import { AddressesSection } from './components/addresses-section'
import { BirthdaySection } from './components/birthday-section'
import { DerivationPaths } from './components/derivation-paths'
import { useBirthday } from './hooks/use-birthday'
import { useCatalog } from './hooks/use-catalog'
import { useShielded } from './hooks/use-shielded'
import { useWalletStore } from '@/store/wallet-store'
import type { AccountData } from '@/types'

export function AccountZcashSettings({
  walletId,
  account
}: {
  walletId: string
  account: AccountData
}) {
  const accountId = account.id
  const isCurrentAccount = useWalletStore(
    state => state.currentWalletId === walletId && state.currentAccountId === accountId
  )
  const accountName = useWalletStore(state =>
    getAccountDisplayName(walletId, accountId, account.name, state.accountDisplayNames)
  )
  const currentAddresses = account.networkAddresses?.[DEFAULT_NETWORK] ?? account.addresses
  const catalog = useCatalog(walletId, accountId)
  const birthday = useBirthday(walletId, accountId, account.birthdayHeight)
  const shielded = useShielded({
    walletId,
    accountId,
    activeAccount: catalog.activeAccount,
    canRotateShielded: catalog.canRotateShielded,
    updateShieldedAddress: catalog.updateShieldedAddress
  })
  const bonsai = useBonsaiAddress(walletId, accountId)
  const { t } = useTranslation()
  const openResyncZcash = useResyncZcash()
  const { copyToClipboard, showToast, isCopied } = useCopyToClipboard()
  const { addresses: orderedAddresses } = receivingAddresses(catalog.network, bonsai)
  const derivationPaths = getZcashDerivationPaths(
    DEFAULT_NETWORK,
    catalog.network?.accountDerivationPath,
    currentAddresses,
    catalog.network?.addresses.find(address => address.scheme === 'zcash-transparent-p2pkh')?.value
  )

  return (
    <div className="page-container">
      <CopyToast show={showToast} />
      <PageHeader title={t('portfolio.zcashSettings')} showBack />
      <ShieldedAddressHistorySheet
        open={shielded.historyOpen}
        onOpenChange={shielded.setHistoryOpen}
        addresses={account.networkShieldedReceiveAddressHistory?.[DEFAULT_NETWORK] ?? []}
        current={currentAddresses}
        disabled={!catalog.activeAccount || shielded.isRotatingShielded}
        selectingAddress={shielded.selectingAddress}
        error={shielded.historyError}
        onSelect={address => void shielded.selectHistoryAddress(address)}
        onCopy={(address, index) => void copyToClipboard(address, `history-${index}`)}
        isCopied={index => isCopied(`history-${index}`)}
      />
      <div className="page-content space-y-3 pt-4">
        <AccountSummary accountName={accountName} network={catalog.network} />
        <BirthdaySection
          {...birthday}
          isCurrentAccount={isCurrentAccount}
          birthdayCopied={isCopied('birthday')}
          onCopyHeight={() => {
            if (birthday.birthdayHeight) {
              void copyToClipboard(String(birthday.birthdayHeight), 'birthday')
            }
          }}
          onResync={() => void openResyncZcash(walletId, accountId, account.birthdayHeight || 0)}
        />
        {catalog.supportsBirthdayBackup && (
          <ZcashBirthdayBackupSetting walletId={walletId} accountId={accountId} />
        )}
        <AddressesSection
          addressLoading={catalog.addressLoading}
          addressError={catalog.addressError}
          network={catalog.network}
          orderedAddresses={orderedAddresses}
          isCurrentAccount={isCurrentAccount}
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
