import { Icon } from '@iconify/react'
import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { Button } from '@/popup/components/ui/button'
import type { useVotingRound } from '@/popup/hooks/useVotingRound'
import { VoteSummary } from './VotingBallot'

type Ballot = ReturnType<typeof useVotingRound>
type SubmissionProps = { ballot: Ballot; done: () => void }

const stages = ['preparing', 'casting', 'finalizing'] as const

function recoveryLabel({ paused, readPaused, errorCode, controls, submissionError }: Ballot) {
  if (paused || readPaused) return 'common.continue'
  if (
    controls.registrationRejected ||
    errorCode === 'SUBMISSION_UNKNOWN' ||
    errorCode === 'RECOVERY_CONFLICT' ||
    errorCode === 'SUBMISSION_REJECTED'
  )
    return 'voting.checkStatus'
  if (errorCode === 'WALLET_NOT_SYNCED') return 'voting.checkAgain'
  if (errorCode === 'SNAPSHOT_VALIDATION_FAILED' || errorCode === 'PIR_SNAPSHOT_MISMATCH')
    return 'voting.refresh'
  return submissionError || errorCode ? 'common.retry' : 'common.continue'
}

export function VotingSubmission({ ballot, done }: SubmissionProps) {
  const { t } = useTranslation()
  const {
    stage,
    working,
    busy,
    errorCode,
    submissionError,
    powerAlreadyUsed: used,
    readError,
    canEdit,
    retry,
    editAnswers
  } = ballot
  const current = stages.indexOf(stage)
  const paused = ballot.paused || ballot.readPaused
  const error = used
    ? t('voting.usedPower')
    : submissionError ||
      readError ||
      (ballot.controls.registrationRejected && t('voting.unknownStatus'))
  const { count, total } = working ?? {}
  const measured =
    count !== undefined && total !== undefined && total > 0 && count >= 0 && count <= total
  return (
    <div className="page-container">
      <PageHeader title={t('voting.submittingVotes')} showBack onBack={done} />
      <div className="page-content space-y-6 [overflow-wrap:anywhere]">
        <h2 className="text-sm font-medium">{ballot.round?.name}</h2>
        <ol className="space-y-6 border-t border-border pt-5">
          {stages.map((step, index) => {
            const active = current === index
            const running = active && busy
            const stopped = active && !busy && (paused || error)
            const icon =
              index < current
                ? 'lucide:circle-check'
                : running
                  ? 'lucide:loader-circle'
                  : stopped
                    ? 'lucide:circle-alert'
                    : 'lucide:circle'
            return (
              <li
                key={step}
                aria-current={active ? 'step' : undefined}
                className="flex gap-3 text-sm"
              >
                <Icon
                  icon={icon}
                  width={20}
                  className={cn(
                    'shrink-0 text-muted',
                    (index < current || running) && 'text-primary',
                    running && 'animate-spin',
                    stopped && 'text-warning'
                  )}
                />
                <div className="min-w-0 flex-1 space-y-2">
                  <h3 className={cn('font-medium', index > current && 'text-muted')}>
                    {t(`voting.${step}`)}
                  </h3>
                  {running && (
                    <div
                      role="status"
                      className="flex justify-between gap-2 text-xs text-wallet-secondary"
                    >
                      <span>{working?.message ?? t('voting.checkingVote')}</span>
                      {measured && (
                        <span className="shrink-0 tabular-nums">
                          {count}/{total}
                        </span>
                      )}
                    </div>
                  )}
                  {stopped && (
                    <>
                      <p role="status" className="text-sm text-wallet-secondary">
                        {paused ? t('voting.paused') : error}
                      </p>
                      {errorCode && !paused && (
                        <details className="group text-xs">
                          <summary className="flex w-fit cursor-pointer items-center gap-1 text-primary">
                            {t('voting.showDetails')}
                            <Icon
                              icon="lucide:chevron-down"
                              width={14}
                              className="group-open:rotate-180"
                            />
                          </summary>
                          <code className="mt-2 block text-wallet-secondary">{errorCode}</code>
                        </details>
                      )}
                    </>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      </div>
      {!busy && (
        <div className="page-footer grid gap-2">
          {used || ballot.controls.closed ? (
            <Button onClick={done}>{t('common.done')}</Button>
          ) : (
            <>
              <Button onClick={() => void retry()}>{t(recoveryLabel(ballot))}</Button>
              {canEdit && (
                <Button variant="ghost" onClick={editAnswers}>
                  {t('voting.backToVote')}
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

export function VotingReceipt({ ballot, done }: SubmissionProps) {
  const { t } = useTranslation()
  const [viewVotes, setViewVotes] = useState(false)
  const { status, proposals, savedChoices } = ballot
  if (!status) return null
  const final = status.phase === 'shares_confirmed'
  const hasVotes = status.totalVotes > 0
  const canView =
    hasVotes &&
    proposals.length > 0 &&
    proposals.every(({ proposalId, options }) => {
      const choice = savedChoices[proposalId]
      return choice === 'skip' || (typeof choice === 'number' && !!options[choice])
    }) &&
    proposals.some(item => typeof savedChoices[item.proposalId] === 'number')
  const viewing = canView && viewVotes
  return (
    <div className="page-container">
      <PageHeader
        title={t(viewing ? 'voting.yourVotes' : 'voting.poll')}
        showBack
        onBack={viewing ? () => setViewVotes(false) : done}
      />
      {viewing ? (
        <VoteSummary ballot={ballot} choices={savedChoices} />
      ) : (
        <div className="page-content flex flex-col text-center">
          <section className="my-auto space-y-3 py-4">
            {hasVotes && (
              <Icon icon="lucide:circle-check" width={48} className="mx-auto text-primary" />
            )}
            <h2 role="status" className="text-xl font-medium">
              {t(
                !hasVotes
                  ? 'voting.noVotesSubmitted'
                  : final
                    ? 'voting.voteConfirmed'
                    : 'voting.voteSubmitted'
              )}
            </h2>
            <p className="text-sm text-wallet-secondary [overflow-wrap:anywhere]">
              {ballot.round?.name}
            </p>
            {hasVotes && (
              <p className="text-sm tabular-nums">
                {t('voting.votesConfirmed', {
                  count: status.confirmedVotes,
                  total: status.totalVotes
                })}
              </p>
            )}
            {status.requiredHelpers > 0 && (
              <details className="group space-y-2 text-xs text-wallet-secondary">
                <summary className="mx-auto flex w-fit cursor-pointer items-center gap-1">
                  {t('voting.showDetails')}
                  <Icon icon="lucide:chevron-down" width={14} className="group-open:rotate-180" />
                </summary>
                {!final && status.trackingPending && <p>{t('voting.waitingFinal')}</p>}
                <p>
                  {t('voting.sharesConfirmed', {
                    count: status.confirmedHelpers,
                    total: status.requiredHelpers
                  })}
                </p>
              </details>
            )}
          </section>
        </div>
      )}
      <div className="page-footer grid gap-2">
        {canView && !viewing && (
          <Button variant="ghost" onClick={() => setViewVotes(true)}>
            {t('voting.viewVotes')}
          </Button>
        )}
        <Button onClick={done}>{t('common.done')}</Button>
      </div>
    </div>
  )
}
