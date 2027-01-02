import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { createContext, useContext } from 'react'
import type { FundingSource } from '@/types'
import { cn } from '@/lib/utils'
import { detectZcashAddressType } from '@/lib/zcash-memo'
import { zcashFundingLabels } from '@/services/account/account-network-presentation'

export const ZcashFundingLabelsContext = createContext(zcashFundingLabels)

export function useZcashFundingLabels() {
  return useContext(ZcashFundingLabelsContext)
}

const tones = {
  transparent: 'border-transparent bg-muted/15 text-muted',
  shielded: 'border-transparent bg-success/10 text-success',
  bonsai: 'border-transparent bg-indigo-400/15 text-indigo-400'
} satisfies Record<FundingSource, string>

export function LegacyAddressToggle({
  expanded,
  onToggle
}: {
  expanded: boolean
  onToggle: () => void
}) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      aria-label={t('transaction.legacyAddresses')}
      title={t(expanded ? 'transaction.hideLegacy' : 'transaction.showLegacy')}
      aria-expanded={expanded}
      onClick={onToggle}
      className="wallet-interactive -ml-1 flex size-6 shrink-0 items-center justify-center rounded-md text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary aria-expanded:[&>svg]:rotate-180"
    >
      <Icon icon="lucide:chevron-down" width={14} aria-hidden="true" />
    </button>
  )
}

export function ZcashFundingLabel({ source }: { source: FundingSource }) {
  const labels = useZcashFundingLabels()
  return (
    <span className={source === 'bonsai' ? 'text-indigo-400' : undefined}>{labels[source]}</span>
  )
}

export function ZcashFundingBadge({
  address,
  source: fallback,
  showIcon = false,
  className
}: ({ address: string; source?: never } | { source: FundingSource; address?: string }) & {
  showIcon?: boolean
  className?: string
}) {
  const labels = useZcashFundingLabels()
  const source = address ? detectZcashAddressType(address) : fallback
  if (!source) return null
  const withIcon = showIcon && source === 'bonsai'
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-3',
        withIcon
          ? 'h-7 w-28 justify-center gap-1 border-quantum bg-quantum/20 text-xs font-normal text-quantum-foreground'
          : tones[source],
        className
      )}
    >
      {withIcon && <Icon icon="noir:quantum-safe" height={14} aria-hidden="true" />}
      {withIcon ? 'Quantum-safe' : labels[source]}
    </span>
  )
}
