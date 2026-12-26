import { useTranslation } from '@/i18n'
import { CopyFeedbackIcon } from '@/popup/components/common/CopyToast'

export function DerivationPaths({
  accountPath,
  transparentPath,
  accountPathCopied,
  transparentPathCopied,
  onCopyAccountPath,
  onCopyTransparentPath
}: {
  readonly accountPath: string
  readonly transparentPath: string | null
  readonly accountPathCopied: boolean
  readonly transparentPathCopied: boolean
  readonly onCopyAccountPath: () => void
  readonly onCopyTransparentPath: () => void
}) {
  const { t } = useTranslation()
  return (
    <section
      className="rounded-xl border border-border bg-card p-3"
      aria-labelledby="zcash-paths-heading"
    >
      <h2 id="zcash-paths-heading" className="mb-3 text-xs text-muted">
        {t('networks.derivationPath')}
      </h2>
      <button
        type="button"
        className="wallet-interactive flex min-h-10 w-full min-w-0 items-center justify-between gap-3 rounded text-left text-xs"
        onClick={onCopyAccountPath}
        aria-label={t('networks.copyAccountPath')}
      >
        <span className="min-w-0 truncate">{t('networks.accountPath')}</span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="font-mono">{accountPath}</span>
          <CopyFeedbackIcon
            copied={accountPathCopied}
            width={15}
            height={15}
            className="text-muted"
          />
        </span>
      </button>
      {transparentPath && (
        <button
          type="button"
          className="wallet-interactive flex min-h-10 w-full min-w-0 items-center justify-between gap-3 rounded text-left text-xs"
          onClick={onCopyTransparentPath}
          aria-label={t('networks.copyTransparentPath')}
        >
          <span className="min-w-0 truncate" title={t('networks.transparentPath')}>
            {t('networks.transparentPath')}
          </span>
          <span className="flex shrink-0 items-center gap-2">
            <span className="font-mono">{transparentPath}</span>
            <CopyFeedbackIcon
              copied={transparentPathCopied}
              width={15}
              height={15}
              className="text-muted"
            />
          </span>
        </button>
      )}
    </section>
  )
}
