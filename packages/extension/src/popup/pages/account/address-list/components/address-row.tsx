import type { ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import {
  accountNetworkAddressLabel,
  zcashAddressSource
} from '@/services/account/account-network-presentation'
import { cn } from '@/lib/utils'
import { AddressActions, type AddressProps } from './address-actions'
import { AddressValue } from './address-value'

export function AddressRow({
  legacyDisclosure,
  ...props
}: AddressProps & { legacyDisclosure?: ReactNode }) {
  const { network, address } = props
  const { t } = useTranslation()
  const zcashType = zcashAddressSource(address)
  const bitcoinType =
    network.chain.family === 'bitcoin' ? accountNetworkAddressLabel(network, address) : null

  return (
    <div className={cn('flex min-w-0 items-center gap-2', zcashType ? 'min-h-9' : 'min-h-10')}>
      {network.chain.family === 'evm' && (
        <span className="shrink-0 rounded bg-white/7 px-1.5 py-0.5 text-[10px] font-medium text-muted">
          {t('portfolio.public')}
        </span>
      )}
      {bitcoinType && (
        <span className="shrink-0 rounded bg-foreground/8 px-1.5 py-0.5 text-[10px] text-muted">
          {bitcoinType}
        </span>
      )}
      <AddressValue
        value={address.value}
        className={cn('text-xs leading-4 text-muted', !zcashType && 'flex-1')}
      />
      {zcashType && <ZcashFundingBadge source={zcashType} />}
      {legacyDisclosure}
      <AddressActions {...props} />
    </div>
  )
}
