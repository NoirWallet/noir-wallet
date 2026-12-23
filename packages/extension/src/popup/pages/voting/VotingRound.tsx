import { Icon } from '@iconify/react'
import { useLocation } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { Button } from '@/popup/components/ui/button'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { useWalletStore } from '@/store/wallet-store'
import { useVotingRound } from '@/popup/hooks/useVotingRound'
import { formatVotingDate, formatVotingZec } from '@/lib/voting'
import { useNavigate } from '@/popup/provider/Router'
import { ReviewAction, VoteSummary, VotingQuestions } from './VotingBallot'
import { VotingReceipt, VotingSubmission } from './VotingSubmission'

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
  const { t } = useTranslation()
  const { goBackIfPrevious, replace } = useNavigate()
  const ballot = useVotingRound({ roundId, walletId, accountId })
  const {
    round,
    eligibility,
    status,
    loading,
    busy,
    readPaused,
    readError,
    eligibilityError,
    refresh,
    controls,
    review
  } = ballot
  const done = () => {
    if (!goBackIfPrevious('/voting')) replace('/voting')
  }
  if (ballot.showReceipt) return <VotingReceipt ballot={ballot} done={done} />
  if (ballot.showSubmission) return <VotingSubmission ballot={ballot} done={done} />
  if (review) {
    return (
      <div className="page-container">
        <PageHeader title={t('voting.reviewVote')} showBack onBack={ballot.editAnswers} />
        <VoteSummary ballot={ballot} choices={review.choices} />
        <div className="page-footer">
          <Button
            className="w-full"
            disabled={!ballot.canEdit || !controls.canSubmit}
            onClick={() => void ballot.submitReview()}
          >
            {t('voting.submit')}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="page-container">
      <PageHeader title={t('voting.poll')} showBack />
      <div className="page-content space-y-4 [overflow-wrap:anywhere]">
        {readError && (
          <InlineError
            message={readError}
            tone={readPaused ? 'muted' : 'error'}
            retryLabel={readPaused ? t('common.continue') : undefined}
            onRetry={refresh}
            retrying={busy}
          />
        )}
        {loading && !round && <ListSkeleton rows={3} label={t('voting.loadingPoll')} card />}
        {round && (
          <>
            <section className="space-y-2">
              <h2 className="text-lg font-medium">{round.name}</h2>
              <div className="flex items-center justify-between gap-3 text-xs text-muted">
                <span>
                  {t(controls.closed ? 'voting.ended' : 'voting.ends', {
                    date: formatVotingDate(round.endsAt)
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
            {!readError && (
              <section className="space-y-2 border-b border-border pb-3 text-sm">
                {eligibility ? (
                  <>
                    <div className="flex justify-between gap-3">
                      <span className="text-muted">{t('voting.votingPower')}</span>
                      <strong className="break-all text-right">
                        {formatVotingZec(eligibility.votingPower)} ZEC
                      </strong>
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
            )}
            {!controls.complete &&
              (status?.phase === 'round_rejected' || ballot.powerAlreadyUsed) && (
                <div className="flex items-center justify-between gap-2 text-sm text-wallet-secondary">
                  <span>
                    {t(ballot.powerAlreadyUsed ? 'voting.usedPower' : 'voting.unknownStatus')}
                  </span>
                  {!ballot.powerAlreadyUsed && !readError && (
                    <button
                      type="button"
                      className="text-primary"
                      disabled={busy}
                      onClick={refresh}
                    >
                      {t('voting.checkStatus')}
                    </button>
                  )}
                </div>
              )}
            {ballot.proposals.length > 0 && <VotingQuestions ballot={ballot} />}
          </>
        )}
      </div>
      {controls.canCheckDelegation ? (
        <div className="page-footer">
          <Button className="w-full" disabled={busy} onClick={ballot.retry}>
            {t('common.continue')}
          </Button>
        </div>
      ) : controls.canChoose ? (
        <ReviewAction ballot={ballot} />
      ) : null}
    </div>
  )
}
