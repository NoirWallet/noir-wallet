import { Icon } from '@iconify/react'
import { useLocation } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { Button } from '@/popup/components/ui/button'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { useWalletStore } from '@/store/wallet-store'
import { useVotingRound } from '@/popup/hooks/useVotingRound'
import { cn } from '@/lib/utils'
import { formatVotingDate, formatVotingZec, votingStatusLabel } from '@/lib/voting'

export function VotingRound() {
  const { t } = useTranslation()
  const location = useLocation()
  const roundId = new URLSearchParams(location.search).get('roundId')
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  if (!roundId || !walletId || !accountId) {
    return (
      <div className="page-container">
        <PageHeader title={t('voting.poll')} showBack />
        <div className="page-content">
          <InlineError message={t('voting.roundUnavailable')} />
        </div>
      </div>
    )
  }
  return (
    <VotingRoundContent
      key={`${network}:${walletId}:${accountId}:${roundId}`}
      roundId={roundId}
      walletId={walletId}
      accountId={accountId}
    />
  )
}

function VotingRoundContent({
  roundId,
  walletId,
  accountId
}: {
  roundId: string
  walletId: string
  accountId: string
}) {
  const { t, locale } = useTranslation()
  const {
    round,
    proposals,
    eligibility,
    status,
    choices,
    setChoices,
    loading,
    working,
    busy,
    readError,
    eligibilityError,
    submissionError,
    refresh,
    controls,
    runFooterAction
  } = useVotingRound({ roundId, walletId, accountId })
  const phase = status?.phase
  const { complete, submitted, closed, showStatus, canChoose, answered, allSkipped, footerAction } =
    controls

  return (
    <div className="page-container">
      <PageHeader
        title={t('voting.poll')}
        showBack
        backDisabled={working !== null && !submitted}
        rightContent={
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('voting.refreshRound')}
            onClick={() => void refresh()}
            disabled={busy}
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
      <div className="page-content space-y-4">
        {readError && <InlineError message={readError} onRetry={refresh} retrying={busy} />}
        {submissionError && !complete && <InlineError message={submissionError} />}
        {loading && !round && <ListSkeleton rows={3} label={t('voting.loadingPoll')} card />}
        {round && (
          <>
            <section className="space-y-2">
              <h2 className="text-lg font-medium">{round.name}</h2>
              <p className="text-xs text-muted">
                {t(closed ? 'voting.ended' : 'voting.ends', {
                  date: formatVotingDate(round.endsAt)
                })}
              </p>
              <div className="flex items-center justify-between gap-3 text-xs text-muted">
                <span>
                  {t('voting.snapshotBlock', {
                    height: round.snapshotHeight.toLocaleString(locale)
                  })}
                </span>
                <a
                  className="inline-flex shrink-0 items-center gap-1 text-primary hover:underline"
                  href={`https://zecblock.com/governance/${encodeURIComponent(round.roundId)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('voting.pollDetails')}
                  <Icon icon="lucide:external-link" width={12} />
                </a>
              </div>
            </section>
            <section className="space-y-2 rounded-xl bg-card p-3 text-sm">
              {eligibility ? (
                <>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted">{t('voting.votingPower')}</span>
                    <strong className="break-all text-right">
                      {formatVotingZec(eligibility.votingPower)} ZEC
                    </strong>
                  </div>
                  <div className="flex justify-between gap-3 text-xs">
                    <span className="text-muted">{t('voting.snapshotBalance')}</span>
                    <span className="break-all text-right">
                      {formatVotingZec(eligibility.snapshotVotingValueZats)} ZEC
                    </span>
                  </div>
                  {!eligibility.eligible && (
                    <p className="text-xs text-warning">
                      {t(
                        eligibility.reasonCode === 'INSUFFICIENT_SNAPSHOT_VALUE'
                          ? 'voting.lowSnapshotBalance'
                          : 'voting.lowVotingPower',
                        { minimum: formatVotingZec(eligibility.minimumRequiredZats) }
                      )}
                    </p>
                  )}
                </>
              ) : eligibilityError ? (
                <InlineError message={eligibilityError} onRetry={refresh} retrying={busy} />
              ) : (
                <span className="text-muted">{t('voting.checkingPower')}</span>
              )}
            </section>
            {(working || showStatus) && (
              <section className="space-y-2 rounded-xl border border-border p-3" aria-live="polite">
                <div className={cn('text-sm font-medium', complete && 'text-primary')}>
                  {phase === 'vote_confirmed' && status
                    ? votingStatusLabel(status, t)
                    : (working ?? (status && votingStatusLabel(status, t)))}
                </div>
                {phase === 'vote_confirmed' && !submissionError && (
                  <p className="text-xs text-muted">{working ?? t('voting.waitingFinal')}</p>
                )}
                {status &&
                  (phase === 'delegation_pending' || phase === 'round_prepared') &&
                  status.totalBundles > 0 && (
                    <p className="text-xs text-muted">
                      {t('voting.powerRegistered', {
                        count: status.completedBundles,
                        total: status.totalBundles
                      })}
                    </p>
                  )}
                {submitted && status && status.totalVotes > 0 && (
                  <p className="text-xs text-muted">
                    {t('voting.votesConfirmed', {
                      count: status.confirmedVotes,
                      total: status.totalVotes
                    })}
                  </p>
                )}
                {phase === 'vote_confirmed' && status && status.requiredHelpers > 0 && (
                  <p className="text-xs text-muted">
                    {t('voting.sharesConfirmed', {
                      count: status.confirmedHelpers,
                      total: status.requiredHelpers
                    })}
                  </p>
                )}
              </section>
            )}
            <div className="flex items-center justify-between gap-2 text-sm">
              <h3 className="font-medium">
                {t('voting.proposals', { count: proposals.length || round.proposalCount })}
              </h3>
              {canChoose && (
                <span className="text-xs text-muted">
                  {t('voting.answered', { count: answered, total: proposals.length })}
                </span>
              )}
            </div>
            {proposals.map((proposal, index) => (
              <section
                key={proposal.proposalId}
                className="space-y-3 rounded-xl border border-border p-3"
              >
                <h4 className="text-sm font-medium leading-5">
                  <span className="mr-2 text-muted">{index + 1}.</span>
                  {proposal.title}
                </h4>
                {canChoose ? (
                  <div role="radiogroup" aria-label={proposal.title} className="space-y-2">
                    <div
                      className={cn(
                        'grid gap-2',
                        proposal.options.length <= 3 ? 'grid-cols-3' : 'grid-cols-1'
                      )}
                    >
                      {proposal.options.map((option, optionIndex) => (
                        <button
                          key={optionIndex}
                          type="button"
                          role="radio"
                          aria-checked={choices[proposal.proposalId] === optionIndex}
                          disabled={busy}
                          onClick={() =>
                            setChoices(current => ({
                              ...current,
                              [proposal.proposalId]: optionIndex
                            }))
                          }
                          className={cn(
                            'flex min-h-9 items-center justify-center gap-1 rounded-lg border border-border px-2 py-2 text-xs hover:bg-card focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50',
                            choices[proposal.proposalId] === optionIndex &&
                              'border-primary bg-primary/10 text-primary'
                          )}
                        >
                          {choices[proposal.proposalId] === optionIndex && (
                            <Icon icon="lucide:check" width={12} className="shrink-0" />
                          )}
                          {option}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={choices[proposal.proposalId] === 'skip'}
                      disabled={busy}
                      onClick={() =>
                        setChoices(current => ({ ...current, [proposal.proposalId]: 'skip' }))
                      }
                      className="inline-flex items-center gap-1 py-1 text-xs text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      {choices[proposal.proposalId] === 'skip' && (
                        <Icon icon="lucide:check" width={12} />
                      )}
                      {t('voting.skipProposal')}
                    </button>
                  </div>
                ) : (
                  !submitted && <p className="text-xs text-muted">{proposal.options.join(' · ')}</p>
                )}
              </section>
            ))}
            {allSkipped && (
              <p role="status" className="text-xs text-warning">
                {t('voting.chooseAtLeastOne')}
              </p>
            )}
          </>
        )}
      </div>
      {!busy && footerAction && (
        <div className="page-footer">
          <Button
            className="w-full"
            onClick={runFooterAction}
            disabled={footerAction.kind === 'submit' && footerAction.disabled}
          >
            {t(footerAction.kind === 'resume' ? 'voting.resume' : 'voting.submit')}
          </Button>
        </div>
      )}
    </div>
  )
}
