import type { ReactNode } from 'react'
import { estimateSpreadFundingMs } from '@/core/services/task-funding'
import { useTranslation, type Translator } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { formatReviewAmount } from '@/lib/number-format'
import { formatTimeOfDay, taskRequestLine } from '@/popup/services/task-authorizations'
import { Button } from '../ui/button'
import { WarningBox } from '../ui/WarningBox'
import { ApprovalWindowLayout } from './ApprovalWindowLayout'
import { ApprovalDetailCard, DAppRequestHeader } from './ApprovalRequestPresentation'
import { formatAuthorizationDuration, formatAuthorizationEnd } from './TaskAuthorizationApproval'

interface TaskFundingApprovalProps {
  readonly data: unknown
  readonly domain: string
  readonly pageUrl: string
  readonly favicon?: string
  readonly isLoading: boolean
  readonly onDecision: (approved: boolean) => void
}

interface ZcashFunding {
  // The Zcash network fee, in zatoshi.
  readonly feeRaw: string
  readonly expectedOutputRaw: string
  readonly minimumOutputRaw: string
  readonly outputSymbol: string
  readonly outputDecimals: number
  // More funding for an address that already trades.
  readonly topUp: boolean
}

interface TaskFundingView {
  // Withdraw sends a task's trading coin to Shield and leaves its addresses trading.
  readonly phase: 'fund' | 'return' | 'withdraw'
  // Funding a paused task again: only what is still to leave Shield.
  readonly resume: boolean
  readonly taskSequence: number
  readonly scene: string
  readonly chainName: string
  readonly symbol: string
  readonly decimals: number
  // Funding a BSC task that trades in bnbZEC.
  readonly zec: boolean
  // A BSC task Shield funds from its ZEC: amounts are ZEC, and the return comes back as ZEC.
  readonly fromZec: boolean
  readonly totalRaw: string | null
  readonly spreadMs: number
  // How late a step may run before the task pauses, so that continuing it asks again.
  readonly pauseAfterMs: number | null
  // The user can approve until then.
  readonly approveBy: number | null
  readonly legs: readonly { legIndex: number; address: string; amountRaw: string | null }[]
  // Returning: tokens the site named that the addresses hold, sold back first.
  readonly sellTokens: readonly string[]
  // Returning a task found on chain, whose other tokens stay on its addresses.
  readonly recovered: boolean
  // Funding paid from the user's Zcash account instead of Shield; amounts are then ZEC.
  readonly zcash: ZcashFunding | null
  // Funding that also lets the site trade on the task: tokens, the cap in wei, and how long.
  readonly authorization: {
    readonly tokens: readonly string[]
    readonly weiCap: string
    readonly durationMs: number
  } | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDecimal(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)
}

function isAddress(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) || /^0x[0-9a-fA-F]{40}$/.test(value))
  )
}

// Task addresses of one task all live on one chain; EVM ones are BSC here.
function taskAddressChain(view: TaskFundingView): 'BSC' | 'Solana' {
  return view.legs.some(leg => leg.address.startsWith('0x')) ? 'BSC' : 'Solana'
}

function isAuthorization(value: unknown): boolean {
  return (
    isRecord(value) &&
    Array.isArray(value.tokens) &&
    value.tokens.length > 0 &&
    value.tokens.every(token => typeof token === 'string' && /^0x[0-9a-f]{40}$/.test(token)) &&
    isDecimal(value.weiCap) &&
    Number.isSafeInteger(value.durationMs) &&
    (value.durationMs as number) > 0
  )
}

function readZcash(value: unknown): ZcashFunding | null {
  if (
    !isRecord(value) ||
    !isDecimal(value.feeRaw) ||
    !isDecimal(value.expectedOutputRaw) ||
    !isDecimal(value.minimumOutputRaw) ||
    BigInt(value.minimumOutputRaw) > BigInt(value.expectedOutputRaw) ||
    typeof value.outputSymbol !== 'string' ||
    !Number.isSafeInteger(value.outputDecimals) ||
    (value.outputDecimals as number) < 0 ||
    (value.outputDecimals as number) > 18 ||
    (value.topUp !== undefined && value.topUp !== true)
  ) {
    return null
  }
  return {
    feeRaw: value.feeRaw,
    expectedOutputRaw: value.expectedOutputRaw,
    minimumOutputRaw: value.minimumOutputRaw,
    outputSymbol: value.outputSymbol,
    outputDecimals: value.outputDecimals as number,
    topUp: value.topUp === true
  }
}

// The background builds this from a reviewed loop; anything malformed blocks approval.
function readView(data: unknown): TaskFundingView | null {
  if (!isRecord(data)) return null
  const { legs } = data
  const phase = data.phase
  const zcash = data.zcash === undefined ? null : readZcash(data.zcash)
  if (
    (phase !== 'fund' && phase !== 'return' && phase !== 'withdraw') ||
    (data.zcash !== undefined &&
      (zcash === null || phase !== 'fund' || data.symbol !== 'ZEC' || data.source !== undefined)) ||
    (phase === 'withdraw' && (data.resume !== undefined || data.recovered !== undefined)) ||
    !Number.isSafeInteger(data.taskSequence) ||
    typeof data.scene !== 'string' ||
    typeof data.chainName !== 'string' ||
    typeof data.symbol !== 'string' ||
    !Number.isSafeInteger(data.decimals) ||
    (data.decimals as number) < 0 ||
    (data.decimals as number) > 18 ||
    (phase === 'fund' && !isDecimal(data.totalRaw)) ||
    (data.pay !== undefined && (phase === 'return' || data.pay !== 'zec')) ||
    (data.source !== undefined && (data.source !== 'zec' || data.symbol !== 'ZEC')) ||
    (data.spreadMs !== undefined && !Number.isSafeInteger(data.spreadMs)) ||
    (data.pauseAfterMs !== undefined && !Number.isSafeInteger(data.pauseAfterMs)) ||
    (data.approveBy !== undefined && !Number.isSafeInteger(data.approveBy)) ||
    (data.sellTokens !== undefined &&
      (phase !== 'return' ||
        !Array.isArray(data.sellTokens) ||
        !data.sellTokens.every(
          token => typeof token === 'string' && /^0x[0-9a-f]{40}$/.test(token)
        ))) ||
    (data.authorization !== undefined &&
      (phase !== 'fund' || data.resume === true || !isAuthorization(data.authorization))) ||
    !Array.isArray(legs) ||
    legs.length === 0 ||
    !legs.every(
      leg =>
        isRecord(leg) &&
        Number.isSafeInteger(leg.legIndex) &&
        isAddress(leg.address) &&
        (phase !== 'fund' || isDecimal(leg.amountRaw))
    )
  ) {
    return null
  }
  return {
    phase,
    resume: phase === 'fund' && data.resume === true,
    taskSequence: data.taskSequence as number,
    scene: data.scene,
    chainName: data.chainName,
    symbol: data.symbol,
    decimals: data.decimals as number,
    zec: data.pay === 'zec',
    fromZec: data.source === 'zec',
    totalRaw: phase === 'fund' ? (data.totalRaw as string) : null,
    spreadMs: (data.spreadMs as number | undefined) ?? 0,
    pauseAfterMs: (data.pauseAfterMs as number | undefined) ?? null,
    approveBy: (data.approveBy as number | undefined) ?? null,
    legs: (legs as Record<string, unknown>[]).map(leg => ({
      legIndex: leg.legIndex as number,
      address: leg.address as string,
      amountRaw: isDecimal(leg.amountRaw) ? leg.amountRaw : null
    })),
    sellTokens: (data.sellTokens as readonly string[] | undefined) ?? [],
    recovered: phase === 'return' && data.recovered === true,
    zcash,
    authorization:
      data.authorization === undefined
        ? null
        : (data.authorization as NonNullable<TaskFundingView['authorization']>)
  }
}

function exactUnits(raw: string, decimals: number): string {
  const value = BigInt(raw)
  const unit = 10n ** BigInt(decimals)
  const fraction = (value % unit).toString().padStart(decimals, '0').replace(/0+$/, '')
  return `${(value / unit).toString()}${fraction ? `.${fraction}` : ''}`
}

// Rounded for the narrow panel, marked with ≈ when it is; the exact amount is in the tooltip.
function Units({ raw, decimals, symbol }: { raw: string; decimals: number; symbol: string }) {
  const amount = formatReviewAmount(exactUnits(raw, decimals))
  return (
    <span className="font-sans tabular-nums" title={`${amount.full} ${symbol}`}>
      {amount.isRounded ? '≈ ' : ''}
      {amount.display} {symbol}
    </span>
  )
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 text-right">{children}</span>
    </div>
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
  readonly zcash: ZcashFunding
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

export function TaskFundingApproval(props: TaskFundingApprovalProps) {
  const { t } = useTranslation()
  const view = readView(props.data)
  const funding = view?.phase === 'fund' || view === null
  const pay = view?.zec ? 'bnbZEC' : 'BNB'
  return (
    <ApprovalWindowLayout
      footer={
        <div className="flex gap-3">
          <Button
            variant="outline"
            className="flex-1"
            onClick={() => props.onDecision(false)}
            disabled={props.isLoading}
            size="lg"
          >
            {t('dapp.reject')}
          </Button>
          <Button
            className="flex-1 bg-primary hover:bg-primary/90"
            onClick={() => props.onDecision(true)}
            isLoading={props.isLoading}
            disabled={props.isLoading || view === null}
            size="lg"
          >
            {buttonName(view, t)}
          </Button>
        </div>
      }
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
    </ApprovalWindowLayout>
  )
}
