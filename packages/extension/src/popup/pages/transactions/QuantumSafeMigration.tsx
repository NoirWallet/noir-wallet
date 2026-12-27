import { Icon } from '@iconify/react'
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { ZEC_DECIMALS } from '@/config/wallet'
import { getZcashChainId } from '@/core/chains/registry'
import { getFundingAmountError, getFundingBalance } from '@/core/wallet/funding-balance'
import { useTranslation } from '@/i18n'
import { classifyError } from '@/lib/errors'
import { formatSortAddress } from '@/lib/format'
import { formatBaseUnitDecimalAmount, formatFiatAmount, isAmountDraft } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import {
  CopyFeedbackIcon,
  CopyToast,
  useCopyToClipboard
} from '@/popup/components/common/CopyToast'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { SendAmountRow } from '@/popup/components/transaction/SendInputCards'
import { TransactionReferenceValue } from '@/popup/components/transaction/TransactionReferenceValue'
import { TransactionResultDetailRow } from '@/popup/components/transaction/TransactionResult'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { Dialog, DialogContent, DialogTitle } from '@/popup/components/ui/dialog'
import { Button } from '@/popup/components/ui/button'
import { Checkbox } from '@/popup/components/ui/checkbox'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import { useZcashUsdPrice } from '@/popup/hooks/useAssetPrices'
import { useZcashBalance } from '@/popup/hooks/usePortfolioSnapshot'
import { useTransaction, type TransactionResult } from '@/popup/hooks/useTransaction'
import { useNavigate } from '@/popup/provider/Router'
import { formatChainTransactionExplorerUrl } from '@/popup/services/chain-explorer'
import {
  migrationAddresses,
  type migrationEntryState,
  migrationSubmissionParams,
  parseMigrationAmount,
  quoteMigration,
  readMigrationSource,
  type MigrationContext,
  type MigrationDraft,
  type MigrationQuote
} from '@/popup/services/quantum-safe-migration'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { useAccountDataStore } from '@/store/account-data-store'

const formatZec = (zats: string) => formatBaseUnitDecimalAmount(zats, ZEC_DECIMALS)
const zec = { symbol: 'ZEC', nativeChain: 'zcash', networkName: 'Zcash' } as const
const maxAttempts = 3

export function QuantumSafeMigrationPage() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const location = useLocation()
  const source = readMigrationSource(params)
  const network = useWalletStore(state => state.currentNetwork)
  const wallet = useWalletStore(state => state.getCurrentWallet())
  const account = useWalletStore(state => state.getCurrentAccount())
  const { goBackIfPrevious, replace } = useNavigate()
  const home = source === 'shielded' ? '/?domain=shield' : '/'
  const entry = location.state as ReturnType<typeof migrationEntryState> | null
  const origin = entry?.backgroundLocation
  const unshield = entry?.unshield
  const leave = () => {
    if (!origin || !goBackIfPrevious(origin.pathname + origin.search)) replace(home)
  }
  const context = source && migrationAddresses(network, wallet, account, source)
  if (
    !context ||
    (unshield &&
      (source !== 'shielded' ||
        unshield.context.network !== context.network ||
        unshield.context.walletId !== context.walletId ||
        unshield.context.accountId !== context.accountId ||
        unshield.context.from !== context.from ||
        unshield.context.to !== context.to))
  ) {
    return (
      <Dialog open onOpenChange={leave}>
        <DialogContent position="bottom" aria-describedby={undefined}>
          <DialogTitle>Quantum-Safe</DialogTitle>
          <TransactionNotice message={t('transaction.quantumUnavailable')} />
        </DialogContent>
      </Dialog>
    )
  }
  return (
    <MigrationForm
      key={JSON.stringify([context, location.key])}
      context={context}
      unshieldDraft={unshield?.draft}
      onBack={leave}
    />
  )
}

function useMigrationForm(scope: MigrationContext, unshieldDraft?: MigrationDraft) {
  const { t } = useTranslation()
  const [error, setError] = useState<string | null>(null)
  const [{ kind, amount }, setDraft] = useState<MigrationDraft>(
    unshieldDraft ?? { kind: 'exact', amount: '' }
  )
  const [attempt, setAttempt] = useState(0)
  const [review, setReview] = useState<MigrationQuote | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [busy, setBusy] = useState<'max' | 'review' | 'submit' | null>(null)
  const [result, setResult] = useState<TransactionResult | null>(null)
  const { sendTransaction } = useTransaction()
  const inFlight = useRef(false)
  const mounted = useRef(false)
  const cached = useZcashBalance(scope.network, scope.walletId, scope.accountId)
  const balance = getFundingBalance(cached, scope.source)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const cancelReview = () => {
    if (inFlight.current) return
    setReview(null)
    setAcknowledged(false)
  }

  useEffect(() => {
    if (!review || busy === 'submit' || result) return
    const timer = window.setTimeout(
      () => {
        setReview(null)
        setAcknowledged(false)
        setError(t('transaction.migrationExpired'))
      },
      Math.max(0, review.expiresAt - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [review, busy, result, t])

  const run = async (stage: NonNullable<typeof busy>, action: () => Promise<void>) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(stage)
    setError(null)
    try {
      await action()
    } catch (cause) {
      if (mounted.current) setError(classifyError(cause).userMessage)
    } finally {
      inFlight.current = false
      if (mounted.current) setBusy(null)
    }
  }

  const amountZats = parseMigrationAmount(amount)
  const fundingError =
    amountZats && cached && kind === 'exact' ? getFundingAmountError(amount, balance) : null
  const amountError =
    amount && isAmountDraft(amount, ZEC_DECIMALS) && !amountZats
      ? t('transaction.invalidZec')
      : fundingError === 'pending'
        ? t('transaction.pendingFunds')
        : fundingError
          ? t('swap.insufficientAsset', { symbol: 'ZEC' })
          : undefined
  const canReview = Boolean(
    amountZats && !amountError && (unshieldDraft || scope.source !== 'shielded' || acknowledged)
  )
  const canConfirm = Boolean(
    review && (!unshieldDraft || !amountError) && (scope.source !== 'shielded' || acknowledged)
  )
  const openReview = () =>
    void run('review', async () => {
      if (!canReview) return
      if (unshieldDraft) setAcknowledged(false)
      const quote = await quoteMigration(scope, { kind, amount })
      if (!mounted.current) return
      setDraft({ kind, amount: formatZec(quote.amountZats) })
      if (scope.source === 'shielded' && amountZats !== quote.amountZats) {
        setAcknowledged(false)
        setError(t('transaction.amountChanged'))
        if (!unshieldDraft || kind !== 'max') return
      }
      setReview(quote)
    })
  const reviewOnEntry = useEffectEvent(openReview)
  useEffect(() => {
    if (unshieldDraft) reviewOnEntry()
  }, [unshieldDraft])
  return {
    amount,
    maximum: kind === 'max',
    busy,
    error,
    amountError,
    balance: cached ? balance.available : null,
    review,
    acknowledged,
    result,
    attempt,
    canReview,
    canConfirm,
    openReview,
    setAcknowledged,
    cancelReview,
    retry: () => {
      setResult(null)
      cancelReview()
      if (unshieldDraft) openReview()
    },
    edit: (value: string) => {
      setDraft({ kind: 'exact', amount: value })
      setAcknowledged(false)
      setError(null)
    },
    selectMax: () =>
      void run('max', async () => {
        const quote = await quoteMigration(scope, { kind: 'max' })
        if (!mounted.current) return
        setDraft({ kind: 'max', amount: formatZec(quote.amountZats) })
        setAcknowledged(false)
      }),
    confirm: () =>
      void run('submit', async () => {
        if (!review || !canConfirm) return
        const params = migrationSubmissionParams(scope, review, acknowledged)
        const outcome = await sendTransaction({
          ...params,
          onCreated: (transaction, accountKey) => {
            if (mounted.current)
              setResult({ step: 'pending', transactionId: transaction.id, accountKey })
          }
        })
        if (!mounted.current) return
        if (outcome.step === 'sync-required') {
          setResult(null)
          setReview(null)
          setAcknowledged(false)
          return
        }
        setAttempt(current => current + 1)
        setResult(current => ({ ...current, ...outcome }))
      })
  }
}

function MigrationForm({
  context,
  unshieldDraft,
  onBack
}: {
  context: MigrationContext
  unshieldDraft?: MigrationDraft
  onBack: () => void
}) {
  const { t } = useTranslation()
  const form = useMigrationForm(context, unshieldDraft)
  const [editingAmount, setEditingAmount] = useState(false)
  const amountError = editingAmount ? undefined : form.amountError
  const { busy, review, result, amount, balance, attempt } = form
  const price = useZcashUsdPrice(context.network)
  const hidden = useSettingsStore(state => state.balancesHidden)
  const transaction = useAccountDataStore(state =>
    result?.accountKey && result.transactionId
      ? state.getTransactions(result.accountKey).find(record => record.id === result.transactionId)
      : undefined
  )
  const shield = context.source === 'shielded'
  const showingResult = busy === 'submit' || Boolean(result)
  const txHash = transaction?.txHash || result?.txHash
  const confirmed = transaction?.status === 'success' && Boolean(txHash)
  const broadcast = Boolean(txHash) && !transaction?.submissionUnknown
  const uncertain =
    !broadcast &&
    transaction?.status !== 'failed' &&
    (transaction?.submissionUnknown || (result?.step === 'pending' && busy !== 'submit'))
  const failed =
    !confirmed && !uncertain && (result?.step === 'failed' || transaction?.status === 'failed')
  const hasSubmission = Boolean(txHash || transaction?.submissionUnknown)
  const retry = failed && !hasSubmission && attempt < maxAttempts
  const heading = shield ? 'Quantum-Safe' : t('transaction.upgradeQuantum')
  const close = review && !showingResult && !unshieldDraft ? form.cancelReview : onBack
  const parties = [
    { label: 'swap.from', address: context.from },
    { label: 'swap.to', address: context.to }
  ] as const
  const fee = review && formatZec(review.nu8.feeZats)
  const fiat = (value: string) => formatFiatAmount(Number(value) * price, { showSign: true })
  const details = fee && (
    <>
      {parties.map(({ label, address }) => (
        <TransactionResultDetailRow key={label} label={t(label)}>
          <span className="inline-flex flex-wrap items-center justify-end gap-x-2" title={address}>
            <ZcashFundingBadge address={address} />
            {formatSortAddress(address)}
          </span>
        </TransactionResultDetailRow>
      ))}
      <TransactionResultDetailRow label={t('send.networkFee')}>
        {price > 0 && <>~ {fiat(fee)} </>}
        <span className="text-xs text-muted">{fee} ZEC</span>
      </TransactionResultDetailRow>
    </>
  )

  return (
    <Dialog open onOpenChange={open => !open && close()}>
      <DialogContent
        position="bottom"
        scroll="body"
        aria-describedby={undefined}
        onOpenAutoFocus={event => event.preventDefault()}
        onPointerDownOutside={event => event.preventDefault()}
        overlayClassName="bg-black/50 backdrop-blur-none"
        className={cn(
          'max-h-[calc(100dvh-12px)]! gap-0 bg-popover px-4 pb-7 pt-5',
          review || unshieldDraft ? 'h-[526px]' : shield ? 'h-[598px] pb-5' : 'h-[434px]'
        )}
      >
        <div
          key={showingResult ? 'status' : review ? 'review' : 'edit'}
          className="-mx-4 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4"
        >
          {showingResult ? (
            <>
              <div role="status" className="flex flex-col items-center pt-16 text-center">
                <span className="mb-4 grid size-16 place-items-center rounded-full bg-foreground/10 text-primary">
                  <Icon
                    icon={
                      confirmed
                        ? 'lucide:check'
                        : failed
                          ? 'lucide:triangle-alert'
                          : 'lucide:loader-circle'
                    }
                    className={cn(
                      'size-8',
                      failed && 'text-warning',
                      !failed && !confirmed && 'animate-spin'
                    )}
                  />
                </span>
                <DialogTitle className="text-xl font-medium leading-[38px]">
                  {confirmed
                    ? t('transaction.migrated')
                    : failed
                      ? t('transaction.migrationIncomplete')
                      : uncertain
                        ? t('transaction.checkingMigration')
                        : shield
                          ? t('transaction.migratingShielded')
                          : t('transaction.migratingLegacy')}
                </DialogTitle>
              </div>
              {confirmed ? (
                <div className="mt-12">{details}</div>
              ) : failed ? (
                <>
                  <p className="mb-6 mt-2 text-center text-sm text-muted">
                    {hasSubmission
                      ? t('transaction.checkActivity')
                      : t(shield ? 'transaction.stillShielded' : 'transaction.stillLegacy')}
                  </p>
                  <TransactionResultDetailRow label={t('transaction.reason')}>
                    <span className="break-normal [overflow-wrap:anywhere]">
                      {result?.error ??
                        transaction?.failureReason ??
                        t('transaction.transactionFailed')}
                    </span>
                  </TransactionResultDetailRow>
                  <TransactionResultDetailRow label={t('transaction.attempt')}>
                    {t('transaction.attemptCount', { attempt, max: maxAttempts })}
                  </TransactionResultDetailRow>
                </>
              ) : (
                <MigrationProgress shield={shield} submitted={broadcast} uncertain={uncertain}>
                  {txHash && (
                    <div className="flex items-center gap-1.5 text-xs font-normal text-muted">
                      {t('transaction.txId')}:
                      <MigrationTransactionHash
                        key={txHash}
                        hash={txHash}
                        network={context.network}
                        compact
                      />
                    </div>
                  )}
                </MigrationProgress>
              )}
              {(confirmed || failed) && (
                <TransactionResultDetailRow label={t('transaction.txId')}>
                  {txHash ? (
                    <MigrationTransactionHash
                      key={txHash}
                      hash={txHash}
                      network={context.network}
                    />
                  ) : (
                    <span className="text-muted">{t('account.notAvailable')}</span>
                  )}
                </TransactionResultDetailRow>
              )}
            </>
          ) : (
            <>
              <DialogTitle className="pr-9 font-medium leading-6">{heading}</DialogTitle>
              {review || unshieldDraft ? (
                <>
                  <div
                    className={cn(
                      'mb-3 flex flex-col items-center gap-1.5',
                      unshieldDraft ? 'mt-5' : 'mt-14'
                    )}
                  >
                    <TokenIcon {...zec} size={46} />
                    <div
                      className={cn(
                        'mt-1 font-medium tabular-nums',
                        amount.length > 14 ? 'text-xl' : 'text-[32px] leading-10'
                      )}
                    >
                      {amount} <span className="text-lg">ZEC</span>
                    </div>
                    {price > 0 && <span className="text-xs text-muted">{fiat(amount)}</span>}
                  </div>
                  {busy === 'review' ? (
                    <p role="status" className="mt-6 text-center text-sm text-muted">
                      {t('common.loading')}
                    </p>
                  ) : (
                    details
                  )}
                </>
              ) : (
                <>
                  <p className="mt-3 text-sm leading-[18px] text-muted">
                    {t(
                      shield
                        ? 'transaction.unshieldForMigration'
                        : 'transaction.upgradeForMigration'
                    )}
                  </p>
                  <div className={cn('mb-4 flex items-center gap-2', shield ? 'mt-4' : 'mt-7')}>
                    {parties.map(({ label, address }) => (
                      <div
                        key={label}
                        className="min-w-0 flex-1 rounded-xl border border-white/10 p-2.5 text-sm last:relative last:ml-4"
                      >
                        {label === 'swap.to' && (
                          <Icon
                            icon="lucide:chevron-right"
                            className="absolute -left-5 top-1/2 size-4 -translate-y-1/2 text-muted"
                          />
                        )}
                        <div className="mb-1.5 flex items-center gap-1.5 text-muted">
                          {t(label)}
                          <ZcashFundingBadge address={address} />
                        </div>
                        <span title={address}>{formatSortAddress(address)}</span>
                      </div>
                    ))}
                  </div>
                  <SendAmountRow
                    asset={zec}
                    balance={{ value: balance, hidden }}
                    amount={{
                      ariaLabel: t('send.assetAmount', { symbol: 'ZEC' }),
                      decimals: ZEC_DECIMALS,
                      value: amount,
                      onChange: form.edit,
                      onFocus: () => setEditingAmount(true),
                      onBlur: () => setEditingAmount(false),
                      disabled: Boolean(busy),
                      invalid: Boolean(amountError)
                    }}
                    maximum={{
                      selected: form.maximum,
                      loading: busy === 'max',
                      onClick: form.selectMax,
                      disabled: balance === '0' || Boolean(busy)
                    }}
                  />
                  {shield && (
                    <div className="wallet-warning-panel mt-3 p-2.5 text-[13px] leading-[17px] text-muted">
                      <h3 className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-warning">
                        <Icon icon="lucide:info" />
                        {t('transaction.privacyWarning')}
                      </h3>
                      {t('transaction.migrationPublic')}
                      <strong className="block font-medium text-warning">
                        {t('transaction.noLongerShielded')}
                      </strong>
                    </div>
                  )}
                </>
              )}
              {(amountError || form.error) && (
                <TransactionNotice message={amountError || form.error} />
              )}
              {shield && (unshieldDraft ? review : !review) && (
                <label className="mt-3 flex cursor-pointer items-start gap-2 text-[13px] leading-[17px] text-muted">
                  <Checkbox
                    checked={form.acknowledged}
                    disabled={Boolean(busy)}
                    onCheckedChange={checked => form.setAcknowledged(checked === true)}
                  />
                  {t(
                    unshieldDraft
                      ? 'transaction.acknowledgeUnshield'
                      : 'transaction.acknowledgeMigration'
                  )}
                </label>
              )}
            </>
          )}
        </div>
        {showingResult ? (
          (confirmed || failed) && (
            <Button
              size="wallet"
              variant="secondary"
              className="mt-3 border border-white/10 font-medium"
              disabled={retry && busy === 'submit'}
              onClick={retry ? form.retry : onBack}
            >
              {retry && <Icon icon="lucide:refresh-cw" />}
              {t(retry ? 'transaction.retryMigration' : 'common.done')}
            </Button>
          )
        ) : (
          <Button
            size="wallet"
            className="mt-3"
            disabled={Boolean(busy) || (review ? !form.canConfirm : !form.canReview)}
            isLoading={busy === 'review'}
            onClick={review ? form.confirm : form.openReview}
          >
            {t(
              review
                ? 'common.confirm'
                : unshieldDraft
                  ? 'common.retry'
                  : shield
                    ? 'transaction.migrateFunds'
                    : 'transaction.upgradeQuantum'
            )}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  )
}

function MigrationTransactionHash({
  hash,
  network,
  compact
}: {
  hash: string
  network: MigrationContext['network']
  compact?: boolean
}) {
  const { t } = useTranslation()
  const { copyToClipboard, showToast, copyFailed, isCopied } = useCopyToClipboard()
  return (
    <span className="inline-flex items-center gap-1.5">
      <TransactionReferenceValue
        compact={compact}
        hash={hash}
        url={formatChainTransactionExplorerUrl(getZcashChainId(network), hash, network)}
      />
      <button
        type="button"
        aria-label={t(isCopied() ? 'transaction.hashCopied' : 'transaction.copyHash')}
        className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => void copyToClipboard(hash)}
      >
        <CopyFeedbackIcon copied={isCopied()} width={14} />
      </button>
      <CopyToast show={showToast} error={copyFailed} />
    </span>
  )
}

function MigrationProgress({
  shield,
  submitted,
  uncertain,
  children
}: {
  shield: boolean
  submitted: boolean
  uncertain: boolean
  children: ReactNode
}) {
  const { t } = useTranslation()
  const steps = [
    t('transaction.buildMigration'),
    t(shield ? 'transaction.signShielded' : 'transaction.signLegacy'),
    t('transaction.broadcastZcash'),
    t('transaction.waitConfirmation')
  ]
  return (
    <ol className="mx-auto mt-8 max-w-[264px] space-y-7 text-sm font-medium">
      {steps.map((label, index) => {
        const complete = submitted && index < 3
        const current = index === (submitted ? 3 : uncertain ? 2 : 0)
        return (
          <li key={label} className="grid grid-cols-[24px_1fr] items-center gap-x-3">
            <span
              className={cn(
                'grid size-6 place-items-center rounded-full bg-foreground/10',
                (complete || current) && 'bg-primary/15 text-primary'
              )}
            >
              {complete ? (
                <Icon icon="lucide:check" />
              ) : (
                current && <Icon icon="lucide:loader-circle" className="animate-spin" />
              )}
            </span>
            {label}
            {index === steps.length - 1 && children && (
              <div className="col-start-2">{children}</div>
            )}
          </li>
        )
      })}
    </ol>
  )
}
