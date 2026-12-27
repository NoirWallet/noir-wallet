import { useTranslation } from '@/i18n'
import { formatExplorerUrl } from '@/lib/block-explorer-preferences'
import {
  CopyFeedbackIcon,
  CopyToast,
  useCopyToClipboard
} from '@/popup/components/common/CopyToast'
import { TransactionReferenceValue } from '@/popup/components/transaction/TransactionReferenceValue'
import type { MigrationContext } from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'

export function MigrationTransactionHash({
  hash,
  network,
  compact
}: {
  readonly hash: string
  readonly network: MigrationContext['network']
  readonly compact?: boolean
}) {
  const { t } = useTranslation()
  const { copyToClipboard, showToast, copyFailed, isCopied } = useCopyToClipboard()
  return (
    <span className="inline-flex items-center gap-1.5">
      <TransactionReferenceValue
        compact={compact}
        hash={hash}
        url={formatExplorerUrl('zcash', hash, 'transaction', network)}
      />
      <button
        type="button"
        aria-label={t(isCopied() ? 'transaction.hashCopied' : 'transaction.copyHash')}
        className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => void copyToClipboard(hash)}
      >
        <CopyFeedbackIcon copied={isCopied()} width={14} />
      </button>
      <CopyToast show={showToast} error={copyFailed} />
    </span>
  )
}
