import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { formatSortAddress } from '@/lib/format'
import { ExecutionAccountIcon } from '@/popup/components/account/ExecutionAccountSelector'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/popup/components/ui/dropdown-menu'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'

export function ZcashPublicAddressPicker({
  label,
  accountName,
  addresses,
  value,
  onChange,
  disabled
}: {
  readonly label: 'From' | 'To'
  readonly accountName: string
  readonly addresses: readonly string[]
  readonly value: string
  readonly onChange: (address: string) => void
  readonly disabled: boolean
}) {
  const { t } = useTranslation()
  const title = label === 'From' ? t('swap.shieldSource') : t('swap.unshieldDestination')
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={
            label === 'From' ? t('swap.selectShieldSource') : t('swap.selectUnshieldDestination')
          }
          disabled={disabled}
          className="wallet-interactive group w-full min-w-0 rounded-xl border border-white/5 bg-wallet-surface px-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-primary"
        >
          <span className="block text-xs text-muted">
            {label === 'From' ? t('swap.from') : t('swap.to')}
          </span>
          <span className="mt-2 flex min-w-0 items-center gap-2.5">
            <ExecutionAccountIcon mode="main" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2 text-xs text-muted">
                <span className="truncate">{accountName}</span>
                <ZcashFundingBadge address={value} />
              </span>
              <span className="mt-0.5 block truncate text-base font-medium" title={value}>
                {formatSortAddress(value)}
              </span>
            </span>
            <Icon
              icon="lucide:chevron-down"
              className="size-4 shrink-0 text-muted group-data-[state=open]:rotate-180"
            />
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[254px]" aria-label={title}>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {addresses.map(address => (
            <DropdownMenuRadioItem
              key={address}
              value={address}
              className="min-h-11 data-[state=checked]:bg-wallet-selected"
            >
              <span className="truncate" title={address}>
                {formatSortAddress(address)}
              </span>
              <ZcashFundingBadge address={address} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
