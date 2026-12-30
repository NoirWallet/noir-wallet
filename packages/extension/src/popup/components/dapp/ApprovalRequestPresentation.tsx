import { Icon } from '@iconify/react'
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { cn } from '@/lib/utils'

export function ApprovalCheckIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5" fill="none">
      <path
        d="m3.5 8.25 2.75 2.75 6.25-6.25"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ConnectionPermissionSummary({
  access,
  safeguard
}: {
  readonly access?: string
  readonly safeguard?: string
}) {
  const { t } = useTranslation()
  return (
    <section
      aria-label={t('dapp.permissions')}
      className="space-y-2 px-1 text-xs leading-5 text-muted"
    >
      <div className="flex items-start gap-2">
        <span className="mt-0.5 text-primary">
          <ApprovalCheckIcon />
        </span>
        <span>{access ?? t('dapp.viewBalances')}</span>
      </div>
      <div className="flex items-start gap-2">
        <Icon icon="lucide:shield-check" className="mt-0.5 size-3.5 shrink-0 text-primary" />
        <span>{safeguard ?? t('dapp.approvalRequired')}</span>
      </div>
    </section>
  )
}

export type ApprovalRequestTone = 'standard' | 'caution' | 'blocked'

interface DAppRequestHeaderProps extends DAppConnectionHeaderProps {
  readonly action: string
  readonly emphasizesDomain?: boolean
  readonly tone?: ApprovalRequestTone
}

function createBrowserFaviconUrl(pageUrl: string): string {
  const faviconUrl = new URL(chrome.runtime.getURL('/_favicon/'))
  faviconUrl.searchParams.set('pageUrl', pageUrl)
  faviconUrl.searchParams.set('size', '64')
  return faviconUrl.href
}

export function DAppRequestHeader({
  domain,
  pageUrl,
  embeddingHost,
  favicon,
  action,
  emphasizesDomain = false,
  description,
  tone = 'standard'
}: DAppRequestHeaderProps) {
  const { t } = useTranslation()
  const browserFaviconUrl = createBrowserFaviconUrl(pageUrl)
  const faviconSources = favicon ? [favicon, browserFaviconUrl] : [browserFaviconUrl]
  const [faviconAttempt, setFaviconAttempt] = useState(0)
  useEffect(() => {
    setFaviconAttempt(0)
  }, [favicon, pageUrl])
  const faviconUrl = faviconSources[faviconAttempt]

  return (
    <header>
      <div className="flex items-center gap-3">
        <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-card">
          {faviconUrl ? (
            <img
              src={faviconUrl}
              alt={t('dapp.favicon', { domain })}
              data-testid="dapp-favicon"
              className="size-full object-cover"
              onError={() => setFaviconAttempt(attempt => attempt + 1)}
            />
          ) : (
            <span className="text-lg font-semibold text-foreground/80" aria-hidden="true">
              {domain.charAt(0).toUpperCase() || '?'}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          {emphasizesDomain ? (
            <>
              <p className="text-sm text-muted">{action}</p>
              <h1 className="break-all text-xl font-semibold" title={domain}>
                {domain}
              </h1>
            </>
          ) : (
            <>
              <h1
                className={cn(
                  'truncate text-xl font-semibold',
                  tone === 'caution' && 'text-warning',
                  tone === 'blocked' && 'text-danger'
                )}
              >
                {action}
              </h1>
              <h2 className="break-all text-sm font-normal text-muted" title={domain}>
                {domain}
              </h2>
            </>
          )}
          {embeddingHost && (
            <p className="wrap-anywhere text-xs leading-4 text-muted">
              {t('dapp.embeddedBy', { host: embeddingHost })}
            </p>
          )}
        </div>
      </div>
      {description && <p className="mt-3 text-xs leading-5 text-muted">{description}</p>}
    </header>
  )
}

export function DAppConnectionHeader(props: DAppConnectionHeaderProps) {
  const { t } = useTranslation()
  return <DAppRequestHeader {...props} action={t('dapp.connectTo')} emphasizesDomain />
}

interface DAppConnectionHeaderProps {
  readonly domain: string
  readonly pageUrl: string
  readonly embeddingHost?: string
  readonly favicon?: string
  // What connecting lets the site do, when that is more than an ordinary connection.
  readonly description?: string
}

export interface ApprovalContextRow {
  readonly label: string
  readonly value: ReactNode
  readonly code?: boolean
  readonly title?: string
}

interface ApprovalRequestHeaderProps {
  readonly chain: string
  readonly title: string
  readonly description?: string
  readonly badge?: string
  readonly tone?: ApprovalRequestTone
}

export function ApprovalRequestHeader({
  chain,
  title,
  description,
  badge,
  tone = 'standard'
}: ApprovalRequestHeaderProps) {
  return (
    <header className="text-center">
      <div
        className={cn(
          'mx-auto mb-2.5 flex size-12 items-center justify-center rounded-2xl',
          tone === 'blocked'
            ? 'bg-danger/10'
            : tone === 'caution'
              ? 'bg-warning-surface'
              : 'bg-primary/10'
        )}
      >
        <ChainIcon
          chain={chain}
          width={28}
          height={28}
          className="rounded-lg"
          showTooltip={false}
        />
      </div>
      <h1 className="text-xl font-semibold">{title}</h1>
      {description && (
        <p className="mx-auto mt-1 max-w-[300px] text-xs leading-5 text-muted">{description}</p>
      )}
      {badge && (
        <div
          className={cn(
            'mx-auto mt-3 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium',
            tone === 'blocked'
              ? 'border-danger/40 bg-danger/10 text-danger'
              : tone === 'caution'
                ? 'border-warning/40 bg-warning-surface text-warning'
                : 'border-primary/30 bg-primary/10 text-primary'
          )}
        >
          {badge}
        </div>
      )}
    </header>
  )
}

interface ApprovalContextCardProps {
  readonly rows: readonly ApprovalContextRow[]
  readonly ariaLabel?: string
}

export function ApprovalContextCard({ rows, ariaLabel }: ApprovalContextCardProps) {
  const { t } = useTranslation()
  return (
    <section
      aria-label={ariaLabel ?? t('dapp.context')}
      className="space-y-2 rounded-xl border border-border bg-card/35 p-3"
    >
      {rows.map((row, index) => (
        <div
          key={`${row.label}-${index}`}
          className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 py-1"
        >
          <span className="text-xs text-muted">{row.label}</span>
          <div
            className={cn(
              'min-w-0 break-all text-right text-xs text-foreground/90',
              row.code && 'font-mono'
            )}
            title={row.title}
          >
            {row.value}
          </div>
        </div>
      ))}
    </section>
  )
}

interface ApprovalDetailCardProps {
  readonly title?: string
  readonly ariaLabel?: string
  readonly children: ReactNode
  readonly className?: string
}

export function ApprovalDetailCard({
  title,
  ariaLabel = title,
  children,
  className
}: ApprovalDetailCardProps) {
  return (
    <section
      aria-label={ariaLabel}
      className={cn('space-y-3 rounded-2xl bg-card/70 p-4', className)}
    >
      {title && <h2 className="text-sm text-foreground/80">{title}</h2>}
      {children}
    </section>
  )
}

interface DAppNetworkCardProps {
  readonly chain: string
  readonly network: string
  readonly chainId?: string
  readonly fee?: ReactNode
}

export function DAppNetworkCard({ chain, network, chainId, fee }: DAppNetworkCardProps) {
  const { t } = useTranslation()
  return (
    <section aria-label={t('send.network')} className="space-y-3 rounded-2xl bg-card/70 p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-muted">{t('send.network')}</span>
        <span className="flex min-w-0 items-center gap-2 text-sm text-foreground/90">
          <ChainIcon
            chain={chain}
            width={18}
            height={18}
            className="rounded-full"
            showTooltip={false}
          />
          <span className="truncate">{network}</span>
        </span>
      </div>
      {chainId && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm text-muted">{t('networks.chainId')}</span>
          <span className="font-mono text-sm text-foreground/90">{chainId}</span>
        </div>
      )}
      {fee && (
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm text-muted">{t('send.networkFee')}</span>
          {fee}
        </div>
      )}
    </section>
  )
}

export function ApprovalDetailRow({
  label,
  children
}: {
  readonly label: string
  readonly children: ReactNode
}) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 text-right">{children}</span>
    </div>
  )
}
