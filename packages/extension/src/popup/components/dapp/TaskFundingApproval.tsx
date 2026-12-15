import type { ReactNode } from 'react'
import { estimateSpreadFundingMs } from '@/core/services/task-funding'
import { formatSortAddress } from '@/lib/format'
import { formatReviewAmount } from '@/lib/number-format'
import { formatTimeOfDay, taskRequestLine } from '@/popup/services/task-authorizations'
import { Button } from '../ui/button'
import { WarningBox } from '../ui/WarningBox'
import { ApprovalWindowLayout } from './ApprovalWindowLayout'
import { ApprovalDetailCard, DAppRequestHeader } from './ApprovalRequestPresentation'
import { formatAuthorizationDuration } from './TaskAuthorizationApproval'

interface TaskFundingApprovalProps {
  readonly data: unknown
  readonly domain: string
  readonly pageUrl: string
  readonly isLoading: boolean
  readonly onDecision: (approved: boolean) => void
}

interface TaskFundingView {
  readonly phase: 'fund' | 'return'
  // Funding a paused task again: only what is still to leave Shield.
  readonly resume: boolean
  readonly taskSequence: number
  readonly scene: string
  readonly chainName: string
  readonly symbol: string
  readonly decimals: number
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

// The background builds this from a reviewed loop; anything malformed blocks approval.
function readView(data: unknown): TaskFundingView | null {
  if (!isRecord(data)) return null
  const { legs } = data
  const phase = data.phase
  if (
    (phase !== 'fund' && phase !== 'return') ||
    !Number.isSafeInteger(data.taskSequence) ||
    typeof data.scene !== 'string' ||
    typeof data.chainName !== 'string' ||
    typeof data.symbol !== 'string' ||
    !Number.isSafeInteger(data.decimals) ||
    (data.decimals as number) < 0 ||
    (data.decimals as number) > 18 ||
    (phase === 'fund' && !isDecimal(data.totalRaw)) ||
    (data.spreadMs !== undefined && !Number.isSafeInteger(data.spreadMs)) ||
    (data.pauseAfterMs !== undefined && !Number.isSafeInteger(data.pauseAfterMs)) ||
    (data.approveBy !== undefined && !Number.isSafeInteger(data.approveBy)) ||
    (data.sellTokens !== undefined &&
      (phase !== 'return' ||
        !Array.isArray(data.sellTokens) ||
        !data.sellTokens.every(
          token => typeof token === 'string' && /^0x[0-9a-f]{40}$/.test(token)
        ))) ||
    !Array.isArray(legs) ||
    legs.length === 0 ||
    !legs.every(
      leg =>
        isRecord(leg) &&
        Number.isSafeInteger(leg.legIndex) &&
        isAddress(leg.address) &&
        (phase === 'return' || isDecimal(leg.amountRaw))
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
    recovered: phase === 'return' && data.recovered === true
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
  const spreadMs = estimateSpreadFundingMs(view.legs.length, view.spreadMs)
  return (
    <ApprovalDetailCard title="What you approve">
      <div className="space-y-3 text-sm">
        <Row label="Covers">This funding only</Row>
        <Row label="Release">
          {view.spreadMs > 0
            ? `Spread over about ${formatAuthorizationDuration(spreadMs)}`
            : 'Right away'}
        </Row>
        {view.pauseAfterMs !== null ? (
          <Row label={`If ${formatAuthorizationDuration(view.pauseAfterMs)} late`}>
            Pauses and asks again
          </Row>
        ) : null}
        {view.approveBy !== null ? (
          <Row label="Approve by">{formatTimeOfDay(view.approveBy)}</Row>
        ) : null}
      </div>
    </ApprovalDetailCard>
  )
}

export function TaskFundingApproval(props: TaskFundingApprovalProps) {
  const view = readView(props.data)
  const funding = view?.phase !== 'return'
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
            Reject
          </Button>
          <Button
            className="flex-1 bg-primary hover:bg-primary/90"
            onClick={() => props.onDecision(true)}
            isLoading={props.isLoading}
            disabled={props.isLoading || view === null}
            size="lg"
          >
            {view?.resume ? 'Continue funding' : funding ? 'Fund from Shield' : 'Return to Shield'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <DAppRequestHeader
          domain={props.domain}
          pageUrl={props.pageUrl}
          action={
            view?.resume
              ? 'Continue funding a paused task'
              : funding
                ? 'Fund task from Shield'
                : 'Return task to Shield'
          }
          description={
            view
              ? taskRequestLine(view, taskAddressChain(view))
              : 'Review this task funding request.'
          }
        />
        {view ? (
          <>
            <ApprovalDetailCard title={funding ? 'Leaves Shield' : 'What happens'}>
              <div className="space-y-3 text-sm">
                {view.totalRaw !== null ? (
                  <>
                    <Row label="Total">
                      <Units raw={view.totalRaw} decimals={view.decimals} symbol={view.symbol} />
                    </Row>
                    <Row label="Network">{view.chainName}</Row>
                    <p className="text-muted">
                      Each task address receives its own amount straight from Shield. Your main
                      address never sends to them.
                    </p>
                  </>
                ) : (
                  <>
                    <p>
                      {view.recovered
                        ? `Noir Wallet found this task on chain and cannot see which tokens another device bought with it. ${view.sellTokens.length > 0 ? 'The tokens below are sold back to BNB first; any other token' : 'No token is sold back: any token'} stays on its address after it retires. All BNB goes back into your Shield balance.`
                        : view.symbol === 'BNB'
                          ? 'Every token on these addresses is sold back to BNB, and all BNB goes back into your Shield balance. Each address retires once it is empty on chain.'
                          : 'Every token on these addresses is sold back to SOL, token accounts close, and all SOL goes back into your Shield balance. Each address retires once it is empty on chain.'}
                    </p>
                    {view.sellTokens.length > 0 ? (
                      <Row label="Sold back first">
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
                      {view.legs.length > 1
                        ? 'Task addresses return one at a time, each 1.5 to 3 minutes after the one before lands. '
                        : ''}
                      Keep Noir Wallet unlocked until it finishes. Sales happen at the market price,
                      and once a task address is retired it cannot trade again.
                    </p>
                  </>
                )}
              </div>
            </ApprovalDetailCard>
            {funding ? <Terms view={view} /> : null}
            <ApprovalDetailCard title="Task addresses">
              <div className="space-y-2 text-sm">
                {view.legs.map(leg => (
                  <Row key={leg.legIndex} label={`Task address ${leg.legIndex + 1}`}>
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
          <WarningBox>The task funding request is invalid or expired.</WarningBox>
        )}
      </div>
    </ApprovalWindowLayout>
  )
}
