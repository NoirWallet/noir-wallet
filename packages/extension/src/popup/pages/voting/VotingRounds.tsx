import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation, type MessageKey } from '@/i18n'
import { Button } from '@/popup/components/ui/button'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { InlineError } from '@/popup/components/common/InlineError'
import { useWalletStore } from '@/store/wallet-store'
import { useNavigate } from '@/popup/provider/Router'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import {
  getVotingDisplayStatus,
  formatVotingDate,
  parseVotingDiscovery,
  parseVotingRoundStatus,
  votingErrorKey,
  votingErrorMessage
} from '@/lib/voting'
import type { VotingDiscovery, VotingRoundStatus } from '@/core/worker/types'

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
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const [discovery, setDiscovery] = useState<VotingDiscovery | null>(null)
  const [statuses, setStatuses] = useState<Record<string, VotingRoundStatus | null>>({})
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
            const value = await zcashWalletRuntimeClient.voting<unknown>({
              walletId,
              accountId,
              action: 'roundStatus',
              roundId: round.roundId
            })
            return [round.roundId, parseVotingRoundStatus(value)] as const
          } catch {
            return [round.roundId, null] as const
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
        {error && !discovery?.accepted.length && (
          <InlineError message={t(error)} onRetry={refresh} retrying={loading} />
        )}
        {loading && !discovery && <ListSkeleton rows={3} label={t('voting.loadingRounds')} card />}
        {!error && discovery?.accepted.length === 0 && (
          <p className="text-sm text-muted">{t('voting.noRounds')}</p>
        )}
        {discovery?.accepted.map(round => {
          const status = statuses[round.roundId] ?? null
          const displayStatus = getVotingDisplayStatus(round, status)
          return (
            <button
              key={round.roundId}
              type="button"
              onClick={() => navigate(`/voting/round?roundId=${encodeURIComponent(round.roundId)}`)}
              className="w-full rounded-lg border border-border bg-card px-4 py-3 text-left hover:border-primary/60"
            >
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 text-sm font-medium">{round.name}</span>
                <span className="shrink-0 text-xs capitalize text-muted">
                  {t(`voting.${displayStatus}`)}
                </span>
              </div>
              <div className="mt-2 flex justify-between gap-3 text-xs text-muted">
                <span>{t('voting.proposals', { count: round.proposalCount })}</span>
                <span className="text-right">
                  {t('voting.ends', { date: formatVotingDate(round.endsAt) })}
                </span>
              </div>
            </button>
          )
        })}
        {discovery?.rejected.map(round => (
          <div key={round.roundId} className="rounded-lg border border-border px-4 py-3">
            <div className="text-sm font-medium">{t('voting.pollUnavailable')}</div>
            <p className="mt-1 text-xs text-muted">{votingErrorMessage(round.code, t)}</p>
          </div>
        ))}
      </div>
    </div>
  )
}
