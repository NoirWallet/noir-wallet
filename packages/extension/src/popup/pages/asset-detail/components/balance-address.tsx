import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { CopyFeedbackIcon } from '@/popup/components/common/CopyToast'

export function BalanceAddress({
  address,
  label,
  copied,
  onCopy
}: {
  readonly address: string | undefined
  readonly label: string
  readonly copied: boolean
  readonly onCopy: () => void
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
        onClick={onCopy}
        className="wallet-interactive pointer-events-auto flex size-5 shrink-0 items-center justify-center rounded text-muted hover:text-foreground"
      >
        <CopyFeedbackIcon copied={copied} width={12} />
      </button>
    </>
  )
}
