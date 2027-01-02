import {
  readTaskAuthorizationView,
  type TaskAuthorizationView
} from '@/services/task/task-approval'
import { useTranslation } from '@/i18n'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatSortAddress } from '@/lib/format'
import {
  formatAuthorizationEnd,
  taskAddressCount,
  taskRequestLine
} from '@/services/task/task-authorizations'
import { WarningBox } from '../ui/WarningBox'
import { DecisionWindow, type SiteApprovalProps } from './ApprovalWindowLayout'
import {
  ApprovalDetailRow as Row,
  ApprovalDetailCard,
  DAppRequestHeader
} from './ApprovalRequestPresentation'

function Summary({ view }: { readonly view: TaskAuthorizationView }) {
  const { t } = useTranslation()
  const native = view.pay === 'ZEC' ? 'BNB, ZEC' : (view.pay ?? 'SOL')
  const tokens = view.tokenCaps.length
  const addresses = taskAddressCount(view.legs.length, t)
  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-sm">
      <p>
        {tokens > 0
          ? t('tasks.allowTokens', {
              tokens: tokens === 1 ? t('tasks.oneToken') : t('tasks.tokenCount', { count: tokens }),
              addresses
            })
          : t('tasks.allowAddresses', { addresses })}
      </p>
      <p className="text-muted">{t('tasks.afterExpiry', { native })}</p>
    </div>
  )
}

// How much the permission covers and until when, for the tokens it names.
function Limits({ view }: { readonly view: TaskAuthorizationView }) {
  const { t, locale } = useTranslation()
  const ends = (
    <Row label={t('tasks.ends')}>{formatAuthorizationEnd(view.durationMs, t, locale)}</Row>
  )
  return (
    <ApprovalDetailCard title={t('tasks.limits')}>
      <div className="space-y-3 text-sm">
        {view.chain === 'bsc' ? (
          <>
            <Row label={t('tasks.buyLimit', { pay: view.pay ?? 'BNB' })}>
              <span className="font-sans tabular-nums">
                {formatBaseUnitDecimalAmount(view.lamportsCap, 18)} {view.pay ?? 'BNB'}
              </span>
            </Row>
            {ends}
            {view.tokenCaps.map(cap => (
              <div key={cap.mint}>
                <p className="text-muted">{t('portfolio.token')}</p>
                <p className="font-mono text-xs break-all">{cap.mint}</p>
              </div>
            ))}
          </>
        ) : (
          <>
            <Row label={t('tasks.solOut')}>
              <span className="font-sans tabular-nums">
                {formatBaseUnitDecimalAmount(view.lamportsCap, 9)} SOL
              </span>
            </Row>
            {ends}
            {view.tokenCaps.map(cap => (
              <Row key={cap.mint} label={t('tasks.transferCap')}>
                <span className="flex flex-col items-end gap-1" title={cap.mint}>
                  <span className="font-sans tabular-nums">
                    {cap.amountRaw} {t('tasks.rawUnits')}
                  </span>
                  <span className="font-mono">{formatSortAddress(cap.mint)}</span>
                </span>
              </Row>
            ))}
            {view.tokenCaps.length === 0 && (
              <Row label={t('tasks.tokensOut')}>{t('dapp.none')}</Row>
            )}
            <Row label={t('tasks.priorityFee')}>
              <span className="font-sans tabular-nums">
                {formatBaseUnitDecimalAmount(view.maxPriorityFeeLamports, 9)} SOL
              </span>
            </Row>
          </>
        )}
      </div>
    </ApprovalDetailCard>
  )
}

export function TaskAuthorizationApproval(props: SiteApprovalProps) {
  const { t } = useTranslation()
  const view = readTaskAuthorizationView(props.data)
  return (
    <DecisionWindow
      isLoading={props.isLoading}
      onDecision={props.onDecision}
      ready={view !== null}
      confirmLabel={t('tasks.authorize')}
    >
      <div className="space-y-4">
        <DAppRequestHeader
          domain={props.domain}
          pageUrl={props.pageUrl}
          favicon={props.favicon}
          action={t('tasks.authorizeTask')}
          description={
            view
              ? taskRequestLine(view, view.chain === 'bsc' ? 'BSC' : 'Solana', t)
              : t('tasks.reviewAuthorization')
          }
        />
        {view ? (
          <>
            {' '}
            <Summary view={view} />
            <Limits view={view} />
            <ApprovalDetailCard title={t(view.chain === 'bsc' ? 'tasks.trades' : 'tasks.signs')}>
              <div className="space-y-3 text-sm">
                <p>
                  {view.chain === 'bsc'
                    ? t('tasks.tradesDescription', { pay: view.pay ?? 'BNB' })
                    : t('tasks.signsDescription')}
                </p>
                <p className="text-muted">
                  {view.chain === 'bsc'
                    ? t('tasks.salesRestriction', { pay: view.pay ?? 'BNB' })
                    : t('tasks.jupiter')}
                </p>
                <Row label={t('send.network')}>{view.chainName}</Row>
              </div>
            </ApprovalDetailCard>
            {view.chain === 'solana' && (
              <ApprovalDetailCard title={t('tasks.destinations')}>
                <div className="space-y-2 text-sm">
                  <p className="text-muted">{t('tasks.destinationsIntro')}</p>
                  {view.destinations.length === 0 ? (
                    <p>{t('tasks.noDestinations')}</p>
                  ) : (
                    view.destinations.map(destination => (
                      <p key={destination} className="font-mono" title={destination}>
                        {formatSortAddress(destination)}
                      </p>
                    ))
                  )}
                </div>
              </ApprovalDetailCard>
            )}
            <ApprovalDetailCard title={t('tasks.addresses')}>
              <div className="space-y-2 text-sm">
                {view.legs.map(leg => (
                  <Row key={leg.legIndex} label={t('tasks.address', { number: leg.legIndex + 1 })}>
                    <span className="font-mono" title={leg.address}>
                      {formatSortAddress(leg.address)}
                    </span>
                  </Row>
                ))}
              </div>
            </ApprovalDetailCard>
          </>
        ) : (
          <WarningBox>{t('tasks.invalidAuthorization')}</WarningBox>
        )}
      </div>
    </DecisionWindow>
  )
}
