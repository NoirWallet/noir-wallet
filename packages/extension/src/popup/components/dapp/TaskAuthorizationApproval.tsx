import type { ReactNode } from 'react'
import { formatSortAddress } from '@/lib/format'
import { formatTimeOfDay, taskRequestLine } from '@/popup/services/task-authorizations'
import { Button } from '../ui/button'
import { WarningBox } from '../ui/WarningBox'
import { ApprovalWindowLayout } from './ApprovalWindowLayout'
import { ApprovalDetailCard, DAppRequestHeader } from './ApprovalRequestPresentation'

interface TaskAuthorizationApprovalProps {
  readonly data: unknown
  readonly domain: string
  readonly pageUrl: string
  readonly isLoading: boolean
  readonly onDecision: (approved: boolean) => void
}

interface TaskAuthorizationView {
  readonly chain: 'solana' | 'bsc'
  // BSC: what the buys spend, BNB or bnbZEC.
  readonly pay: 'BNB' | 'ZEC' | null
  readonly taskSequence: number
  readonly scene: string
  readonly chainName: string
  readonly legs: readonly { readonly legIndex: number; readonly address: string }[]
  readonly destinations: readonly string[]
  readonly lamportsCap: string
  readonly tokenCaps: readonly { readonly mint: string; readonly amountRaw: string }[]
  readonly maxPriorityFeeLamports: string
  readonly durationMs: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDecimal(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)
}

function isSolanaAddress(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)
}

function isEvmAddress(value: unknown): value is string {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value)
}

// The background builds this data from a validated policy; anything malformed blocks approval.
function readView(data: unknown): TaskAuthorizationView | null {
  if (!isRecord(data)) return null
  const { legs, destinations, tokenCaps } = data
  const chain = data.chain === 'bsc' ? 'bsc' : data.chain === 'solana' ? 'solana' : null
  const isAddress = chain === 'bsc' ? isEvmAddress : isSolanaAddress
  if (
    chain === null ||
    !Number.isSafeInteger(data.taskSequence) ||
    typeof data.scene !== 'string' ||
    typeof data.chainName !== 'string' ||
    !Array.isArray(legs) ||
    legs.length === 0 ||
    !legs.every(
      leg => isRecord(leg) && Number.isSafeInteger(leg.legIndex) && isAddress(leg.address)
    ) ||
    !Array.isArray(destinations) ||
    !destinations.every(isAddress) ||
    !isDecimal(data.lamportsCap) ||
    !Array.isArray(tokenCaps) ||
    !tokenCaps.every(cap => isRecord(cap) && isAddress(cap.mint) && isDecimal(cap.amountRaw)) ||
    !isDecimal(data.maxPriorityFeeLamports) ||
    !Number.isSafeInteger(data.durationMs) ||
    (data.durationMs as number) <= 0 ||
    (data.pay !== undefined && (chain !== 'bsc' || data.pay !== 'zec'))
  ) {
    return null
  }
  return {
    chain,
    pay: chain === 'bsc' ? (data.pay === 'zec' ? 'ZEC' : 'BNB') : null,
    taskSequence: data.taskSequence as number,
    scene: data.scene,
    chainName: data.chainName,
    legs: legs as TaskAuthorizationView['legs'],
    destinations: destinations as string[],
    lamportsCap: data.lamportsCap,
    tokenCaps: tokenCaps as TaskAuthorizationView['tokenCaps'],
    maxPriorityFeeLamports: data.maxPriorityFeeLamports,
    durationMs: data.durationMs as number
  }
}

// BNB and bnbZEC both have 18 decimals.
function formatWei(raw: string, symbol: string): string {
  const wei = BigInt(raw)
  const unit = 10n ** 18n
  const fraction = (wei % unit).toString().padStart(18, '0').replace(/0+$/, '')
  return `${(wei / unit).toString()}${fraction ? `.${fraction}` : ''} ${symbol}`
}

export function formatLamportsAsSol(raw: string): string {
  const lamports = BigInt(raw)
  const whole = lamports / 1_000_000_000n
  const fraction = (lamports % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '')
  return `${whole.toString()}${fraction ? `.${fraction}` : ''} SOL`
}

export function formatAuthorizationDuration(durationMs: number): string {
  const minutes = Math.round(durationMs / 60_000)
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`
  const hours = Math.floor(minutes / 60)
  if (hours >= 48) {
    const days = Math.floor(hours / 24)
    const restHours = hours % 24
    return `${days} days${restHours === 0 ? '' : ` ${restHours} h`}`
  }
  const rest = minutes % 60
  const hoursText = `${hours} hour${hours === 1 ? '' : 's'}`
  return rest === 0 ? hoursText : `${hoursText} ${rest} min`
}

/** When an authorization approved now ends, e.g. "21:40 (6 hours)" or "tomorrow 03:10 (6 hours)". */
export function formatAuthorizationEnd(durationMs: number, now: number = Date.now()): string {
  const end = new Date(now + durationMs)
  const startDay = new Date(now)
  startDay.setHours(0, 0, 0, 0)
  const endDay = new Date(end)
  endDay.setHours(0, 0, 0, 0)
  const days = Math.round((endDay.getTime() - startDay.getTime()) / 86_400_000)
  const day = days === 0 ? '' : days === 1 ? 'tomorrow ' : `${end.toLocaleDateString()} `
  return `${day}${formatTimeOfDay(end.getTime())} (${formatAuthorizationDuration(durationMs)})`
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 text-right">{children}</span>
    </div>
  )
}

function Summary({ view }: { readonly view: TaskAuthorizationView }) {
  const native = view.pay === 'ZEC' ? 'BNB, ZEC' : (view.pay ?? 'SOL')
  const tokens = view.tokenCaps.length
  const wallets = `${view.legs.length} task address${view.legs.length === 1 ? '' : 'es'}`
  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-sm">
      <p>
        {tokens > 0
          ? `Lets this site trade ${tokens === 1 ? 'one token' : `${tokens} tokens`} from ${wallets} without asking each time.`
          : `Lets this site use ${wallets} without asking each time.`}
      </p>
      <p className="text-muted">
        When it ends, nothing moves: the {native} and tokens stay in the task addresses until you
        return them to Shield, and you can allow trading again.
      </p>
    </div>
  )
}

// How much the permission covers and until when, for the tokens it names.
function Limits({ view }: { readonly view: TaskAuthorizationView }) {
  const ends = <Row label="Ends">{formatAuthorizationEnd(view.durationMs)}</Row>
  return (
    <ApprovalDetailCard title="Limits for this task">
      <div className="space-y-3 text-sm">
        {view.chain === 'bsc' ? (
          <>
            <Row label={`Most ${view.pay} the buys may spend`}>
              <span className="font-sans tabular-nums">
                {formatWei(view.lamportsCap, view.pay ?? 'BNB')}
              </span>
            </Row>
            {ends}
            {view.tokenCaps.map(cap => (
              <div key={cap.mint}>
                <p className="text-muted">Token</p>
                <p className="font-mono text-xs break-all">{cap.mint}</p>
              </div>
            ))}
          </>
        ) : (
          <>
            <Row label="SOL leaving the task">
              <span className="font-sans tabular-nums">
                {formatLamportsAsSol(view.lamportsCap)}
              </span>
            </Row>
            {ends}
            {view.tokenCaps.map(cap => (
              <Row key={cap.mint} label="Token (transfer cap)">
                <span className="flex flex-col items-end gap-1" title={cap.mint}>
                  <span className="font-sans tabular-nums">{cap.amountRaw} raw units</span>
                  <span className="font-mono">{formatSortAddress(cap.mint)}</span>
                </span>
              </Row>
            ))}
            {view.tokenCaps.length === 0 && <Row label="Tokens leaving the task">None</Row>}
            <Row label="Max priority fee per transaction">
              <span className="font-sans tabular-nums">
                {formatLamportsAsSol(view.maxPriorityFeeLamports)}
              </span>
            </Row>
          </>
        )}
      </div>
    </ApprovalDetailCard>
  )
}

export function TaskAuthorizationApproval(props: TaskAuthorizationApprovalProps) {
  const view = readView(props.data)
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
            Authorize
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <DAppRequestHeader
          domain={props.domain}
          pageUrl={props.pageUrl}
          action="Authorize task"
          description={
            view
              ? taskRequestLine(view, view.chain === 'bsc' ? 'BSC' : 'Solana')
              : 'Review this task authorization.'
          }
        />
        {view?.chain === 'bsc' ? (
          <>
            <Summary view={view} />
            <Limits view={view} />
            <ApprovalDetailCard title="Trades without asking">
              <div className="space-y-3 text-sm">
                <p>
                  Buys and sales the wallet builds itself on four.meme, Flap and PancakeSwap for the
                  tokens listed above, paying with {view.pay} up to the {view.pay} limit.
                </p>
                <p className="text-muted">
                  Sales only bring {view.pay} back to the same task address, and nothing can be sent
                  to another address. Any other transaction still asks for your approval.
                </p>
                <Row label="Network">{view.chainName}</Row>
              </div>
            </ApprovalDetailCard>
            <ApprovalDetailCard title="Task addresses">
              <div className="space-y-2 text-sm">
                {view.legs.map(leg => (
                  <Row key={leg.legIndex} label={`Task address ${leg.legIndex + 1}`}>
                    <span className="font-mono" title={leg.address}>
                      {formatSortAddress(leg.address)}
                    </span>
                  </Row>
                ))}
              </div>
            </ApprovalDetailCard>
          </>
        ) : view ? (
          <>
            <Summary view={view} />
            <Limits view={view} />
            <ApprovalDetailCard title="Signs without asking">
              <div className="space-y-3 text-sm">
                <p>
                  SOL and token transfers, creating and closing token accounts, and fee settings for
                  these task addresses.
                </p>
                <p className="text-muted">
                  Swaps the wallet builds through Jupiter for the tokens listed above, paying with
                  SOL up to the SOL limit. Launches, other swaps and every other program still ask
                  for your approval, as does anything beyond the limits above.
                </p>
                <Row label="Network">{view.chainName}</Row>
              </div>
            </ApprovalDetailCard>
            <ApprovalDetailCard title="Funds may only go to">
              <div className="space-y-2 text-sm">
                <p className="text-muted">The task addresses below, plus:</p>
                {view.destinations.length === 0 ? (
                  <p>No other address</p>
                ) : (
                  view.destinations.map(destination => (
                    <p key={destination} className="font-mono" title={destination}>
                      {formatSortAddress(destination)}
                    </p>
                  ))
                )}
              </div>
            </ApprovalDetailCard>
            <ApprovalDetailCard title="Task addresses">
              <div className="space-y-2 text-sm">
                {view.legs.map(leg => (
                  <Row key={leg.legIndex} label={`Task address ${leg.legIndex + 1}`}>
                    <span className="font-mono" title={leg.address}>
                      {formatSortAddress(leg.address)}
                    </span>
                  </Row>
                ))}
              </div>
            </ApprovalDetailCard>
          </>
        ) : (
          <WarningBox>The task authorization request is invalid or expired.</WarningBox>
        )}
      </div>
    </ApprovalWindowLayout>
  )
}
