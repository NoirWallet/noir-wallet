import {
  readTaskFundingView,
  type TaskFundingView,
  taskAddressChain
} from '@/services/task/task-approval'
import { estimateSpreadFundingMs } from '@/services/task'
import { useTranslation, type Translator } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { formatBaseUnitDecimalAmount, formatReviewAmount } from '@/lib/number-format'
import {
  formatAuthorizationDuration,
  formatAuthorizationEnd,
  formatTimeOfDay,
  taskRequestLine
} from '@/services/task/task-authorizations'
import { WarningBox } from '../ui/WarningBox'
import { DecisionWindow, type SiteApprovalProps } from './ApprovalWindowLayout'
import {
  ApprovalDetailRow as Row,
  ApprovalDetailCard,
  DAppRequestHeader
} from './ApprovalRequestPresentation'
// Rounded for the narrow panel, marked with ≈ when it is; the exact amount is in the tooltip.
function Units({ raw, decimals, symbol }: { raw: string; decimals: number; symbol: string }) {
  const amount = formatReviewAmount(formatBaseUnitDecimalAmount(raw, decimals))
  return (
    <span className="font-sans tabular-nums" title={`${amount.full} ${symbol}`}>
      {amount.isRounded ? '≈ ' : ''}
      {amount.display} {symbol}
    </span>
  )
}

// What approving allows, and for how long.
function Terms({ view }: { readonly view: TaskFundingView }) {
  const { t, locale } = useTranslation()
  const spreadMs = estimateSpreadFundingMs(view.legs.length, view.spreadMs)
  return (
    <ApprovalDetailCard title={t('tasks.terms')}>
      <div className="space-y-3 text-sm">
        <Row label={t('tasks.covers')}>
          {view.authorization ? t('tasks.includesTrading') : t('tasks.fundingOnly')}
        </Row>
        <Row label={t('tasks.release')}>
          {view.zcash
            ? t('tasks.onceApproved')
            : view.spreadMs > 0
              ? t('tasks.spreadOver', { duration: formatAuthorizationDuration(spreadMs, t) })
              : t('tasks.rightAway')}
        </Row>
        {view.pauseAfterMs !== null ? (
          <Row
            label={t('tasks.ifLate', {
              duration: formatAuthorizationDuration(view.pauseAfterMs, t)
            })}
          >
            {t('tasks.askAgain')}
          </Row>
        ) : null}
        {view.approveBy !== null ? (
          <Row label={t('tasks.approveBy')}>{formatTimeOfDay(view.approveBy, locale)}</Row>
        ) : null}
      </div>
    </ApprovalDetailCard>
  )
}

// The trading permission approved with this funding, as the trading window words it.
function Trading({
  view,
  authorization
}: {
  readonly view: TaskFundingView
  readonly authorization: NonNullable<TaskFundingView['authorization']>
}) {
  const { t, locale } = useTranslation()
  const pay = view.zec ? 'ZEC' : 'BNB'
  const tokens = authorization.tokens.length
  return (
    <ApprovalDetailCard title={t('tasks.thenTrades')}>
      <div className="space-y-3 text-sm">
        <p>
          {t('tasks.tradingTerms', {
            tokens: tokens === 1 ? t('tasks.oneToken') : t('tasks.tokenCount', { count: tokens }),
            pay: view.zec ? 'bnbZEC' : 'BNB'
          })}
        </p>
        <Row label={t('tasks.buyLimit', { pay })}>
          <Units raw={authorization.weiCap} decimals={18} symbol={pay} />
        </Row>
        <Row label={t('tasks.ends')}>
          {formatAuthorizationEnd(authorization.durationMs, t, locale)}
        </Row>
        {authorization.tokens.map(token => (
          <div key={token}>
            <p className="text-muted">{t('portfolio.token')}</p>
            <p className="font-mono text-xs break-all">{token}</p>
          </div>
        ))}
        <p className="text-muted">
          {t('tasks.salesRestriction', { pay })} {t('tasks.permissionExpiry')}
        </p>
      </div>
    </ApprovalDetailCard>
  )
}

// Funding paid from the user's own Zcash account through a NEAR Intents swap.
function FromZcash({
  view,
  zcash
}: {
  readonly view: TaskFundingView
  readonly zcash: NonNullable<TaskFundingView['zcash']>
}) {
  const { t } = useTranslation()
  return (
    <ApprovalDetailCard title={t('tasks.leavesZcash')}>
      <div className="space-y-3 text-sm">
        <Row label={t('send.amount')}>
          <Units raw={view.totalRaw ?? '0'} decimals={view.decimals} symbol={view.symbol} />
        </Row>
        <Row label={t('tasks.zcashFee')}>
          <Units raw={zcash.feeRaw} decimals={view.decimals} symbol={view.symbol} />
        </Row>
        <Row label={t('tasks.estimatedOutput')}>
          <Units
            raw={zcash.expectedOutputRaw}
            decimals={zcash.outputDecimals}
            symbol={zcash.outputSymbol}
          />
        </Row>
        <Row label={t('tasks.minimumOutput')}>
          <Units
            raw={zcash.minimumOutputRaw}
            decimals={zcash.outputDecimals}
            symbol={zcash.outputSymbol}
          />
        </Row>
        <Row label={t('send.network')}>{view.chainName}</Row>
        <p className="text-muted">{t('tasks.zcashSwap', { symbol: zcash.outputSymbol })}</p>
        {view.zec ? (
          <p className="text-muted">{t('tasks.zcashTrading', { symbol: zcash.outputSymbol })}</p>
        ) : null}
        <p className="text-muted">
          {zcash.topUp
            ? t('tasks.topUpTrading')
            : t('tasks.returnsAsZec', { symbol: zcash.outputSymbol })}
        </p>
      </div>
    </ApprovalDetailCard>
  )
}

function actionName(view: TaskFundingView | null, t: Translator): string {
  if (view?.phase === 'return') return t('tasks.returnTask')
  if (view?.phase === 'withdraw') return t('tasks.withdrawTask')
  if (view?.resume) return t('tasks.resumeTask')
  if (view?.authorization) return t('tasks.fundTaskAndTrade')
  if (view?.zcash) return view.zcash.topUp ? t('tasks.topUpTask') : t('tasks.fundTaskZcash')
  return t('tasks.fundTaskShield')
}

function buttonName(view: TaskFundingView | null, t: Translator): string {
  if (view?.phase === 'return') return t('tasks.return')
  if (view?.phase === 'withdraw') return t('tasks.withdraw')
  if (view?.resume) return t('tasks.resumeFunding')
  if (view?.authorization) return t('tasks.fundAndTrade')
  if (view?.zcash) return view.zcash.topUp ? t('tasks.topUpZcash') : t('tasks.fundZcash')
  return t('tasks.fundShield')
}

export function TaskFundingApproval(props: SiteApprovalProps) {
  const { t } = useTranslation()
  const view = readTaskFundingView(props.data)
  const funding = view?.phase === 'fund' || view === null
  const pay = view?.zec ? 'bnbZEC' : 'BNB'
  return (
    <DecisionWindow
      isLoading={props.isLoading}
      onDecision={props.onDecision}
      ready={view !== null}
      confirmLabel={buttonName(view, t)}
    >
      <div className="space-y-4">
        <DAppRequestHeader
          domain={props.domain}
          pageUrl={props.pageUrl}
          favicon={props.favicon}
          action={actionName(view, t)}
          description={
            view
              ? taskRequestLine(view, taskAddressChain(view), t)
              : t('tasks.reviewFundingRequest')
          }
        />
        {view ? (
          <>
            {view.zcash ? <FromZcash view={view} zcash={view.zcash} /> : null}
            {view.phase === 'withdraw' ? (
              <ApprovalDetailCard title={t('tasks.whatHappens')}>
                <div className="space-y-3 text-sm">
                  <p>
                    {t(view.fromZec ? 'tasks.withdrawZec' : 'tasks.withdrawBalance', { pay })}{' '}
                    {t('tasks.tokensStay')}
                  </p>
                  <p className="text-muted">{t('tasks.notRetired')}</p>
                </div>
              </ApprovalDetailCard>
            ) : null}
            {view.zcash || view.phase === 'withdraw' ? null : (
              <ApprovalDetailCard
                title={funding ? t('tasks.leavesShield') : t('tasks.whatHappens')}
              >
                <div className="space-y-3 text-sm">
                  {view.totalRaw !== null ? (
                    <>
                      <Row label={t('portfolio.total')}>
                        <Units raw={view.totalRaw} decimals={view.decimals} symbol={view.symbol} />
                      </Row>
                      <Row label={t('send.network')}>{view.chainName}</Row>
                      <p className="text-muted">{t('tasks.directFromShield')}</p>
                      {view.fromZec ? <p className="text-muted">{t('tasks.shieldSwap')}</p> : null}
                      {view.zec ? <p className="text-muted">{t('tasks.shieldTrading')}</p> : null}
                    </>
                  ) : (
                    <>
                      <p>
                        {view.recovered ? (
                          <>
                            {t('tasks.foundOnChain')}{' '}
                            {view.sellTokens.length > 0
                              ? t('tasks.sellListed')
                              : t('tasks.sellNone')}{' '}
                            {t('tasks.allBnb')}
                          </>
                        ) : (
                          <>
                            {view.fromZec
                              ? t('tasks.sellForZec')
                              : taskAddressChain(view) === 'BSC'
                                ? t('tasks.sellForBnb')
                                : t('tasks.sellForSol')}{' '}
                            {t('tasks.retireEmpty')}
                          </>
                        )}
                      </p>
                      {view.sellTokens.length > 0 ? (
                        <Row label={t('tasks.soldFirst')}>
                          <span className="flex flex-col items-end gap-1 font-mono">
                            {view.sellTokens.map(token => (
                              <span key={token} title={token}>
                                {formatSortAddress(token)}
                              </span>
                            ))}
                          </span>
                        </Row>
                      ) : null}
                      <p className="text-muted">
                        {view.legs.length > 1 ? `${t('tasks.staggered')} ` : ''}
                        {t('tasks.marketWarning')}
                      </p>
                    </>
                  )}
                </div>
              </ApprovalDetailCard>
            )}
            {funding ? <Terms view={view} /> : null}
            {view.authorization ? <Trading view={view} authorization={view.authorization} /> : null}
            <ApprovalDetailCard title={t('tasks.addresses')}>
              <div className="space-y-2 text-sm">
                {view.legs.map(leg => (
                  <Row key={leg.legIndex} label={t('tasks.address', { number: leg.legIndex + 1 })}>
                    <span className="flex flex-col items-end gap-1">
                      {leg.amountRaw !== null && (
                        <Units raw={leg.amountRaw} decimals={view.decimals} symbol={view.symbol} />
                      )}
                      <span className="font-mono" title={leg.address}>
                        {formatSortAddress(leg.address)}
                      </span>
                    </span>
                  </Row>
                ))}
              </div>
            </ApprovalDetailCard>
          </>
        ) : (
          <WarningBox>{t('tasks.invalidFunding')}</WarningBox>
        )}
      </div>
    </DecisionWindow>
  )
}
