import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { InlineError } from '@/popup/components/common/InlineError'
import { Button } from '@/popup/components/ui/button'
import { WalletPasswordField } from '@/popup/components/auth/WalletPasswordField'
import type { AccountNetworkDisplayGroup } from '@/services/account/account-network-presentation'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type {
  PrivateKeyExportFormat,
  PrivateKeyFooterAction
} from '@/services/wallet/private-key-export'
import { BitcoinTypePicker } from './components/bitcoin-type-picker'
import { NetworkPicker } from './components/network-picker'
import { RevealedKey } from './components/revealed-key'
import type { BitcoinAddressType } from './utils/networks'

export function PageShell({
  privateKey,
  format,
  visible,
  selectedGroup,
  selected,
  selectedLabel,
  hasNear,
  loading,
  groups,
  bitcoinAddressType,
  password,
  networksEmpty,
  error,
  catalogLoadFailed,
  exporting,
  footerAction,
  showToast,
  copied,
  onSelectChain,
  onBitcoinTypeChange,
  onPasswordChange,
  onRetry,
  onSubmit,
  onVisibleChange,
  onCopy
}: {
  readonly privateKey: string
  readonly format: PrivateKeyExportFormat | null
  readonly visible: boolean
  readonly selectedGroup: AccountNetworkDisplayGroup | undefined
  readonly selected: AccountNetworkView | undefined
  readonly selectedLabel: string | undefined
  readonly hasNear: boolean
  readonly loading: boolean
  readonly groups: readonly AccountNetworkDisplayGroup[]
  readonly bitcoinAddressType: BitcoinAddressType
  readonly password: string
  readonly networksEmpty: boolean
  readonly error: string | null
  readonly catalogLoadFailed: boolean
  readonly exporting: boolean
  readonly footerAction: PrivateKeyFooterAction
  readonly showToast: boolean
  readonly copied: boolean
  readonly onSelectChain: (chainId: string) => void
  readonly onBitcoinTypeChange: (type: BitcoinAddressType) => void
  readonly onPasswordChange: (password: string) => void
  readonly onRetry: () => void
  readonly onSubmit: () => void
  readonly onVisibleChange: (visible: boolean) => void
  readonly onCopy: () => void
}) {
  const { t } = useTranslation()

  if (privateKey) {
    return (
      <RevealedKey
        privateKey={privateKey}
        format={format}
        visible={visible}
        selectedGroup={selectedGroup}
        selected={Boolean(selected)}
        selectedLabel={selectedLabel}
        showToast={showToast}
        copied={copied}
        onVisibleChange={onVisibleChange}
        onCopy={onCopy}
      />
    )
  }

  return (
    <div className="page-container">
      <PageHeader
        title={t(hasNear ? 'nearAccessKey.privateKeyManagement' : 'account.exportPrivateKey')}
        showBack
      />
      <div className="page-content space-y-5">
        <NetworkPicker
          loading={loading}
          groups={groups}
          selectedGroupId={selectedGroup?.id}
          onSelect={onSelectChain}
        />
        {selected?.chain.family === 'bitcoin' && (
          <BitcoinTypePicker value={bitcoinAddressType} onChange={onBitcoinTypeChange} />
        )}
        <WalletPasswordField
          id="private-key-export-password"
          label={t('account.enterPassword')}
          value={password}
          placeholder={t('account.walletPassword')}
          onChange={onPasswordChange}
          onEnter={onSubmit}
        />
        {networksEmpty && !loading && !error && (
          <p className="text-sm text-muted">{t('account.noExportableAccount')}</p>
        )}
        {error && (
          <InlineError
            message={error}
            onRetry={catalogLoadFailed && !loading ? onRetry : undefined}
          />
        )}
      </div>
      <div className="page-footer">
        <Button
          className="h-[45px] w-full"
          disabled={
            !selected ||
            !password ||
            exporting ||
            (footerAction === 'manage' && selected.chain.family !== 'near')
          }
          isLoading={exporting}
          onClick={onSubmit}
        >
          {footerAction === 'manage' ? 'Manage Private Key' : t('account.revealPrivateKey')}
        </Button>
      </div>
    </div>
  )
}
