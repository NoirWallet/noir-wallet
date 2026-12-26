import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { CopyFeedbackIcon } from '@/popup/components/common/CopyToast'
import { useZcashFundingLabels } from '@/popup/components/zcash/ZcashFundingBadge'
import { accountNetworkAddressLabel } from '@/services/account/account-network-presentation'
import type {
  AccountNetworkAddressView,
  AccountNetworkView
} from '@/services/account/account-networks-client'
import type { AddressQrTarget } from '../utils/qr'

export function AddressActionButtons({
  copyLabel,
  copyTitle = copyLabel,
  qrLabel,
  qrTitle = 'Show QR code',
  copied = false,
  onCopy,
  onShowQr
}: {
  readonly copyLabel: string
  readonly copyTitle?: string
  readonly qrLabel: string
  readonly qrTitle?: string
  readonly copied?: boolean
  readonly onCopy: () => void
  readonly onShowQr: () => void
}) {
  const buttonClass =
    'wallet-interactive flex size-[26px] items-center justify-center rounded-md text-muted hover:bg-white/10 hover:text-foreground active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2'
  return (
    <div className="ml-auto flex shrink-0 items-center">
      <button
        type="button"
        aria-label={copyLabel}
        title={copyTitle}
        className={buttonClass}
        onClick={onCopy}
      >
        <CopyFeedbackIcon copied={copied} width={17} />
      </button>
      <button
        type="button"
        aria-label={qrLabel}
        title={qrTitle}
        className={buttonClass}
        onClick={onShowQr}
      >
        <Icon icon="lucide:qr-code" width={17} height={17} />
      </button>
    </div>
  )
}

export function AddressActions({
  network,
  address,
  displayName,
  onCopy,
  isCopied,
  onShowQr
}: {
  readonly network: AccountNetworkView
  readonly address: AccountNetworkAddressView
  readonly displayName?: string
  readonly onCopy: (address: string, key: string) => void
  readonly isCopied: (key: string) => boolean
  readonly onShowQr: (target: AddressQrTarget) => void
}) {
  const labels = useZcashFundingLabels()
  const { t } = useTranslation()
  const type =
    network.chain.family === 'evm'
      ? t('portfolio.addressModePublic')
      : accountNetworkAddressLabel(network, address, labels)
  const networkName = displayName ?? network.chain.displayName
  const copyLabel = t('portfolio.copyTypedAddress', { network: networkName, type })
  const copyKey = `${network.chain.id}-${address.scheme}`
  return (
    <AddressActionButtons
      copyLabel={copyLabel}
      qrLabel={t('portfolio.showTypedAddressQr', { network: networkName, type })}
      qrTitle={t('portfolio.showQr')}
      copied={isCopied(copyKey)}
      onCopy={() => onCopy(address.value, copyKey)}
      onShowQr={() => onShowQr({ network, address, displayName })}
    />
  )
}
