import { Icon } from '@iconify/react'
import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'
import { formatVotingDescription, formatVotingZec, type VotingChoices } from '@/lib/voting'
import { Button } from '@/popup/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/popup/components/ui/dialog'
import type { useVotingRound } from '@/popup/hooks/useVotingRound'

type Ballot = ReturnType<typeof useVotingRound>

export function VotingQuestions({ ballot }: { ballot: Ballot }) {
  const { t } = useTranslation()
  const { proposals, proposalDescriptions, controls, choose, canEdit, confirmation } = ballot
  const choices = controls.canChoose ? ballot.choices : ballot.savedChoices
  const descriptions = new Map(
    proposalDescriptions.map(item => [item.proposalId, item.description])
  )
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">
          {t('voting.proposals', { count: proposals.length })}
        </h3>
        {confirmation && (
          <span
            role="status"
            className={cn(
              'flex items-center gap-1 text-xs',
              ballot.status?.totalVotes ? 'text-primary' : 'text-muted'
            )}
          >
            {!!ballot.status?.totalVotes && <Icon icon="lucide:circle-check" width={15} />}
            {confirmation}
          </span>
        )}
        {controls.canChoose && (
          <span role="status" className="text-xs tabular-nums text-muted">
            {t('voting.answered', { count: controls.answered, total: proposals.length })}
          </span>
        )}
      </div>
      {proposals.map(({ proposalId, title, options }, index) => {
        const text = descriptions.get(proposalId)?.trim()
        const description = text && text !== title.trim() ? formatVotingDescription(text) : null
        const choice = choices?.[proposalId]
        return (
          <section
            key={proposalId}
            className="space-y-3 rounded-lg border border-border p-3 text-sm"
          >
            <h4 className="font-medium leading-5">
              <span className="mr-2 text-muted">{index + 1}.</span>
              {title}
              {choice === 'skip' && (
                <span className="ml-2 text-xs font-normal text-muted">{t('voting.skipped')}</span>
              )}
            </h4>
            {description && (
              <p className="whitespace-pre-wrap text-xs leading-5 text-wallet-secondary">
                {description.text}
                {description.issue && (
                  <a
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                    href={description.issue.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {description.issue.label}
                    <Icon icon="lucide:external-link" width={12} />
                  </a>
                )}
              </p>
            )}
            <div
              role="group"
              aria-label={title}
              className={cn(
                'grid gap-2',
                options.length <= 3 && options.every(option => option.length <= 10)
                  ? 'grid-flow-col auto-cols-fr'
                  : 'grid-cols-1'
              )}
            >
              {options.map((option, optionIndex) => {
                const selected = choice === optionIndex
                return (
                  <button
                    key={optionIndex}
                    type="button"
                    aria-pressed={selected}
                    disabled={!canEdit}
                    onClick={canEdit ? () => choose(proposalId, optionIndex) : undefined}
                    className={cn(
                      'flex min-h-9 min-w-0 items-center justify-center gap-1 rounded-lg border px-2 py-2 text-xs focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-default',
                      selected
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border enabled:hover:bg-card'
                    )}
                  >
                    {selected && <Icon icon="lucide:check" width={14} className="shrink-0" />}
                    <span>{option}</span>
                  </button>
                )
              })}
            </div>
          </section>
        )
      })}
    </>
  )
}

export function ReviewAction({ ballot }: { ballot: Ballot }) {
  const { t } = useTranslation()
  const [confirm, setConfirm] = useState(false)
  const { controls, proposals, canEdit, openReview } = ballot
  const skipped = proposals.length - controls.answered
  const disabled = !canEdit || !controls.canSubmit
  return (
    <div className="page-footer">
      <Button
        className="w-full"
        disabled={disabled}
        onClick={() => (skipped ? setConfirm(true) : openReview())}
      >
        {t('voting.reviewAnswers')}
      </Button>
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent showCloseButton={false} className="sm:max-w-[343px] p-5">
          <DialogTitle className="flex items-center gap-2 leading-6">
            <Icon icon="lucide:circle-alert" width={20} className="shrink-0 text-warning" />
            {t('voting.skipTitle')}
          </DialogTitle>
          <DialogDescription className="leading-5 text-wallet-secondary">
            {t('voting.skipDescription', { count: skipped, total: proposals.length })}
          </DialogDescription>
          <div className="grid gap-2">
            <Button disabled={disabled} onClick={openReview}>
              {t('voting.continueReview')}
            </Button>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              {t('voting.keepVoting')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function VoteSummary({ ballot, choices }: { ballot: Ballot; choices: VotingChoices }) {
  const { t } = useTranslation()
  const { proposals, eligibility, round } = ballot
  const entries = proposals.map((proposal, index) => ({
    ...proposal,
    number: index + 1,
    choice: choices[proposal.proposalId]
  }))
  const selected = entries.filter(item => typeof item.choice === 'number')
  const skipped = entries.filter(item => item.choice === 'skip')
  return (
    <div className="page-content space-y-4 text-sm [overflow-wrap:anywhere]">
      <h2 className="text-base font-medium">{round?.name}</h2>
      <dl className="grid grid-cols-[1fr_auto] gap-2 border-y border-border py-3 text-wallet-secondary [&>dd]:text-right [&>dd]:font-medium [&>dd]:text-foreground">
        {eligibility && (
          <>
            <dt>{t('voting.votingPower')}</dt>
            <dd>{formatVotingZec(eligibility.votingPower)} ZEC</dd>
          </>
        )}
        <dt>{t('voting.selected')}</dt>
        <dd>{selected.length}</dd>
        <dt>{t('voting.skipped')}</dt>
        <dd>{skipped.length}</dd>
      </dl>
      {selected.map(({ proposalId, number, title, options, choice }) => (
        <section key={proposalId} className="space-y-2">
          <h3 className="font-medium">
            <span className="mr-2 text-muted">{number}.</span>
            {title}
          </h3>
          <p className="flex items-start gap-1.5 text-primary">
            <Icon icon="lucide:check" width={16} className="mt-0.5 shrink-0" />
            {typeof choice === 'number' && options[choice]}
          </p>
        </section>
      ))}
      {skipped.length > 0 && (
        <details className="group space-y-3 border-t border-border pt-3 text-wallet-secondary">
          <summary className="flex cursor-pointer items-center justify-between gap-2">
            {t('voting.skippedProposals', { count: skipped.length })}
            <Icon icon="lucide:chevron-down" width={16} className="group-open:rotate-180" />
          </summary>
          {skipped.map(({ proposalId, number, title }) => (
            <p key={proposalId}>
              {number}. {title}
            </p>
          ))}
        </details>
      )}
    </div>
  )
}
