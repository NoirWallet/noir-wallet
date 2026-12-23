import { Icon } from '@iconify/react'
import { useLayoutEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { Button } from '@/popup/components/ui/button'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { useWalletStore } from '@/store/wallet-store'
import { useVotingRound } from '@/popup/hooks/useVotingRound'
import { cn } from '@/lib/utils'
import { formatVotingDate, formatVotingZec, type VotingWork } from '@/lib/voting'
import { useNavigate } from '@/popup/provider/Router'
import type { VotingRoundStatus } from '@/core/worker/types'

function VotingProgress({ work }: { work: VotingWork }) {
  const { message, count, total } = work
  const measured = count !== undefined && total !== undefined && total > 0 && count <= total
  return (
    <div role="status" className="space-y-2 py-1 text-sm font-medium">
      <div
        className={cn('flex items-center gap-2', measured ? 'justify-between' : 'justify-center')}
      >
        {!measured && (
          <Icon
            icon="lucide:loader-circle"
            width={16}
            className="shrink-0 animate-spin text-primary"
          />
        )}
        <span>{message}</span>
        {measured && (
          <span className="text-xs tabular-nums text-wallet-secondary">
            {count}/{total}
          </span>
        )}
      </div>
      {measured && (
        <div
          role="progressbar"
          aria-label={message}
          aria-valuenow={count}
          aria-valuemin={0}
          aria-valuemax={total}
          className="h-1 overflow-hidden rounded-full bg-card"
        >
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${(count / total) * 100}%` }}
          />
        </div>
      )}
    </div>
  )
}

function VotingReceipt({ status }: { status: VotingRoundStatus }) {
  const { t } = useTranslation()
  if (!status.totalVotes)
    return (
      <p role="status" className="text-sm text-muted">
        {t('voting.noVotesSubmitted')}
      </p>
    )
  const final = status.phase === 'shares_confirmed'
  const summary = (
    <span className="flex items-center gap-3">
      <Icon icon="lucide:circle-check" width={22} className="shrink-0 text-primary" />
      <span className="flex-1 space-y-1" role="status">
        <span className="block text-sm font-medium text-primary">
          {t(final ? 'voting.voteConfirmed' : 'voting.voteSubmitted')}
        </span>
        <span className="block text-xs text-wallet-secondary">
          {t('voting.votesConfirmed', { count: status.confirmedVotes, total: status.totalVotes })}
        </span>
      </span>
      {status.requiredHelpers > 0 && (
        <Icon
          icon="lucide:chevron-down"
          width={16}
          className="text-wallet-secondary group-open:rotate-180"
        />
      )}
    </span>
  )
  if (!status.requiredHelpers) return summary
  return (
    <details className="group rounded-xl bg-primary/10 p-3">
      <summary className="cursor-pointer list-none">{summary}</summary>
      <div className="mt-3 space-y-1 border-t border-border pt-3 text-xs text-wallet-secondary">
        {!final && status.trackingPending && <p>{t('voting.waitingFinal')}</p>}
        <p>
          {t('voting.sharesConfirmed', {
            count: status.confirmedHelpers,
            total: status.requiredHelpers
          })}
        </p>
      </div>
    </details>
  )
}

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
  const { goBackIfPrevious, replace } = useNavigate()
  const {
    round,
    proposals,
    eligibility,
    status,
    choices,
    savedChoices,
    choose,
    loading,
    working,
    paused,
    busy,
    readPaused,
    readError,
    eligibilityError,
    registrationStatus,
    submissionError,
    refresh,
    controls,
    runFooterAction
  } = useVotingRound({ roundId, walletId, accountId })
  const { complete, submitted, closed, canChoose, answered, allSkipped, footerAction } = controls
  const showPaused = paused && footerAction?.kind === 'resume'
  const content = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (complete) content.current?.scrollTo({ top: 0 })
  }, [complete])

  return (
    <div className="page-container">
      <PageHeader
        title={t('voting.poll')}
        showBack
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
      <div ref={content} className="page-content space-y-4">
        {readError && (
          <InlineError
            message={readError}
            tone={readPaused ? 'muted' : 'error'}
            retryLabel={readPaused ? t('voting.resume') : undefined}
            onRetry={refresh}
            retrying={busy}
          />
        )}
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
            {complete && status && <VotingReceipt status={status} />}
            <div className="flex items-center justify-between gap-2 text-sm">
              <h3 className="font-medium">
                {t('voting.proposals', { count: proposals.length || round.proposalCount })}
              </h3>
              {registrationStatus && (
                <span role="status" className="text-right text-xs text-muted">
                  {registrationStatus}
                </span>
              )}
              {canChoose && (
                <span className="text-xs text-muted">
                  {t('voting.answered', { count: answered, total: proposals.length })}
                </span>
              )}
            </div>
            {proposals.map((proposal, index) => {
              const saved = savedChoices[proposal.proposalId]
              return (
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
                            onClick={() => choose(proposal.proposalId, optionIndex)}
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
                        onClick={() => choose(proposal.proposalId, 'skip')}
                        className="inline-flex items-center gap-1 py-1 text-xs text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                      >
                        {choices[proposal.proposalId] === 'skip' && (
                          <Icon icon="lucide:check" width={12} />
                        )}
                        {t('voting.skipProposal')}
                      </button>
                    </div>
                  ) : submitted ? (
                    saved === 'skip' ? (
                      <p className="text-xs text-muted">{t('voting.skipped')}</p>
                    ) : (
                      saved !== undefined &&
                      proposal.options[saved] && (
                        <p className="flex items-start gap-1.5 text-xs text-primary">
                          <Icon icon="lucide:check" width={14} className="shrink-0" />
                          {proposal.options[saved]}
                        </p>
                      )
                    )
                  ) : (
                    !controls.registrationRejected && (
                      <p className="text-xs text-muted">{proposal.options.join(' · ')}</p>
                    )
                  )}
                </section>
              )
            })}
            {allSkipped && (
              <p role="status" className="text-xs text-warning">
                {t('voting.chooseAtLeastOne')}
              </p>
            )}
          </>
        )}
      </div>
      {complete ? (
        <div className="page-footer">
          <Button
            className="w-full"
            onClick={() => {
              if (!goBackIfPrevious('/voting')) replace('/voting')
            }}
          >
            {t('common.done')}
          </Button>
        </div>
      ) : (
        (working || (!busy && (footerAction || submissionError))) && (
          <div className="page-footer space-y-2">
            {working ? (
              <VotingProgress work={working} />
            ) : showPaused ? (
              <p role="status" className="text-xs text-muted">
                {t('voting.paused')}
              </p>
            ) : submissionError ? (
              <InlineError message={submissionError} />
            ) : null}
            {!busy && footerAction && (
              <Button
                className="w-full"
                onClick={runFooterAction}
                disabled={footerAction.kind === 'submit' && footerAction.disabled}
              >
                {t(footerAction.kind === 'resume' ? 'voting.resume' : 'voting.submit')}
              </Button>
            )}
          </div>
        )
      )}
    </div>
  )
}
