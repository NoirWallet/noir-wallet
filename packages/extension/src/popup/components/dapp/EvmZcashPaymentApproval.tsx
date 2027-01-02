import { useEffect, useState } from 'react'
import { Icon } from '@iconify/react'
import { getZcashChainId } from '@/core/chains/registry'
import { useTranslation } from '@/i18n'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { cn } from '@/lib/utils'
import { zcashFundingLabels } from '@/popup/services/account-network-presentation'
import { submitApprovalWindow } from '@/popup/services/approval-submit'
import { formatChainTransactionExplorerUrl } from '@/popup/services/chain-explorer'
import type { DAppSite } from '@/popup/services/dapp-site'
import {
  changeZcashPaymentSource,
  parseEvmZcashPayment,
  watchZcashPayment,
  type EvmZcashPaymentView,
  type ZcashPaymentProgress,
  type ZcashPaymentSource,
  type ZcashPaymentStatus
} from '@/popup/services/evm-zcash-payment'
import { finishExtensionPrompt } from '@/popup/services/extension-prompt-surface'
import type { TransactionProgressStep } from '@/popup/services/transaction-progress'
import { AmountDisplay } from '../common/AmountDisplay'
import { InlineError } from '../common/InlineError'
import { SHIELD_PROVIDERS, ShieldProviderLogo } from '../portfolio/shield-providers'
import { TokenIcon } from '../tokens/TokenIcon'
import { TransactionProgressSteps } from '../transaction/TransactionProgressSteps'
import { TransactionReferenceValue } from '../transaction/TransactionReferenceValue'
import { Button } from '../ui/button'
import { ApprovalWindowLayout } from './ApprovalWindowLayout'
import { ApprovalDetailCard, DAppRequestHeader } from './ApprovalRequestPresentation'

interface EvmZcashPaymentApprovalProps {
  readonly data: unknown
  readonly requestId: string | null
  readonly site: DAppSite
  readonly isLoading: boolean
  readonly onDataChange: (data: Record<string, unknown>) => void
  readonly onDecision: (approved: boolean) => void
}

// Long enough to send. After that, a send that never reports back must not hold the window.
const SENDING_LOCK_MS = 2 * 60_000

type RouteState = 'review' | 'moving' | 'delivered' | 'stopped'

const ROUTE_PROGRESS: Readonly<Record<ZcashPaymentProgress, number>> = {
  sending: 15,
  confirming: 65,
  swapping: 95,
  delivered: 100,
  refunded: 65,
  failed: 65
}

function PaymentRoute({
  payment,
  state,
  phase,
  updating = false
}: {
  readonly payment: EvmZcashPaymentView
  readonly state: RouteState
  readonly phase?: ZcashPaymentProgress
  readonly updating?: boolean
}) {
  const { t } = useTranslation()
  const zcashChainId = getZcashChainId(DEFAULT_NETWORK)
  return (
    <section
      aria-label={t('dapp.payWithZec')}
      className="rounded-2xl bg-gradient-to-b from-primary/10 to-card/70 px-4 pb-4 pt-5"
    >
      <div className="flex items-center">
        <TokenIcon
          assetId={`${zcashChainId}/slip44:133`}
          symbol="ZEC"
          size={48}
          showChainBadge={false}
        />
        <svg
          aria-hidden="true"
          viewBox="0 0 160 24"
          preserveAspectRatio="none"
          className={cn(
            'h-6 min-w-0 flex-1',
            state === 'stopped' ? 'text-warning' : 'text-primary'
          )}
        >
          <line
            x1="12"
            x2="148"
            y1="12"
            y2="12"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className={cn('payment-route', state !== 'review' && 'opacity-40')}
            data-moving={state === 'moving'}
          />
          {state !== 'review' && (
            <line
              x1="12"
              x2="148"
              y1="12"
              y2="12"
              pathLength="100"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              className="payment-route-progress"
              data-phase={phase}
              style={{ strokeDashoffset: 100 - (phase ? ROUTE_PROGRESS[phase] : 100) }}
            />
          )}
        </svg>
        <span className="relative">
          <TokenIcon
            assetId={payment.asset.assetId}
            symbol={payment.asset.symbol}
            icon={payment.asset.iconUrl}
            blockchain={payment.asset.blockchain}
            size={48}
            showChainBadge={state !== 'delivered'}
          />
          {state === 'delivered' && (
            <span className="absolute -bottom-1 -right-1 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-background">
              <Icon icon="lucide:check" width={13} height={13} aria-hidden="true" />
            </span>
          )}
        </span>
      </div>
      <div
        aria-busy={updating}
        className={cn(
          'mt-4 flex items-start justify-between gap-4 transition-opacity',
          updating && 'opacity-50'
        )}
      >
        <div className="min-w-0">
          <p className="text-xs text-muted">{t('dapp.youPayAtMost')}</p>
          <p className="mt-0.5 text-lg font-semibold leading-6">
            <AmountDisplay value={payment.zec} symbol="ZEC" profile="fee" />
          </p>
          {payment.usd !== null && (
            <p className="text-xs text-muted">≈ ${payment.usd.toFixed(2)}</p>
          )}
        </div>
        <div className="min-w-0 text-right">
          <p className="text-xs text-muted">
            {t(payment.purpose === 'funding' ? 'dapp.accountReceives' : 'dapp.siteReceives')}
          </p>
          <p className="mt-0.5 text-lg font-semibold leading-6">
            {payment.purpose === 'funding' ? (
              <AmountDisplay value={payment.amount} symbol={payment.asset.symbol} />
            ) : (
              // Never rounded: sites check the exact amount.
              <span className="break-all tabular-nums">
                {payment.amount} {payment.asset.symbol}
              </span>
            )}
          </p>
        </div>
      </div>
    </section>
  )
}

function SourceSelector({
  payment,
  source: current,
  disabled,
  onChange
}: {
  readonly payment: EvmZcashPaymentView
  readonly source: ZcashPaymentSource
  readonly disabled: boolean
  readonly onChange: (source: ZcashPaymentSource) => void
}) {
  const { t } = useTranslation()
  const { instant, shielded, transparent } = payment.balances
  const options = [
    ...(instant === null
      ? []
      : [
          {
            source: 'instant' as const,
            balance: instant,
            icon: 'lucide:zap',
            label: t('dapp.instantZec'),
            provider: 'near-confidential' as const,
            detail: `${SHIELD_PROVIDERS['near-confidential'].name} · ${t('dapp.inSeconds')}`
          }
        ]),
    {
      source: 'shielded' as const,
      balance: shielded,
      icon: 'noir:shield-assets',
      label: zcashFundingLabels.shielded,
      provider: 'zcash-shield' as const,
      detail: SHIELD_PROVIDERS['zcash-shield'].name
    },
    {
      source: 'transparent' as const,
      balance: transparent,
      icon: 'noir:public-assets',
      label: zcashFundingLabels.transparent,
      provider: null,
      detail: t('portfolio.public')
    }
  ]
  return (
    <div role="radiogroup" aria-label={t('dapp.payFrom')} className="space-y-1.5">
      {options.map(({ source, balance, icon, label, provider, detail }) => {
        const selected = current === source
        return (
          <button
            key={source}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => {
              if (!selected) onChange(source)
            }}
            className={cn(
              'flex min-h-14 w-full items-center gap-3 rounded-xl border bg-card px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed',
              selected
                ? 'border-primary shadow-[inset_0_0_0_2px_var(--color-background)]'
                : 'border-transparent hover:border-primary/20 hover:bg-white/5'
            )}
          >
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-sm">
                <Icon
                  icon={icon}
                  width={16}
                  className={source === 'transparent' ? '' : 'text-success'}
                  aria-hidden="true"
                />
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-3',
                    source === 'transparent'
                      ? 'bg-muted/15 text-muted'
                      : 'bg-success/10 text-success'
                  )}
                >
                  {label}
                </span>
              </span>
              <span className="mt-1 flex items-center gap-1.5 text-xs text-muted">
                {provider && <ShieldProviderLogo provider={provider} size={16} />}
                <span className="truncate">{detail}</span>
              </span>
            </span>
            {selected && (
              <Icon
                icon="lucide:check"
                width={16}
                className="shrink-0 text-primary"
                aria-hidden="true"
              />
            )}
            <span className="shrink-0 text-right text-sm">
              <AmountDisplay value={balance} symbol="ZEC" />
            </span>
          </button>
        )
      })}
    </div>
  )
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1_000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function useNow(running: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [running])
  return now
}

function PaymentProgress({
  payment,
  site
}: {
  readonly payment: EvmZcashPaymentView
  readonly site: DAppSite
}) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<ZcashPaymentStatus>(() => ({
    phase: 'sending',
    quoteId: payment.quoteId,
    seen: false,
    startedAt: Date.now(),
    times: {},
    destinationHash: null
  }))
  useEffect(
    () => watchZcashPayment(payment.progressKey, payment.quoteId, setStatus),
    [payment.progressKey, payment.quoteId]
  )
  const { phase, destinationHash, times, startedAt } = status
  const delivered = phase === 'delivered'
  const stopped = phase === 'refunded' || phase === 'failed'
  const now = useNow(!delivered && !stopped)
  const elapsed = formatDuration((times.delivered ?? now) - startedAt)

  const swapping = phase === 'swapping' || times.swapping !== undefined
  const instant = payment.source === 'instant'
  const reached = delivered ? 3 : phase === 'sending' ? 0 : swapping ? 2 : 1
  const funding = payment.purpose === 'funding'
  const steps = [
    {
      id: 'sent',
      label: t(reached > 0 ? 'dapp.zecSent' : 'dapp.sendingZec'),
      detail: t('dapp.sendingZecDetail'),
      from: startedAt,
      to: times.confirming ?? times.swapping
    },
    {
      id: 'confirmed',
      label: t('dapp.zcashConfirms'),
      detail: t(status.seen ? 'dapp.zcashSeenDetail' : 'dapp.zcashConfirmsDetail'),
      from: times.confirming,
      to: times.swapping
    },
    {
      id: 'delivered',
      label: t(funding ? 'dapp.accountFunded' : 'dapp.sitePaid'),
      detail: t(instant ? 'dapp.exchangingDetail' : 'dapp.swappingDetail', {
        symbol: payment.asset.symbol
      }),
      from: times.swapping,
      to: times.delivered
    }
  ]
    .map(({ id, label, detail, from, to }, index): TransactionProgressStep => {
      const state =
        index < reached ? 'complete' : index > reached ? 'pending' : stopped ? 'failed' : 'active'
      return {
        id,
        label,
        state,
        ...(state === 'active' ? { detail } : {}),
        statusLabel:
          state === 'complete'
            ? from !== undefined && to !== undefined
              ? formatDuration(to - from)
              : t('dapp.stepDone')
            : state === 'active'
              ? t('dapp.stepActive')
              : state === 'failed'
                ? t('dapp.stepStopped')
                : ''
      }
    })
    // Instant payments wait for no Zcash block.
    .filter(step => !instant || step.id !== 'confirmed')
  const reference =
    destinationHash && payment.asset.assetId.includes('/')
      ? new Map([
          [
            'delivered',
            <TransactionReferenceValue
              key={destinationHash}
              hash={destinationHash}
              url={formatChainTransactionExplorerUrl(
                payment.asset.assetId.split('/')[0],
                destinationHash,
                DEFAULT_NETWORK
              )}
              compact
            />
          ]
        ])
      : undefined

  return (
    <ApprovalWindowLayout
      footer={
        <Button
          className="w-full"
          size="lg"
          variant={delivered ? 'default' : 'outline'}
          disabled={phase === 'sending' && now - startedAt < SENDING_LOCK_MS}
          onClick={finishExtensionPrompt}
        >
          {t(delivered ? 'common.done' : 'common.close')}
        </Button>
      }
    >
      <div className="space-y-5">
        <DAppRequestHeader
          {...site}
          action={t(
            delivered
              ? 'dapp.paymentDelivered'
              : stopped
                ? 'dapp.paymentStopped'
                : 'dapp.paymentOnItsWay'
          )}
        />
        <PaymentRoute
          payment={payment}
          state={delivered ? 'delivered' : stopped ? 'stopped' : 'moving'}
          phase={phase}
        />
        <TransactionProgressSteps steps={steps} referenceByStepId={reference} />
        {stopped ? (
          <InlineError tone="warning" message={t('dapp.paymentStoppedNote')} />
        ) : (
          <div className="space-y-1 px-1 text-xs leading-5 text-muted">
            <p className="flex items-center justify-between gap-3">
              <span>
                {t(
                  delivered
                    ? 'dapp.paymentTook'
                    : instant
                      ? 'dapp.paymentUsuallyInstant'
                      : 'dapp.paymentUsually'
                )}
              </span>
              <span className="shrink-0 text-sm font-medium tabular-nums text-foreground">
                {elapsed}
              </span>
            </p>
            {!delivered && phase !== 'sending' && <p>{t('dapp.paymentKeepOpen')}</p>}
          </div>
        )}
      </div>
    </ApprovalWindowLayout>
  )
}

export function EvmZcashPaymentApproval(props: EvmZcashPaymentApprovalProps) {
  const { t } = useTranslation()
  const payment = parseEvmZcashPayment(props.data)
  const expiresAt = payment?.paidHash ? null : (payment?.expiresAt ?? null)
  const [expired, setExpired] = useState(false)
  const [sending, setSending] = useState(false)
  const [chosenSource, setChosenSource] = useState<ZcashPaymentSource | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    setExpired(false)
    if (expiresAt === null) return
    const timeout = setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()))
    return () => clearTimeout(timeout)
  }, [expiresAt])

  if (payment && sending && !payment.paidHash) {
    return <PaymentProgress payment={payment} site={props.site} />
  }

  const paid = payment?.paidHash ?? null
  const short = payment !== null && paid === null && payment.quoteId === null
  const busy = props.isLoading || sending || chosenSource !== null
  const pay = async () => {
    if (!props.requestId || !payment || busy) return
    if (paid) return props.onDecision(true)
    setSending(true)
    setError('')
    try {
      await submitApprovalWindow(props.requestId, payment.quoteId)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('dapp.payWithZecExpired'))
      setSending(false)
      // The next try needs a quote that was not used yet.
      await changeZcashPaymentSource(props.requestId, payment.source).then(
        props.onDataChange,
        () => {}
      )
    }
  }
  const changeSource = async (source: ZcashPaymentSource) => {
    if (!props.requestId || busy) return
    setChosenSource(source)
    try {
      props.onDataChange(await changeZcashPaymentSource(props.requestId, source))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('dapp.payWithZecExpired'))
    } finally {
      setChosenSource(null)
    }
  }
  const startNewPurchase = async () => {
    if (!props.requestId || busy) return
    setSending(true)
    try {
      await submitApprovalWindow(props.requestId, null)
      finishExtensionPrompt()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('dapp.payWithZecExpired'))
      setSending(false)
    }
  }
  const problem = payment === null || expired ? t('dapp.payWithZecExpired') : error

  return (
    <ApprovalWindowLayout
      footer={
        <div className="flex gap-3">
          <Button
            variant="outline"
            className="flex-1"
            size="lg"
            disabled={busy}
            onClick={() => (paid ? void startNewPurchase() : props.onDecision(false))}
          >
            {t(paid ? 'dapp.newPurchase' : 'dapp.reject')}
          </Button>
          <Button
            className="flex-1"
            size="lg"
            isLoading={busy}
            disabled={busy || !payment || expired || short}
            onClick={() => void pay()}
          >
            {t(paid ? 'dapp.usePayment' : 'dapp.payWithZec')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <DAppRequestHeader
          {...props.site}
          action={t(paid ? 'dapp.alreadyPaid' : 'dapp.payWithZec')}
          description={paid ? t('dapp.alreadyPaidNote') : undefined}
        />
        {payment && (
          <>
            <PaymentRoute
              payment={payment}
              state={paid ? 'delivered' : 'review'}
              phase={paid ? 'delivered' : undefined}
              updating={chosenSource !== null}
            />
            {!paid && (
              <SourceSelector
                payment={payment}
                source={chosenSource ?? payment.source}
                disabled={busy}
                onChange={source => {
                  setError('')
                  void changeSource(source)
                }}
              />
            )}
            <ApprovalDetailCard ariaLabel={t('send.recipient')} className="py-3">
              <div>
                <span className="text-sm text-muted">{t('send.recipient')}</span>
                <span className="mt-1 block font-mono text-xs leading-5 break-all text-foreground/90">
                  {payment.recipient}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm text-muted">{t('send.network')}</span>
                <span className="text-sm text-foreground/90">{payment.chainName}</span>
              </div>
              {payment.fee !== null && payment.fee !== '0' && !paid && (
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-sm text-muted">{t('send.networkFee')}</span>
                  <span className="text-sm text-foreground/90">
                    <AmountDisplay value={payment.fee} symbol="ZEC" profile="fee" />
                  </span>
                </div>
              )}
            </ApprovalDetailCard>
            {short ? (
              <InlineError
                tone="warning"
                message={t('dapp.notEnoughZec', { amount: payment.zec })}
              />
            ) : (
              !paid &&
              !problem && (
                <p className="px-1 text-xs leading-5 text-muted">
                  {t(
                    payment.source === 'transparent'
                      ? 'dapp.transparentPaymentNote'
                      : payment.source === 'instant'
                        ? 'dapp.instantPaymentNote'
                        : payment.purpose === 'funding'
                          ? 'dapp.fundingNote'
                          : 'dapp.payWithZecNote'
                  )}
                </p>
              )
            )}
          </>
        )}
        {problem && <InlineError message={problem} />}
      </div>
    </ApprovalWindowLayout>
  )
}
