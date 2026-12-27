import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { CopyFeedbackIcon } from '@/popup/components/common/CopyToast'
import type { AssetDetailActions } from '../hooks/use-actions'

export function BalanceAddress({
  address,
  label,
  actions,
  privateAddress = false
}: {
  readonly address: string | undefined
  readonly label: string
  readonly actions: Pick<AssetDetailActions, 'copyAddress' | 'isCopied'>
  readonly privateAddress?: boolean
}) {
  const { t } = useTranslation()
  if (!address) return null
  return (
    <>
      <span className="min-w-0 truncate" title={address}>
        {formatSortAddress(address)}
      </span>
      <button
        type="button"
        aria-label={t('portfolio.copyFundingAddress', { source: label })}
        onClick={() => actions.copyAddress(address, label, privateAddress)}
        className="wallet-interactive pointer-events-auto flex size-5 shrink-0 items-center justify-center rounded text-muted hover:text-foreground"
      >
        <CopyFeedbackIcon copied={actions.isCopied(label)} width={12} />
      </button>
    </>
  )
}
