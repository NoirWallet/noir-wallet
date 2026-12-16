import type { ReactNode } from 'react'
import { estimateSpreadFundingMs } from '@/core/services/task-funding'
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
  const spreadMs = estimateSpreadFundingMs(view.legs.length, view.spreadMs)
  return (
    <ApprovalDetailCard title="What you approve">
      <div className="space-y-3 text-sm">
        <Row label="Covers">
          {view.authorization ? 'This funding, then trading below' : 'This funding only'}
        </Row>
        <Row label="Release">
          {view.zcash
            ? 'Once you approve'
            : view.spreadMs > 0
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

// The trading permission approved with this funding, as the trading window words it.
function Trading({
  view,
  authorization
}: {
  readonly view: TaskFundingView
  readonly authorization: NonNullable<TaskFundingView['authorization']>
}) {
  const pay = view.zec ? 'ZEC' : 'BNB'
  const tokens = authorization.tokens.length
  return (
    <ApprovalDetailCard title="Then trades without asking">
      <div className="space-y-3 text-sm">
        <p>
          Once the funding arrives, this site may trade{' '}
          {tokens === 1 ? 'one token' : `${tokens} tokens`} from these task addresses without asking
          each time: buys and sales the wallet builds itself on four.meme, Flap and PancakeSwap,
          paying with {view.zec ? 'bnbZEC' : 'BNB'}.
        </p>
        <Row label={`Most ${pay} the buys may spend`}>
          <Units raw={authorization.weiCap} decimals={18} symbol={pay} />
        </Row>
        <Row label="Ends">{formatAuthorizationEnd(authorization.durationMs)}</Row>
        {authorization.tokens.map(token => (
          <div key={token}>
            <p className="text-muted">Token</p>
            <p className="font-mono text-xs break-all">{token}</p>
          </div>
        ))}
        <p className="text-muted">
          Sales only bring {pay} back to the same task address, and nothing can be sent to another
          address. Any other transaction still asks for your approval. When the permission ends,
          nothing moves, and you can allow trading again.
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
  return (
    <ApprovalDetailCard title="Leaves your Zcash account">
      <div className="space-y-3 text-sm">
        <Row label="Amount">
          <Units raw={view.totalRaw ?? '0'} decimals={view.decimals} symbol={view.symbol} />
        </Row>
        <Row label="Zcash network fee">
          <Units raw={zcash.feeRaw} decimals={view.decimals} symbol={view.symbol} />
        </Row>
        <Row label="Arrives as about">
          <Units
            raw={zcash.expectedOutputRaw}
            decimals={zcash.outputDecimals}
            symbol={zcash.outputSymbol}
          />
        </Row>
        <Row label="At least">
          <Units
            raw={zcash.minimumOutputRaw}
            decimals={zcash.outputDecimals}
            symbol={zcash.outputSymbol}
          />
        </Row>
        <Row label="Network">{view.chainName}</Row>
        <p className="text-muted">
          Sent from your shielded ZEC. NEAR Intents swaps it into {zcash.outputSymbol} and pays it
          straight to the task address, after a few Zcash blocks confirm it, usually several
          minutes. If the swap cannot be filled, the ZEC comes back to your Zcash account.
        </p>
        {view.zec ? (
          <p className="text-muted">
            This task trades in ZEC: once the {zcash.outputSymbol} arrives, the task address swaps
            it into bnbZEC on PancakeSwap, keeping a little {zcash.outputSymbol} for gas.
          </p>
        ) : null}
        <p className="text-muted">
          {zcash.topUp
            ? 'The task address keeps trading while this is on its way.'
            : `When the task returns, its ${zcash.outputSymbol} goes into your Shield balance as ZEC.`}
        </p>
      </div>
    </ApprovalDetailCard>
  )
}

function actionName(view: TaskFundingView | null): string {
  if (view?.phase === 'return') return 'Return task to Shield'
  if (view?.phase === 'withdraw') return 'Withdraw task to Shield'
  if (view?.resume) return 'Continue funding a paused task'
  if (view?.authorization) return 'Fund task and allow trading'
  if (view?.zcash) return view.zcash.topUp ? 'Top up task from Zcash' : 'Fund task from Zcash'
  return 'Fund task from Shield'
}

function buttonName(view: TaskFundingView | null): string {
  if (view?.phase === 'return') return 'Return to Shield'
  if (view?.phase === 'withdraw') return 'Withdraw to Shield'
  if (view?.resume) return 'Continue funding'
  if (view?.authorization) return 'Fund and allow trading'
  if (view?.zcash) return view.zcash.topUp ? 'Top up from Zcash' : 'Fund from Zcash'
  return 'Fund from Shield'
}

export function TaskFundingApproval(props: TaskFundingApprovalProps) {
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
            Reject
          </Button>
          <Button
            className="flex-1 bg-primary hover:bg-primary/90"
            onClick={() => props.onDecision(true)}
            isLoading={props.isLoading}
            disabled={props.isLoading || view === null}
            size="lg"
          >
            {buttonName(view)}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <DAppRequestHeader
          domain={props.domain}
          pageUrl={props.pageUrl}
          action={actionName(view)}
          description={
            view
              ? taskRequestLine(view, taskAddressChain(view))
              : 'Review this task funding request.'
          }
        />
        {view ? (
          <>
            {view.zcash ? <FromZcash view={view} zcash={view.zcash} /> : null}
            {view.phase === 'withdraw' ? (
              <ApprovalDetailCard title="What happens">
                <div className="space-y-3 text-sm">
                  <p>
                    The {pay} on these addresses goes back into your Shield balance
                    {view.fromZec ? ' as ZEC, swapped through NEAR Intents' : ''}. The tokens they
                    bought stay on them, with a little BNB for the gas to sell them later.
                  </p>
                  <p className="text-muted">
                    The addresses are not retired: they trade again once the withdrawal lands, and
                    can be topped up. Keep Noir Wallet unlocked until it finishes.
                  </p>
                </div>
              </ApprovalDetailCard>
            ) : null}
            {view.zcash || view.phase === 'withdraw' ? null : (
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
                      {view.fromZec ? (
                        <p className="text-muted">
                          Shield swaps this ZEC into BNB through NEAR Intents on the way, so each
                          task address receives BNB. When the task returns, its BNB goes back into
                          Shield as ZEC.
                        </p>
                      ) : null}
                      {view.zec ? (
                        <p className="text-muted">
                          This task trades in ZEC: once its BNB arrives, each task address swaps it
                          into bnbZEC on PancakeSwap, keeping a little BNB for gas, and swaps it
                          back to BNB before it returns to Shield.
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <p>
                        {view.recovered
                          ? `Noir Wallet found this task on chain and cannot see which tokens another device bought with it. ${view.sellTokens.length > 0 ? 'The tokens below are sold back to BNB first; any other token' : 'No token is sold back: any token'} stays on its address after it retires. All BNB goes back into your Shield balance.`
                          : view.fromZec
                            ? 'Every token on these addresses is sold back to BNB, and all BNB goes back into your Shield balance as ZEC, swapped through NEAR Intents. Each address retires once it is empty on chain.'
                            : taskAddressChain(view) === 'BSC'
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
                        Keep Noir Wallet unlocked until it finishes. Sales happen at the market
                        price, and once a task address is retired it cannot trade again.
                      </p>
                    </>
                  )}
                </div>
              </ApprovalDetailCard>
            )}
            {funding ? <Terms view={view} /> : null}
            {view.authorization ? <Trading view={view} authorization={view.authorization} /> : null}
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
