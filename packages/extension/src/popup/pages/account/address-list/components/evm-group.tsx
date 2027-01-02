import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import type { ReactNode } from 'react'
import evmGroupIcon from '@/images/figma-evm-group.svg'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type { AddressMode } from '../utils/networks'
import type { AddressActionsState } from '../hooks/use-actions'
import { AddressActionButtons } from './address-actions'
import { AddressValue } from './address-value'

export function EvmGroup({
  network,
  actions,
  mode,
  children
}: {
  readonly network: AccountNetworkView
  readonly actions: AddressActionsState
  readonly mode: AddressMode
  readonly children: ReactNode
}) {
  const { t } = useTranslation()
  const { evmExpanded: expanded, setEvmExpanded: onToggle } = actions
  const address = mode === 'private' ? network.privateExecutionAddress : network.addresses[0]?.value
  const labels = {
    network: 'EVM',
    type: mode === 'public' ? t('portfolio.addressModePublic') : 'Incognito'
  }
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
            <AddressActionButtons
              className="flex shrink-0"
              copyTitle={t('portfolio.copyAddress')}
              copyLabel={t('portfolio.copyTypedAddress', labels)}
              qrTitle={t('portfolio.showQr')}
              qrLabel={t('portfolio.showTypedAddressQr', labels)}
              copied={actions.isCopied('evm-header')}
              onCopy={() =>
                mode === 'private'
                  ? actions.copyPrivateExecution(address)
                  : actions.copyAddress(address, 'evm-header')
              }
              onShowQr={() => actions.showEvmQr(network, address, mode)}
            />
          )}
        </div>
      )}
      {expanded && children}
    </div>
  )
}
