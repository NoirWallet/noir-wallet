import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { getFundingAmountError, getFundingBalance } from '@/core/wallet/funding-balance'
import { ZEC_DECIMALS } from '@/config/wallet'
import { isAmountDraft } from '@/lib/number-format'
import { useTranslation } from '@/i18n'
import { classifyError } from '@/lib/errors'
import { useZcashBalance } from '@/popup/hooks/usePortfolioSnapshot'
import { useTransaction, type TransactionResult } from '@/popup/hooks/useTransaction'
import {
  migrationSubmissionParams,
  parseMigrationAmount,
  quoteMigration,
  type MigrationContext,
  type MigrationDraft,
  type MigrationQuote
} from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import { formatZec } from '../utils/format'

export function useForm(scope: MigrationContext, unshieldDraft?: MigrationDraft) {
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
