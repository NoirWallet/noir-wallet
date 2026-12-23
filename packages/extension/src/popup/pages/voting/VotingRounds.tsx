import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation, type MessageKey } from '@/i18n'
import { cn } from '@/lib/utils'
import { Button } from '@/popup/components/ui/button'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { InlineError } from '@/popup/components/common/InlineError'
import { useWalletStore } from '@/store/wallet-store'
import { useNavigate } from '@/popup/provider/Router'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { readVotingRecord } from '@/lib/voting-draft'
import {
  getVotingDisplayStatus,
  parseVotingDate,
  parseVotingDiscovery,
  parseVotingRoundStatus,
  votingErrorKey
} from '@/lib/voting'
import type { VotingDiscovery } from '@/core/worker/types'

type PollStatus = ReturnType<typeof getVotingDisplayStatus> | 'tallying'

function pollGroup(status: PollStatus | undefined) {
  if (status === 'voting') return 0
  if (status === 'closed' || status === 'tallying') return 3
  if (status === 'voted' || status === 'completed' || status === 'powerAlreadyUsed') return 2
  return 1
}

function orderedPolls(discovery: VotingDiscovery, statuses: Record<string, PollStatus>) {
  const descriptions = new Map(discovery.display.map(item => [item.roundId, item.description]))
  const active = discovery.accepted.map(round => ({
    ...round,
    description: descriptions.get(round.roundId),
    status: statuses[round.roundId]
  }))
  return [...active, ...discovery.history].sort((left, right) => {
    const group = pollGroup(left.status)
    const difference = group - pollGroup(right.status)
    if (difference) return difference
    const time = parseVotingDate(left.endsAt).getTime() - parseVotingDate(right.endsAt).getTime()
    return group === 3 ? -time : time
  })
}

export function VotingRounds() {
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  if (!walletId || !accountId) return null
  return (
    <VotingRoundsContent
      key={`${network}:${walletId}:${accountId}`}
      walletId={walletId}
      accountId={accountId}
    />
  )
}

function VotingRoundsContent({ walletId, accountId }: { walletId: string; accountId: string }) {
  const { t, locale } = useTranslation()
  const { navigate } = useNavigate()
  const [discovery, setDiscovery] = useState<VotingDiscovery | null>(null)
  const [statuses, setStatuses] = useState<Record<string, PollStatus>>({})
  const [error, setError] = useState<MessageKey | null>(null)
  const [loading, setLoading] = useState(false)
  const sequence = useRef(0)

  const refresh = useCallback(async () => {
    const request = ++sequence.current
    setLoading(true)
    setError(null)
    try {
      const raw = await zcashWalletRuntimeClient.voting<unknown>({
        walletId,
        accountId,
        action: 'discoverRounds'
      })
      const result = parseVotingDiscovery(raw)
      if (request !== sequence.current) return
      setDiscovery(result)
      const entries = await Promise.all(
        result.accepted.map(async round => {
          try {
            const scope = { walletId, accountId, roundId: round.roundId }
            const value = await zcashWalletRuntimeClient.voting<unknown>({
              ...scope,
              action: 'roundStatus'
            })
            const status = parseVotingRoundStatus(value, round.roundId)
            const used =
              status.nextAction === 'delegation_rejected' &&
              (await readVotingRecord(scope))?.kind === 'used'
            return [round.roundId, getVotingDisplayStatus(round, status, used)] as const
          } catch {
            return [round.roundId, getVotingDisplayStatus(round, null)] as const
          }
        })
      )
      if (request !== sequence.current) return
      setStatuses(Object.fromEntries(entries))
    } catch (cause) {
      if (request === sequence.current) setError(votingErrorKey(cause))
    } finally {
      if (request === sequence.current) setLoading(false)
    }
  }, [walletId, accountId])

  useEffect(() => {
    void refresh()
    return () => {
      sequence.current++
    }
  }, [refresh])

  const polls = discovery ? orderedPolls(discovery, statuses) : []
  const dateFormat = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })

  return (
    <div className="page-container">
      <PageHeader
        title={t('settings.voting')}
        showBack
        rightContent={
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('voting.refreshRounds')}
            onClick={() => void refresh()}
            disabled={loading}
          >
            <Icon
              icon="lucide:refresh-cw"
              width={16}
              height={16}
              className={loading ? 'animate-spin' : ''}
            />
          </Button>
        }
      />
      <div className="page-content space-y-3">
        {error && <InlineError message={t(error)} onRetry={refresh} retrying={loading} />}
        {loading && !discovery && <ListSkeleton rows={3} label={t('voting.loadingRounds')} card />}
        {!error && discovery && !polls.length && (
          <p className="text-sm text-muted">{t('voting.noRounds')}</p>
        )}
        {polls.map(round => {
          const { status: displayStatus, description, roundId } = round
          const history = displayStatus === 'closed' || displayStatus === 'tallying'
          const endsAt = parseVotingDate(round.endsAt)
          const date = Number.isFinite(endsAt.getTime()) ? dateFormat.format(endsAt) : '—'
          const card =
            'block w-full rounded-lg border border-border bg-card px-4 py-3 text-left hover:border-primary/60 focus-visible:outline-primary [overflow-wrap:anywhere]'
          const content = (
            <>
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 text-sm font-medium">{round.name}</span>
                {displayStatus && (
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
                      displayStatus === 'active' || displayStatus === 'voted'
                        ? 'bg-primary/10 text-primary'
                        : displayStatus === 'voting' || displayStatus === 'tallying'
                          ? 'bg-blue-400/10 text-blue-300'
                          : 'bg-white/5 text-wallet-secondary'
                    )}
                  >
                    {displayStatus === 'voted' && <Icon icon="lucide:check" width={13} />}
                    {t(`voting.${displayStatus}`)}
                  </span>
                )}
              </div>
              {description?.trim() && description.trim() !== round.name.trim() && (
                <p className="mt-2 line-clamp-2 text-xs leading-5 text-wallet-secondary">
                  {description}
                </p>
              )}
              <div className="mt-3 flex items-center justify-between gap-3 text-xs text-muted">
                {!history && <span>{t('voting.proposals', { count: round.proposalCount })}</span>}
                <span>{t(history ? 'voting.ended' : 'voting.ends', { date })}</span>
                {history && (
                  <span className="inline-flex items-center gap-1 text-primary">
                    {t(displayStatus === 'closed' ? 'voting.viewResults' : 'voting.pollDetails')}
                    <Icon icon="lucide:external-link" width={12} />
                  </span>
                )}
              </div>
            </>
          )
          return history ? (
            <a
              key={roundId}
              className={card}
              href={`https://zecblock.com/governance/${encodeURIComponent(roundId)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {content}
            </a>
          ) : (
            <button
              key={roundId}
              className={card}
              type="button"
              onClick={() => navigate(`/voting/round?roundId=${encodeURIComponent(roundId)}`)}
            >
              {content}
            </button>
          )
        })}
      </div>
    </div>
  )
}
