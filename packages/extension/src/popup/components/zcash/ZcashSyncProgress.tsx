import { useTranslation, type Translator } from '@/i18n'
import { Icon } from '@iconify/react'
import { cn } from '@/lib/utils'
import { Tooltip } from '@/popup/components/ui/tooltip'
import type { SyncReason } from '@/types'

export interface ZcashSyncProgressState {
  readonly syncProgress: number
  readonly currentHeight: number
  readonly latestHeight: number
  readonly etaMs: number | null
}

interface ZcashSyncProgressProps extends ZcashSyncProgressState {
  readonly className?: string
  readonly showLabel?: boolean
  readonly pausedReason?: SyncReason | null
}

function formatSyncHeight(height: number): string {
  return height > 0 ? height.toLocaleString() : '—'
}

function formatEta(ms: number, t: Translator): string {
  const totalSeconds = Math.ceil(ms / 1000)
  if (totalSeconds < 60) return t('portfolio.underMinute')
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.ceil((totalSeconds % 3600) / 60)
  if (hours > 0) return t('portfolio.syncHours', { hours, minutes })
  return t('portfolio.syncMinutes', { minutes })
}

export function ZcashSyncProgress({
  syncProgress,
  currentHeight,
  latestHeight,
  etaMs,
  pausedReason,
  className,
  showLabel = false
}: ZcashSyncProgressProps) {
  const { t } = useTranslation()
  const percent = latestHeight > 0 && syncProgress > 0 ? `${syncProgress}%` : null
  const pausedHint = pausedReason
    ? t(pausedReason === 'network_error' ? 'portfolio.syncConnection' : 'portfolio.syncStalled')
    : null
  const statusLabel = t(pausedHint ? 'portfolio.syncPaused' : 'portfolio.zcashSyncing')
  const detailedLabel = [statusLabel, percent].filter(Boolean).join(' · ')
  const progressLabel = percent ?? t('portfolio.syncing')
  const badgeLabel = pausedHint ? t('portfolio.paused') : showLabel ? detailedLabel : progressLabel

  return (
    <Tooltip
      content={
        <div className="flex flex-col items-center gap-0.5">
          <span className="text-xs font-semibold">{pausedHint ? detailedLabel : statusLabel}</span>
          <span className="font-mono text-[10px] opacity-80">
            {t('portfolio.height')} {formatSyncHeight(currentHeight)} /{' '}
            {formatSyncHeight(latestHeight)}
          </span>
          {pausedHint ? (
            <span>{pausedHint}</span>
          ) : (
            <span className="font-mono text-[10px] opacity-80">
              {t('portfolio.eta')}{' '}
              {etaMs != null && etaMs > 0
                ? formatEta(etaMs, t)
                : latestHeight > 0 && currentHeight >= latestHeight
                  ? t('portfolio.finishing')
                  : '—'}
            </span>
          )}
        </div>
      }
    >
      <div
        role="status"
        tabIndex={0}
        aria-label={
          pausedHint
            ? `${detailedLabel} · ${pausedHint}`
            : t('portfolio.syncProgress', { progress: progressLabel })
        }
        className={cn(
          'flex h-5 items-center gap-1 rounded-full px-2 font-mono text-[10px] focus-visible:outline-2 focus-visible:outline-primary',
          pausedHint ? 'bg-warning-surface text-warning' : 'bg-primary/10 text-primary',
          className
        )}
      >
        <Icon
          aria-hidden="true"
          icon={pausedHint ? 'lucide:circle-alert' : 'lucide:refresh-cw'}
          width={10}
          height={10}
          className={pausedHint ? undefined : 'animate-spin'}
        />
        <span>{badgeLabel}</span>
      </div>
    </Tooltip>
  )
}
