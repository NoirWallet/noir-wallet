import { getWalletActivity } from '@/services/activity/wallet-activity-client'
import { getChainAdapter, requireAccountTransfer } from '@/services/chains'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ActivityItem } from '@/core/activity'
import { parseTransactionId } from '@/core/transactions/domain'
import { formatBaseUnitAmount } from '@/lib/number-format'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import {
  completeHardwareExternalSignature,
  handoffWalletConfirm,
  usesWalletSigning,
  resumeHardwareExternalSignature
} from '@/services/hardware/wallet-signing'
import { cn } from '@/lib/utils'
import { classifyError } from '@/lib/errors'
import { useTranslation } from '@/i18n'
import { openModal } from '@/popup/provider/ModalManager'
import {
  EvmWalletClientError,
  type EvmTransferReview
} from '@/services/chains/evm/evm-wallet-client'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { estimateNetworkFeeTierPreviews } from '@/services/send/network-fee-presentation'
import { toast } from '@/store/toast-store'
import { Button } from '../ui/button'
import { NetworkFeeTierPicker } from '../transaction/NetworkFeeTierPicker'
import { TransactionReviewParty } from '../transaction/TransactionReviewParty'
import {
  TransactionActionReview,
  TransactionActionRow,
  TransactionActionRows
} from '../transaction/TransactionActionReview'
import {
  canCancelEvmActivity,
  canSpeedUpEvmActivity,
  getPendingEvmActivityOrigin
} from '@/services/activity/multichain-activity-presentation'
import { EvmGasReviewDetails } from './EvmGasReviewDetails'

const evmAdapter = getChainAdapter('evm')

type PendingAction = 'cancel' | 'speed-up'

function getReplacementOriginKey(
  item: ActivityItem,
  evmChainIds: readonly string[]
): string | null {
  const origin = getPendingEvmActivityOrigin(item, evmChainIds)
  if (!origin || origin.target.kind !== 'onchain') return null
  return JSON.stringify([
    item.id,
    item.scope.keyDomainId,
    item.scope.accountId,
    item.kind,
    origin.target.chainId,
    origin.status,
    origin.evidence?.transactionHash,
    item.snapshot?.sender,
    item.snapshot?.evm?.nonce,
    item.snapshot?.evm?.unsignedTransaction,
    item.snapshot?.protocol?.expiresAt,
    item.snapshot?.shield?.sourceDomain,
    item.accountMode
  ])
}

function ReplacementReviewContent({
  action,
  item,
  initialReview,
  chainId,
  executionMode,
  amountMetadata,
  feeDecimals,
  feeSymbol,
  onFeeChange,
  resolve
}: {
  readonly action: PendingAction
  readonly item: ActivityItem
  readonly initialReview: EvmTransferReview
  readonly chainId: string
  readonly executionMode: 'main' | 'private'
  readonly amountMetadata?: Readonly<{ readonly decimals: number; readonly symbol: string }>
  readonly feeDecimals: number
  readonly feeSymbol: string
  readonly onFeeChange: (selection: EvmFeeSelection) => Promise<EvmTransferReview>
  readonly resolve: (confirmed: boolean) => void
}) {
  const { t } = useTranslation()
  const [displayReview, setDisplayReview] = useState(initialReview)
  const [selection, setSelection] = useState<EvmFeeSelection>({ kind: 'tier', tier: 'fast' })
  const [updating, setUpdating] = useState(false)
  const [ready, setReady] = useState(true)
  const loadTierPreviews = useCallback(
    () =>
      estimateNetworkFeeTierPreviews(
        async tier =>
          (
            await evmAdapter.transaction.estimateReplacementFee(
              action,
              chainId,
              parseTransactionId(item.id),
              executionMode,
              { kind: 'tier', tier }
            )
          ).maximumFeeWei,
        { decimals: feeDecimals, symbol: feeSymbol },
        selection.kind === 'tier' ? selection.tier : undefined
      ),
    [action, chainId, item.id, executionMode, feeDecimals, feeSymbol, selection]
  )
  const summary = displayReview.review.summary
  if (summary.schema !== 'evm.transaction.v1') return null
  const fields = summary.fields
  const primary = item.snapshot?.primaryAmount
  const primaryMetadata = amountMetadata ?? primary?.metadata
  const originalAmount =
    primary && primaryMetadata
      ? `${formatBaseUnitAmount(primary.amountRaw, primaryMetadata.decimals)} ${primaryMetadata.symbol}`
      : null
  const recipient = item.snapshot?.recipient?.address ?? fields.to
  const changeFee = async (next: EvmFeeSelection) => {
    setUpdating(true)
    setReady(false)
    try {
      const nextReview = await onFeeChange(next)
      setDisplayReview(nextReview)
      setSelection(next)
      setReady(true)
    } finally {
      setUpdating(false)
    }
  }

  return (
    <TransactionActionReview
      notice={action === 'cancel' ? t('transaction.replacePending') : undefined}
      onBack={() => resolve(false)}
      confirmLabel={t(
        action === 'cancel' ? 'transaction.confirmCancel' : 'transaction.confirmSpeedUp'
      )}
      onConfirm={() => resolve(true)}
      disabled={!ready || updating}
      loading={updating}
      destructive={action === 'cancel'}
    >
      <TransactionActionRows>
        {originalAmount && (
          <TransactionActionRow
            label={t(
              action === 'cancel' ? 'transaction.originalValue' : 'transaction.transactionValue'
            )}
          >
            {originalAmount}
          </TransactionActionRow>
        )}
        <TransactionActionRow label={t('send.networkFee')}>
          <NetworkFeeTierPicker
            chainFamily="evm"
            tier={selection.kind === 'tier' ? selection.tier : 'standard'}
            selection={selection}
            amount={formatBaseUnitAmount(fields.maximumFeeWei, feeDecimals)}
            symbol={feeSymbol}
            onTierChange={tier => changeFee({ kind: 'tier', tier })}
            onSelectionChange={changeFee}
            loadTierPreviews={loadTierPreviews}
            disabled={updating}
            feeModel={fields.transactionType === 'legacy' ? 'legacy' : 'eip1559'}
            fixedGasLimit
            customDefaults={{
              gasLimit: fields.gasLimit,
              maxFeePerGasWei: fields.maxFeePerGasWei ?? '0',
              maxPriorityFeePerGasWei: fields.maxPriorityFeePerGasWei ?? '0',
              gasPriceWei: fields.gasPriceWei
            }}
          />
        </TransactionActionRow>
        {action === 'speed-up' && recipient && (
          <TransactionActionRow label={t('send.to')}>
            <TransactionReviewParty address={recipient} />
          </TransactionActionRow>
        )}
      </TransactionActionRows>
      <EvmGasReviewDetails {...fields} />
      {!ready && !updating && (
        <p role="status" className="text-xs text-muted">
          {t('transaction.selectNetworkFee')}
        </p>
      )}
    </TransactionActionReview>
  )
}

export function EvmPendingTransactionActions({
  item,
  evmChainIds,
  accountMatches,
  amountMetadata,
  feeDecimals = 18,
  feeSymbol,
  shieldQuoteExpiresAt,
  className
}: {
  readonly item: ActivityItem
  readonly evmChainIds: readonly string[]
  readonly accountMatches: boolean
  readonly amountMetadata?: Readonly<{ readonly decimals: number; readonly symbol: string }>
  readonly feeDecimals?: number
  readonly feeSymbol?: string
  readonly shieldQuoteExpiresAt?: number
  readonly className?: string
}) {
  const { t } = useTranslation()
  const { activeAccount } = useActiveAccountNetworks()
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  const [busy, setBusy] = useState<PendingAction | null>(null)
  const [submittedFor, setSubmittedFor] = useState<{
    id: string
    updatedAt: number
    replacement: NonNullable<ActivityItem['evmReplacement']>
  } | null>(null)
  const [unavailableFor, setUnavailableFor] = useState<string | null>(null)
  const mounted = useRef(true)
  const latest = useRef({ item, evmChainIds, accountMatches, shieldQuoteExpiresAt })
  latest.current = { item, evmChainIds, accountMatches, shieldQuoteExpiresAt }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const canCancel = accountMatches && canCancelEvmActivity(item, evmChainIds)
  const canSpeedUp =
    accountMatches && canSpeedUpEvmActivity(item, evmChainIds, Date.now(), shieldQuoteExpiresAt)
  const originKey = getReplacementOriginKey(item, evmChainIds)
  const origin = item.segments.find(segment => segment.role === 'origin')
  const cancellationStatus = item.cancellationStatus
  const localReplacement =
    submittedFor?.id === item.id && submittedFor.updatedAt === item.updatedAt
      ? submittedFor.replacement
      : undefined
  const replacement =
    item.evmReplacement?.status === 'signed' &&
    localReplacement?.id === item.evmReplacement.id &&
    localReplacement.status === 'broadcast'
      ? localReplacement
      : (item.evmReplacement ?? localReplacement)
  if (replacement && item.status !== 'final' && item.status !== 'failed') {
    const retry = async () => {
      if (busy || !accountMatches) return
      setBusy(replacement.action)
      try {
        const submission = await evmAdapter.transaction.resumeBroadcast(
          parseTransactionId(replacement.id)
        )
        if (mounted.current && latest.current.item.id === item.id) {
          setSubmittedFor({
            id: item.id,
            updatedAt: item.updatedAt,
            replacement: {
              ...replacement,
              status: submission.status === 'broadcast' ? 'broadcast' : 'signed'
            }
          })
        }
      } catch (error) {
        if (mounted.current && latest.current.item.id === item.id) {
          console.error('[Activity] Resume replacement failed', error)
          toast.error(t('send.checkConnection'))
        }
      } finally {
        if (mounted.current) setBusy(null)
      }
    }
    return replacement.status === 'signed' && accountMatches ? (
      <Button
        className={cn('h-[45px] w-full', className)}
        isLoading={busy !== null}
        onClick={() => void retry()}
      >
        {t('send.tryAgain')}
      </Button>
    ) : (
      <p role="status" className={cn('text-center text-xs text-muted', className)}>
        {t(
          replacement.action === 'cancel'
            ? 'transaction.cancellationPending'
            : 'transaction.speedUpPending'
        )}
      </p>
    )
  }
  if (cancellationStatus && cancellationStatus !== 'failed') return null
  const cancellationPending =
    !cancellationStatus &&
    item.source === 'wallet-v2' &&
    item.status !== 'final' &&
    item.status !== 'failed' &&
    origin?.target.kind === 'onchain' &&
    evmChainIds.includes(origin.target.chainId) &&
    origin.status === 'broadcast' &&
    origin.evidence?.replacementTransactionHash !== undefined
  if (cancellationPending) {
    return (
      <p role="status" className={cn('text-center text-xs text-muted', className)}>
        {t('transaction.cancellationPending')}
      </p>
    )
  }
  if (!canCancel && !canSpeedUp) return null
  if (originKey !== null && unavailableFor === originKey)
    return (
      <p role="status" className={cn('text-center text-xs text-muted', className)}>
        {t('transaction.statusUpdating')}
      </p>
    )

  const handleAction = async (action: PendingAction) => {
    if (busy || !accountMatches) return
    const origin = getPendingEvmActivityOrigin(item, evmChainIds)
    if (!origin || origin.target.kind !== 'onchain') return
    const chainId = origin.target.chainId
    const executionMode =
      item.snapshot?.shield?.sourceDomain === 'private' ||
      (item.snapshot?.shield === undefined && item.accountMode === 'private')
        ? 'private'
        : 'main'
    if (action === 'speed-up' && !canSpeedUp) return
    const markUnavailable = () => {
      if (originKey !== null) setUnavailableFor(originKey)
      void chrome.runtime
        .sendMessage({ type: 'RECHECK_FAST_PENDING_TRANSACTIONS', family: 'evm' })
        .catch(() => {})
      void getWalletActivity('refresh', executionMode, { chainIds: [chainId] }).catch(() => {})
    }
    const stillCurrent = () => {
      const current = latest.current
      return (
        mounted.current &&
        current.accountMatches &&
        current.item.id === item.id &&
        originKey !== null &&
        getReplacementOriginKey(current.item, current.evmChainIds) === originKey &&
        current.item.scope.keyDomainId === item.scope.keyDomainId &&
        current.item.scope.accountId === item.scope.accountId &&
        (action === 'cancel' ||
          canSpeedUpEvmActivity(
            current.item,
            current.evmChainIds,
            Date.now(),
            current.shieldQuoteExpiresAt
          ))
      )
    }
    setBusy(action)
    let review: Awaited<ReturnType<typeof evmAdapter.transaction.prepareCancel>> | null = null
    try {
      const transactionId = parseTransactionId(item.id)
      const prepare = (feeSelection?: EvmFeeSelection) =>
        action === 'cancel'
          ? evmAdapter.transaction.prepareCancel(
              chainId,
              transactionId,
              executionMode,
              feeSelection
            )
          : evmAdapter.transaction.prepareSpeedUp(
              chainId,
              transactionId,
              executionMode,
              feeSelection
            )
      review = await prepare()
      const summary = review.review.summary
      if (summary.schema !== 'evm.transaction.v1')
        throw new Error('The wallet returned an invalid EVM transaction review')
      if (!stillCurrent()) {
        await evmAdapter.transaction.reject(review.graph.root.id).catch(() => {})
        review = null
        return
      }
      const feeUpdate = { current: null as Promise<EvmTransferReview> | null }
      const confirmed = await openModal<boolean>({
        title: t(
          action === 'cancel' ? 'transaction.cancelTransaction' : 'transaction.speedUpTransaction'
        ),
        showCloseButton: false,
        body: resolve => (
          <ReplacementReviewContent
            action={action}
            item={item}
            initialReview={review!}
            chainId={chainId}
            executionMode={executionMode}
            amountMetadata={amountMetadata}
            feeDecimals={feeDecimals}
            feeSymbol={
              feeSymbol ?? item.snapshot?.feeLimit?.metadata?.symbol ?? t('transaction.nativeToken')
            }
            onFeeChange={selection => {
              feeUpdate.current = (async () => {
                if (review) {
                  const previous = review
                  review = null
                  await evmAdapter.transaction.reject(previous.graph.root.id)
                }
                if (!stillCurrent()) throw new Error('Transaction status changed. Try again.')
                let next: EvmTransferReview
                try {
                  next = await prepare(selection)
                } catch (error) {
                  if (
                    error instanceof EvmWalletClientError &&
                    error.code === 'replacement-unavailable' &&
                    stillCurrent()
                  )
                    markUnavailable()
                  throw error
                }
                if (next.review.summary.schema !== 'evm.transaction.v1') {
                  await evmAdapter.transaction.reject(next.graph.root.id).catch(() => {})
                  throw new Error('The wallet returned an invalid EVM transaction review')
                }
                if (!stillCurrent()) {
                  await evmAdapter.transaction.reject(next.graph.root.id).catch(() => {})
                  throw new Error('Transaction status changed. Try again.')
                }
                review = next
                return next
              })()
              return feeUpdate.current
            }}
            resolve={resolve}
          />
        )
      })
      if (feeUpdate.current) await feeUpdate.current.catch(() => {})
      if (!review) return
      if (!confirmed || review.review.expiresAt <= Date.now() || !stillCurrent()) {
        await evmAdapter.transaction.reject(review.graph.root.id).catch(() => {})
        review = null
        if (confirmed && stillCurrent()) throw new Error('Transaction review expired. Try again.')
        return
      }
      if (await handoffWalletConfirm(hostedSigning)) {
        await evmAdapter.transaction.reject(review.graph.root.id).catch(() => {})
        review = null
        return
      }
      const submission = await requireAccountTransfer(
        'evm',
        chainId,
        activeAccount,
        executionMode
      ).sendTransaction(review)
      review = null
      if (submission.status === 'external-signature-required') {
        if (!stillCurrent()) return
        const outcome = await completeHardwareExternalSignature({
          family: 'evm',
          transactionId: submission.transactionId,
          title: action === 'cancel' ? 'Cancel' : 'Speed up',
          network: chainId
        })
        if (outcome === 'signed') {
          const resumed = await resumeHardwareExternalSignature('evm', submission.transactionId)
          if (stillCurrent()) {
            setSubmittedFor({
              id: item.id,
              updatedAt: item.updatedAt,
              replacement: {
                id: resumed.graph.root.id,
                action,
                status: resumed.status === 'broadcast' ? 'broadcast' : 'signed'
              }
            })
          }
          return
        }
        window.close()
        return
      }
      if (stillCurrent()) {
        setSubmittedFor({
          id: item.id,
          updatedAt: item.updatedAt,
          replacement: {
            id: submission.graph.root.id,
            action,
            status: submission.status === 'broadcast' ? 'broadcast' : 'signed'
          }
        })
      }
    } catch (error) {
      if (review) await evmAdapter.transaction.reject(review.graph.root.id).catch(() => {})
      if (stillCurrent()) {
        if (error instanceof EvmWalletClientError && error.code === 'replacement-unavailable') {
          markUnavailable()
        } else {
          console.error('[Activity] Update transaction failed', error)
          toast.error(classifyError(error).userMessage)
        }
      }
    } finally {
      if (mounted.current) setBusy(null)
    }
  }

  return (
    <div className={cn('space-y-2', className)}>
      {canSpeedUp && (
        <Button
          className="h-[45px] w-full"
          disabled={busy !== null}
          isLoading={busy === 'speed-up'}
          onClick={() => void handleAction('speed-up')}
        >
          {t('activity.speedUp')}
        </Button>
      )}
      {canCancel && (
        <Button
          variant="destructive"
          className="h-[45px] w-full"
          disabled={busy !== null}
          isLoading={busy === 'cancel'}
          onClick={() => void handleAction('cancel')}
        >
          {t('transaction.cancelTransaction')}
        </Button>
      )}
    </div>
  )
}
