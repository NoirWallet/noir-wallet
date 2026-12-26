import { useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { LegacyAddressToggle } from '@/popup/components/zcash/ZcashFundingBadge'
import {
  accountNetworkAddressLabel,
  accountNetworkIconChain,
  accountNetworkLabel,
  receivingAddresses
} from '@/services/account/account-network-presentation'
import type {
  AccountNetworkAddressView,
  AccountNetworkView
} from '@/services/account/account-networks-client'
import { cn } from '@/lib/utils'
import type { AddressMode } from '../utils/scope'
import type { AddressQrTarget } from '../utils/qr'
import { AddressActionButtons, AddressActions } from './address-actions'
import { AddressRow } from './address-row'
import { AddressValue } from './address-value'
import { PrivateAddressRisk } from './private-address-risk'

export function NetworkGroup({
  network,
  bonsai,
  preferredReceiveScheme,
  mode,
  onCopy,
  isCopied,
  onCopyPrivateExecution,
  onShowQr,
  onOpenSettings
}: {
  readonly network: AccountNetworkView
  readonly mode: AddressMode
  readonly bonsai?: string
  readonly preferredReceiveScheme?: AccountNetworkAddressView['scheme']
  readonly onCopy: (address: string, key: string) => void
  readonly isCopied: (key: string) => boolean
  readonly onCopyPrivateExecution: (address: string) => void
  readonly onShowQr: (target: AddressQrTarget) => void
  readonly onOpenSettings?: () => void
}) {
  const { t } = useTranslation()
  const [legacyExpanded, setLegacyExpanded] = useState(false)
  const { addresses, preferredAddress, legacyToggleAddress } = receivingAddresses(
    network,
    bonsai,
    legacyExpanded,
    preferredReceiveScheme
  )
  const privateExecutionAddress = mode === 'private' ? network.privateExecutionAddress : undefined
  const displayName = accountNetworkLabel(network)
  const singleAddress = addresses.length === 1 ? addresses[0] : null
  const singleBitcoinType =
    singleAddress && network.chain.family === 'bitcoin'
      ? accountNetworkAddressLabel(network, singleAddress)
      : null

  const icon = (
    <ChainIcon
      chain={accountNetworkIconChain(network)}
      width={32}
      height={32}
      className="shrink-0 rounded-lg"
    />
  )

  if (mode === 'private' && network.chain.family !== 'zcash') {
    if (!privateExecutionAddress || !addresses.length) return null
    return (
      <section
        className="flex min-h-[72px] min-w-0 items-center gap-[13px] border-b border-border/40 py-2"
        aria-label={t('portfolio.typedAddress', { network: displayName, type: 'Incognito' })}
      >
        {icon}
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-1.5 text-base font-medium leading-[21px] text-foreground">
            <span className="truncate">{displayName}</span>
            <span className="shrink-0 rounded bg-private/15 px-1.5 py-0.5 text-xs text-private">
              Incognito
            </span>
            <PrivateAddressRisk />
          </h2>
          <AddressValue
            value={privateExecutionAddress}
            className="mt-0.5 block text-xs leading-4 text-muted"
          />
        </div>
        <AddressActionButtons
          copyLabel={t('portfolio.copyTypedAddress', { network: displayName, type: 'Incognito' })}
          copyTitle={t('portfolio.copyAddress')}
          qrLabel={t('portfolio.showTypedAddressQr', { network: displayName, type: 'Incognito' })}
          qrTitle={t('portfolio.showQr')}
          onCopy={() => onCopyPrivateExecution(privateExecutionAddress)}
          onShowQr={() =>
            onShowQr({
              network,
              displayName,
              confidential: true,
              address: {
                value: privateExecutionAddress,
                scheme: addresses[0].scheme,
                privacy: 'transparent',
                preferredForReceive: false
              }
            })
          }
        />
      </section>
    )
  }

  if (singleAddress && network.chain.family !== 'zcash') {
    return (
      <section className="min-w-0 py-3" aria-label={displayName}>
        <div className="flex min-w-0 items-center gap-[13px]">
          {icon}
          <div className="min-w-0 flex-1">
            <h2 className="flex min-w-0 items-center gap-1.5 text-base font-medium leading-[21px] text-foreground">
              <span className="truncate">{displayName}</span>
            </h2>
            <div className="mt-0.5 flex min-w-0 items-center gap-2">
              {singleBitcoinType && (
                <span className="shrink-0 rounded bg-foreground/8 px-1.5 py-0.5 text-[10px] text-muted">
                  {singleBitcoinType}
                </span>
              )}
              <AddressValue value={singleAddress.value} className="text-xs leading-4 text-muted" />
            </div>
          </div>
          <AddressActions
            network={network}
            address={singleAddress}
            displayName={displayName}
            onCopy={onCopy}
            isCopied={isCopied}
            onShowQr={onShowQr}
          />
        </div>
      </section>
    )
  }

  return (
    <section className="min-w-0 py-3" aria-label={displayName}>
      <div className="relative flex min-w-0 items-center gap-[13px]">
        {network.chain.family === 'zcash' ? (
          <div className="absolute top-0 left-0">{icon}</div>
        ) : (
          icon
        )}
        <div className={cn('min-w-0 flex-1', network.chain.family === 'zcash' && 'pl-[45px]')}>
          <h2 className="truncate text-base font-medium leading-[21px] text-foreground">
            {displayName}
          </h2>
        </div>
        {onOpenSettings && (
          <button
            type="button"
            aria-label={t('portfolio.openZcashSettings')}
            title={t('portfolio.zcashSettings')}
            className="wallet-interactive ml-auto flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-white/5 hover:text-foreground active:bg-white/10 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
            onClick={onOpenSettings}
          >
            <Icon icon="lucide:settings-2" width={16} height={16} />
          </button>
        )}
      </div>
      <div className={network.chain.family === 'zcash' ? 'pl-[45px]' : 'mt-2 space-y-0.5'}>
        {preferredReceiveScheme && !preferredAddress && (
          <p role="status" className="py-2 text-xs text-muted">
            {t('portfolio.selectedReceivingAddressUnavailable')}
          </p>
        )}
        {addresses.map(address => (
          <AddressRow
            key={`${address.scheme}:${address.value}`}
            network={network}
            address={address}
            displayName={displayName}
            legacyDisclosure={
              address.value === legacyToggleAddress && (
                <LegacyAddressToggle
                  expanded={legacyExpanded}
                  onToggle={() => setLegacyExpanded(expanded => !expanded)}
                />
              )
            }
            onCopy={onCopy}
            isCopied={isCopied}
            onShowQr={onShowQr}
          />
        ))}
      </div>
    </section>
  )
}
