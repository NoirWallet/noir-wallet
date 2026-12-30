import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  TaskAuthorizationList,
  TaskAuthorizationSummary
} from '@/core/accounts/task-authorization-list'
import { TASK_PEA_TASKS_STORAGE_PREFIX } from '@/core/accounts/task-pea'
import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { formatBaseUnitDecimalAmount, formatTokenQuantity } from '@/lib/number-format'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { Button } from '@/popup/components/ui/button'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import {
  formatTimeLeft,
  loadTaskAuthorizations,
  revokeTaskAuthorization,
  revokeTaskConfirm,
  taskSceneLabel
} from '@/popup/services/task-authorizations'
import { useDialog } from '@/popup/hooks/useDialog'
import { useWalletStore } from '@/store/wallet-store'
import { toast } from '@/store/toast-store'

const NATIVE = Object.freeze({
  solana: { symbol: 'SOL', decimals: 9 },
  bsc: { symbol: 'BNB', decimals: 18 }
})
// Time left is shown in whole minutes, so a quarter-minute tick keeps it and expiry current.
const CLOCK_TICK_MS = 15_000

function formatNative(raw: string, chain: TaskAuthorizationSummary['chain']): string {
  return formatTokenQuantity(formatBaseUnitDecimalAmount(raw, NATIVE[chain].decimals))
}

// What the buys spend: the chain's coin, or bnbZEC, which has as many decimals as BNB.
function spendSymbol(authorization: TaskAuthorizationSummary): string {
  return authorization.pay === 'zec' ? 'ZEC' : NATIVE[authorization.chain].symbol
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  )
}

function AuthorizationCard({
  authorization,
  now,
  revoking,
  disabled,
  onRevoke
}: {
  readonly authorization: TaskAuthorizationSummary
  readonly now: number
  readonly revoking: boolean
  readonly disabled: boolean
  readonly onRevoke: () => void
}) {
  const { t } = useTranslation()
  const { taskSequence, origin } = authorization
  const title = t('tasks.task', { number: taskSequence })
  return (
    <section aria-label={title} className="rounded-xl border border-white/10 bg-card">
      <div className="flex items-center gap-3 px-4 pt-4 pb-3">
        <ChainIcon
          chain={authorization.chain}
          width={36}
          height={36}
          showTooltip={false}
          className="size-9 shrink-0"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-medium">{taskSceneLabel(authorization.scene, t)}</p>
          <p className="truncate text-xs text-muted" title={origin}>
            {title} · {new URL(origin).host}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          aria-label={t('tasks.revokeTask', { number: taskSequence })}
          onClick={onRevoke}
          isLoading={revoking}
          disabled={disabled}
          className="shrink-0 bg-wallet-surface text-danger hover:bg-wallet-selected hover:text-danger"
        >
          {t('tasks.revoke')}
        </Button>
      </div>
      <dl className="space-y-2 border-t border-white/10 px-4 py-3 text-sm">
        <Row label={t('tasks.timeLeft')}>{formatTimeLeft(authorization.expiresAt - now, t)}</Row>
        <Row label={t('tasks.spent', { symbol: spendSymbol(authorization) })}>
          <span className="tabular-nums">
            {t('tasks.ofTotal', {
              amount: formatNative(authorization.lamportsSpent, authorization.chain),
              total: formatNative(authorization.lamportsCap, authorization.chain)
            })}{' '}
            {spendSymbol(authorization)}
          </span>
        </Row>
        {authorization.chain === 'bsc'
          ? authorization.tokens.map(token => (
              <Row key={token.mint} label={t('tasks.tradesWithoutAsking')}>
                <span className="font-mono text-xs" title={token.mint}>
                  {formatSortAddress(token.mint)}
                </span>
              </Row>
            ))
          : null}
        {authorization.chain === 'solana' &&
          authorization.tokens.map(token => (
            <Row key={token.mint} label={t('tasks.tokenSpent')}>
              <span className="flex flex-col items-end gap-0.5">
                <span className="tabular-nums">
                  {t('tasks.ofTotal', {
                    amount: formatTokenQuantity(token.spentRaw),
                    total: formatTokenQuantity(token.capRaw)
                  })}
                </span>
                <span className="text-xs text-muted" title={token.mint}>
                  {t('tasks.rawUnits')} ·{' '}
                  <span className="font-mono">{formatSortAddress(token.mint)}</span>
                </span>
              </span>
            </Row>
          ))}
      </dl>
    </section>
  )
}

export function TaskAuthorizations() {
  const { t } = useTranslation()
  const { confirm } = useDialog()
  const [list, setList] = useState<TaskAuthorizationList | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [revoking, setRevoking] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const loadRequest = useRef(0)

  const load = useCallback(async () => {
    const request = ++loadRequest.current
    setLoading(true)
    setLoadError(false)
    try {
      const next = await loadTaskAuthorizations()
      if (request !== loadRequest.current) return
      setList(next)
      setNow(Date.now())
    } catch {
      if (request === loadRequest.current) setLoadError(true)
    } finally {
      if (request === loadRequest.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [currentWalletId, currentAccountId, load])

  useEffect(() => {
    const storageListener = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (
        area === 'local' &&
        Object.keys(changes).some(key => key.startsWith(TASK_PEA_TASKS_STORAGE_PREFIX))
      ) {
        void load()
      }
    }
    const messageListener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'ACCOUNT_CONTEXT_CHANGED' &&
        getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'service-worker'
      ) {
        void load()
      }
    }
    const clock = window.setInterval(() => setNow(Date.now()), CLOCK_TICK_MS)
    chrome.storage.onChanged.addListener(storageListener)
    chrome.runtime.onMessage.addListener(messageListener)
    return () => {
      ++loadRequest.current
      window.clearInterval(clock)
      chrome.storage.onChanged.removeListener(storageListener)
      chrome.runtime.onMessage.removeListener(messageListener)
    }
  }, [load])

  const handleRevoke = async (taskSequence: number) => {
    const accountKey = list?.accountKey
    if (!accountKey || revoking !== null) return
    const accepted = await confirm(revokeTaskConfirm(taskSequence, t))
    if (!accepted) return
    setRevoking(taskSequence)
    try {
      await revokeTaskAuthorization(accountKey, taskSequence, t)
      setList(current =>
        current && current.accountKey === accountKey
          ? {
              ...current,
              authorizations: current.authorizations.filter(
                authorization => authorization.taskSequence !== taskSequence
              )
            }
          : current
      )
    } catch {
      toast.error(t('tasks.revokeFailed'))
      void load()
    } finally {
      setRevoking(null)
    }
  }

  const authorizations = list?.authorizations.filter(entry => entry.expiresAt > now) ?? []

  return (
    <div className="page-container">
      <PageHeader title={t('settings.taskAuthorizations')} showBack />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-5">
        {loading && list === null ? (
          <ListSkeleton rows={2} card label={t('tasks.loadingAuthorizations')} />
        ) : loadError && list === null ? (
          <div className="py-12">
            <InlineError
              message={t('tasks.loadAuthorizationsFailed')}
              onRetry={() => void load()}
              retrying={loading}
            />
          </div>
        ) : (
          <div className="space-y-3">
            {loadError && (
              <InlineError
                message={t('tasks.staleAuthorizations')}
                tone="muted"
                onRetry={() => void load()}
                retrying={loading}
              />
            )}
            {authorizations.length === 0 ? (
              <p className="py-16 text-center text-sm text-muted">{t('tasks.noAuthorizations')}</p>
            ) : (
              authorizations.map(authorization => (
                <AuthorizationCard
                  key={authorization.taskSequence}
                  authorization={authorization}
                  now={now}
                  revoking={revoking === authorization.taskSequence}
                  disabled={revoking !== null}
                  onRevoke={() => void handleRevoke(authorization.taskSequence)}
                />
              ))
            )}
          </div>
        )}
      </div>
    </div>
  )
}
