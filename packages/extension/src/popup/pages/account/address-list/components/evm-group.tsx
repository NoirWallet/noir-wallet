import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { CopyFeedbackIcon } from '@/popup/components/common/CopyToast'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import evmGroupIcon from '@/images/figma-evm-group.svg'
import type { AddressMode } from '../utils/scope'
import type { AddressQrTarget } from '../utils/qr'
import { AddressValue } from './address-value'
import { NetworkGroup } from './network-group'

export function EvmGroup({
  networks,
  address,
  expanded,
  mode,
  bonsai,
  preferredReceiveScheme,
  copied,
  onToggle,
  onCopy,
  isCopied,
  onCopyPrivateExecution,
  onShowQr,
  onCopyHeader,
  onShowHeaderQr
}: {
  readonly networks: readonly AccountNetworkView[]
  readonly address: string | undefined
  readonly expanded: boolean
  readonly mode: AddressMode
  readonly bonsai?: string
  readonly preferredReceiveScheme?: AccountNetworkView['addresses'][number]['scheme']
  readonly copied: boolean
  readonly onToggle: (expanded: boolean) => void
  readonly onCopy: (address: string, key: string) => void
  readonly isCopied: (key: string) => boolean
  readonly onCopyPrivateExecution: (address: string) => void
  readonly onShowQr: (target: AddressQrTarget) => void
  readonly onCopyHeader: () => void
  readonly onShowHeaderQr: () => void
}) {
  const { t } = useTranslation()
  return (
    <div className="mt-2">
      {expanded ? (
        <button
          type="button"
          aria-expanded="true"
          onClick={() => onToggle(false)}
          className="wallet-interactive flex h-12 w-full items-center justify-between text-left text-base font-medium text-muted hover:bg-white/5 hover:text-foreground active:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        >
          <span>Ethereum &amp; EVM</span>
          <Icon icon="lucide:chevron-up" width={16} height={16} />
        </button>
      ) : (
        <div className="flex min-h-[68px] items-center gap-[13px]">
          <img
            src={evmGroupIcon}
            alt=""
            aria-hidden="true"
            width={32}
            height={32}
            className="size-8 shrink-0"
          />
          <button
            type="button"
            aria-expanded="false"
            onClick={() => onToggle(true)}
            className="wallet-interactive min-w-0 flex-1 rounded-md text-left hover:bg-white/5 active:bg-white/10 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
          >
            <span className="flex items-center gap-1.5 text-base font-medium leading-[21px]">
              Ethereum &amp; EVM{' '}
              <Icon icon="lucide:chevron-down" width={14} height={14} className="text-muted" />
            </span>
            {address ? (
              <AddressValue value={address} className="mt-0.5 block text-xs leading-4 text-muted" />
            ) : (
              <span className="mt-0.5 block text-xs text-muted">—</span>
            )}
          </button>
          {address && (
            <div className="flex shrink-0">
              <button
                type="button"
                title={t('portfolio.copyAddress')}
                aria-label={t('portfolio.copyTypedAddress', {
                  network: 'EVM',
                  type: mode === 'public' ? t('portfolio.addressModePublic') : 'Incognito'
                })}
                onClick={onCopyHeader}
                className="wallet-interactive flex size-[26px] items-center justify-center rounded-md text-muted hover:bg-white/10 hover:text-foreground active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
              >
                <CopyFeedbackIcon copied={copied} width={17} height={17} />
              </button>
              <button
                type="button"
                title={t('portfolio.showQr')}
                aria-label={t('portfolio.showTypedAddressQr', {
                  network: 'EVM',
                  type: mode === 'public' ? t('portfolio.addressModePublic') : 'Incognito'
                })}
                onClick={onShowHeaderQr}
                className="wallet-interactive flex size-[26px] items-center justify-center rounded-md text-muted hover:bg-white/10 hover:text-foreground active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
              >
                <Icon icon="lucide:qr-code" width={17} height={17} />
              </button>
            </div>
          )}
        </div>
      )}
      {expanded &&
        networks.map(network => (
          <NetworkGroup
            key={network.chain.id}
            network={network}
            bonsai={network.chain.family === 'zcash' ? bonsai : undefined}
            preferredReceiveScheme={
              network.chain.family === 'zcash' ? preferredReceiveScheme : undefined
            }
            mode={mode}
            onCopy={onCopy}
            isCopied={isCopied}
            onCopyPrivateExecution={onCopyPrivateExecution}
            onShowQr={onShowQr}
          />
        ))}
    </div>
  )
}
