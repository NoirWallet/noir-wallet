import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import type { GasStationFundingTask } from '@/core/gas-station/funding-task'
import {
  extendApprovalWindow,
  loadEvmApprovalRawFeeTierPreviews,
  refreshDAppApproval
} from '@/services/dapp/dapp-approval-request'
import type {
  NetworkFeeHandle,
  NetworkFeeQuote,
  NetworkFeeState,
  NetworkFeeTransaction
} from '@/popup/pages/gas-station/gas-panel/network-fee'
import type { ApprovalActionFlags } from '../utils/actions'
import type { parseApprovalReview } from '../utils/review'
import type { useDecision } from './use-decision'
import type { useFees } from './use-fees'
import type { ApprovalRequestState } from './use-request'

/** The review must outlive the confirm click; below this the review is refreshed first. */
const CONFIRM_EXPIRY_SLACK_MS = 10_000
/** Gas settlement plus the on-chain wait must fit before the review expires. */
const STATION_FUNDING_MIN_VALIDITY_MS = 2 * 60_000
const NEAR_NATIVE = { symbol: 'NEAR', decimals: 24 } as const

interface DAppFeeQuote {
  readonly l1FeeWei?: string | null
  readonly standardFeeAmountRaw?: string | null
}

interface NearApprovalFee {
  readonly depositsRaw: string
  readonly storageReserveRaw: string
  readonly maximumFeeRaw: string
  readonly gasUnits: string
  readonly requiredNativeRaw: string
  readonly nativeBalanceRaw: string
  readonly transactionCount: number
}

function readFeeQuote(data: Record<string, unknown>): DAppFeeQuote {
  const value = data.feeQuote
  if (value === null || typeof value !== 'object') return {}
  const quote = value as { l1FeeWei?: unknown; standardFeeAmountRaw?: unknown }
  return {
    l1FeeWei: typeof quote.l1FeeWei === 'string' ? quote.l1FeeWei : null,
    standardFeeAmountRaw:
      typeof quote.standardFeeAmountRaw === 'string' ? quote.standardFeeAmountRaw : null
  }
}

function readReviewExpiresAt(data: Record<string, unknown>): number {
  const review = data.review
  if (review === null || typeof review !== 'object') return 0
  const value = (review as { expiresAt?: unknown }).expiresAt
  return typeof value === 'number' ? value : 0
}

function readNativeBalanceRaw(data: Record<string, unknown>): string | null {
  return typeof data.nativeBalanceRaw === 'string' ? data.nativeBalanceRaw : null
}

/** The batch fee breakdown the background attaches to NEAR sign-and-send approvals. */
function readNearFee(data: Record<string, unknown>): NearApprovalFee | null {
  const value = data.nearFee
  if (value === null || typeof value !== 'object') return null
  const fee = value as Record<string, unknown>
  if (
    ![
      'depositsRaw',
      'storageReserveRaw',
      'maximumFeeRaw',
      'gasUnits',
      'requiredNativeRaw',
      'nativeBalanceRaw'
    ].every(key => typeof fee[key] === 'string' && /^(0|[1-9]\d*)$/.test(fee[key] as string)) ||
    typeof fee.transactionCount !== 'number' ||
    !Number.isSafeInteger(fee.transactionCount) ||
    fee.transactionCount < 1
  ) {
    return null
  }
  return fee as unknown as NearApprovalFee
}

/** Chain-specific values and refresh entry points; the confirm flow below is shared. */
interface GasStationAdapter {
  readonly sourceAddress: string | null
  readonly requirement: () => string | null
  readonly nativeBalance: () => string | null
  readonly refreshReview: () => Promise<void>
}

/**
 * Gas Station payment for the reviewed dApp transaction. The wallet's NetworkFee row
 * picks the payer and funds the fee; the reviewed payload itself is only signed after the
 * funded gas is in place and the review is still valid. EVM reviews pick a fee tier;
 * NEAR batches offer the choice on the first transaction only.
 */
export function useGasStation(
  input: ApprovalRequestState,
  flags: ApprovalActionFlags,
  fees: ReturnType<typeof useFees>,
  decision: ReturnType<typeof useDecision>,
  review: ReturnType<typeof parseApprovalReview>
) {
  const { t } = useTranslation()
  const networkFeeRef = useRef<NetworkFeeHandle | null>(null)
  const [stationNotice, setStationNotice] = useState<string | null>(null)
  const [fundingActive, setFundingActive] = useState(false)
  const [stationProgress, setStationProgress] = useState<string | null>(null)
  const [stationError, setStationError] = useState<string | null>(null)
  const [tierPreview, setTierPreview] = useState<{
    key: string
    amounts: Partial<Record<'low' | 'standard' | 'fast', string>>
  }>({ key: '', amounts: {} })
  const reviewKey = `${input.requestId ?? ''}:${JSON.stringify(review.evmTransactionSummary?.fields ?? null)}`
  const tierAmounts = tierPreview.key === reviewKey ? tierPreview.amounts : {}
  useEffect(() => {
    if (!input.requestId || !flags.isEvmTransaction || !input.data.feeEditingAvailable) return
    let cancelled = false
    setTierPreview({ key: reviewKey, amounts: {} })
    void loadEvmApprovalRawFeeTierPreviews(input.requestId, {
      unavailable: t('dapp.feePreviewUnavailable'),
      invalid: t('dapp.invalidFeePreview')
    }).then(
      amounts => {
        if (!cancelled) setTierPreview({ key: reviewKey, amounts })
      },
      () => {
        if (!cancelled) setTierPreview({ key: reviewKey, amounts: {} })
      }
    )
    return () => {
      cancelled = true
    }
  }, [reviewKey, flags.isEvmTransaction, input.data.feeEditingAvailable, t])
  const latest = useRef({ input, fees, decision, review })
  latest.current = { input, fees, decision, review }

  const summary = review.evmTransactionSummary
  const data = input.data as Record<string, unknown>
  const evmActive =
    Boolean(flags.isEvmTransaction && summary && input.data.feeEditingAvailable) &&
    !decision.inlineSigningActive
  const nearSummary =
    flags.isNearTransaction && review.nativeSigningSummary?.schema === 'near.transaction.v1'
      ? review.nativeSigningSummary
      : null
  const nearFee = flags.isNearTransaction ? readNearFee(data) : null
  const nearEngaged = Boolean(nearSummary && nearFee && input.requestId)
  // Later transactions of a batch show the shared fee without offering the payer choice.
  const nearSelectable = data.selectable !== false
  const nearActive = nearEngaged && nearSelectable && !decision.inlineSigningActive
  const active = evmActive || nearActive
  const feeQuote = evmActive ? readFeeQuote(data) : { l1FeeWei: null, standardFeeAmountRaw: null }

  const transaction: NetworkFeeTransaction | null =
    evmActive && summary && input.requestId
      ? {
          intentKey: `dapp:${input.requestId}`,
          chainId: summary.chainId,
          family: 'evm',
          sourceDomain: 'public',
          amountRaw: summary.fields.valueWei,
          sourceAddress: summary.fields.from,
          nativeAvailableRaw: readNativeBalanceRaw(data),
          nativePrincipalRaw: summary.fields.valueWei,
          nativeSymbol: fees.nativeCurrency.symbol,
          nativeDecimals: fees.nativeCurrency.decimals
        }
      : nearActive && nearSummary && nearFee && input.requestId
        ? {
            intentKey: `dapp:${input.requestId}`,
            chainId: nearSummary.chainId,
            family: 'near',
            sourceDomain: 'public',
            // Deposits and storage are principal; locked storage cannot pay gas.
            nativePrincipalRaw: (
              BigInt(nearFee.depositsRaw) + BigInt(nearFee.storageReserveRaw)
            ).toString(),
            action: { kind: 'dapp-transaction', requestId: input.requestId },
            sourceAddress: nearSummary.fields.signerId,
            nativeAvailableRaw: nearFee.nativeBalanceRaw,
            nativeSymbol: NEAR_NATIVE.symbol,
            nativeDecimals: NEAR_NATIVE.decimals
          }
        : null

  const fee: NetworkFeeQuote | null =
    evmActive && summary
      ? {
          raw: summary.fields.maximumFeeWei,
          symbol: fees.nativeCurrency.symbol,
          decimals: fees.nativeCurrency.decimals,
          l1FeeWei: feeQuote.l1FeeWei,
          details: {
            gasLimit: summary.fields.gasLimit,
            maxFeePerGasWei: summary.fields.maxFeePerGasWei,
            maxPriorityFeePerGasWei: summary.fields.maxPriorityFeePerGasWei,
            gasPriceWei: summary.fields.gasPriceWei,
            transactionType: summary.fields.transactionType === 'legacy' ? 'legacy' : 'eip1559'
          },
          standardFeeAmountRaw: feeQuote.standardFeeAmountRaw
        }
      : nearActive && nearFee
        ? {
            raw: nearFee.maximumFeeRaw,
            symbol: NEAR_NATIVE.symbol,
            decimals: NEAR_NATIVE.decimals
          }
        : null

  const handleStateChange = useCallback((state: NetworkFeeState) => {
    setStationNotice(state.notice)
    setFundingActive(Boolean(state.submission))
    setStationProgress(state.submission?.submissionTitle ?? null)
  }, [])

  const openDepositTab = useCallback(() => {
    void chrome.tabs.create({ url: chrome.runtime.getURL('index.html#/gas-station') })
  }, [])

  /** Re-prepare with the current selection so the review, balance, and quote refresh. */
  const refreshEvmReview = async () => {
    const { fees: currentFees } = latest.current
    await currentFees.handleEvmFeeSelectionChange(currentFees.dappEvmFeeSelection)
  }

  /** Rebuild the NEAR command from fresh chain state; the page confirms it again. */
  const refreshNearReview = async () => {
    const { input: currentInput } = latest.current
    if (!currentInput.requestId) throw new Error(t('dapp.approvalUnavailable'))
    currentInput.setData(
      await refreshDAppApproval(currentInput.requestId, {
        failed: t('send.updateFeeFailed'),
        invalid: t('dapp.invalidFeeReview')
      })
    )
  }

  /** Native the transaction needs: EVM counts principal, fee, and L1; NEAR ships its own total. */
  const evmRequirement = (): string | null => {
    const current = latest.current.review.evmTransactionSummary
    if (!current) return null
    const l1 = readFeeQuote(latest.current.input.data as Record<string, unknown>).l1FeeWei
    try {
      return (
        BigInt(current.fields.valueWei) +
        BigInt(current.fields.maximumFeeWei) +
        BigInt(l1 ?? '0')
      ).toString()
    } catch {
      return null
    }
  }

  const nearRequirement = (): string | null =>
    readNearFee(latest.current.input.data as Record<string, unknown>)?.requiredNativeRaw ?? null

  const adapter: GasStationAdapter | null = evmActive
    ? {
        sourceAddress: summary?.fields.from ?? null,
        requirement: evmRequirement,
        nativeBalance: () =>
          readNativeBalanceRaw(latest.current.input.data as Record<string, unknown>),
        refreshReview: refreshEvmReview
      }
    : nearActive
      ? {
          sourceAddress: nearSummary?.fields.signerId ?? null,
          requirement: nearRequirement,
          nativeBalance: () =>
            readNearFee(latest.current.input.data as Record<string, unknown>)?.nativeBalanceRaw ??
            null,
          refreshReview: refreshNearReview
        }
      : null

  const completeStationFunding = async (task?: GasStationFundingTask) => {
    const { input: currentInput, decision: currentDecision } = latest.current
    // The approval closes once accepted, so the review must still be valid here.
    const expiresAt = readReviewExpiresAt(currentInput.data as Record<string, unknown>)
    if (expiresAt > 0 && expiresAt - Date.now() < CONFIRM_EXPIRY_SLACK_MS) {
      await adapter?.refreshReview()
      throw new Error(t('dapp.reviewUpdatedConfirmAgain'))
    }
    // A tier switch or refresh may have raised the fee above the funded requirement.
    const required = adapter?.requirement() ?? null
    const funded =
      task?.continuation.kind === 'dapp-transaction' ? task.continuation.requiredNativeRaw : null
    if (required !== null && funded !== null && BigInt(required) > BigInt(funded)) {
      const balance = adapter?.nativeBalance() ?? null
      if (balance === null || BigInt(balance) < BigInt(required)) {
        throw new Error(t('dapp.gasInsufficientAfterFunding'))
      }
    }
    let failureMessage: string | null = null
    const accepted = await currentDecision.handleDecision(true, false, {
      onFailure: message => {
        failureMessage = message
      }
    })
    if (!accepted) throw new Error(failureMessage ?? t('dapp.gasReadyRetry'))
  }

  const confirm = async (onWalletConfirm: () => void) => {
    setStationError(null)
    const handle = networkFeeRef.current
    const { input: currentInput } = latest.current
    if (nearEngaged && !nearActive) {
      // A follow-up review has no payer choice, but its command must still be fresh.
      const expiresAt = readReviewExpiresAt(currentInput.data as Record<string, unknown>)
      if (expiresAt > 0 && expiresAt - Date.now() < CONFIRM_EXPIRY_SLACK_MS) {
        try {
          await refreshNearReview()
        } catch {
          // Keep the current review, but tell the user the confirm did not go through.
          setStationError(t('send.updateFeeFailed'))
          return
        }
        setStationError(t('dapp.reviewUpdatedConfirmAgain'))
        return
      }
      onWalletConfirm()
      return
    }
    if (!handle || !currentInput.requestId || !adapter) {
      onWalletConfirm()
      return
    }
    const expiresAt = readReviewExpiresAt(currentInput.data as Record<string, unknown>)
    if (expiresAt > 0 && expiresAt - Date.now() < CONFIRM_EXPIRY_SLACK_MS) {
      try {
        await adapter.refreshReview()
      } catch {
        // Keep the current review, but tell the user the confirm did not go through.
        setStationError(t('send.updateFeeFailed'))
        return
      }
      setStationError(t('dapp.reviewUpdatedConfirmAgain'))
      return
    }
    const sourceAddress = adapter.sourceAddress
    const required = adapter.requirement()
    if (!sourceAddress || required === null) {
      onWalletConfirm()
      return
    }
    let result: { error: string | null }
    try {
      result = await handle.confirm({
        payWithWallet: async () => {
          onWalletConfirm()
        },
        station: {
          continuation: { kind: 'dapp-transaction', sourceAddress, requiredNativeRaw: required },
          expiresAt: readReviewExpiresAt(latest.current.input.data as Record<string, unknown>),
          beforeFund: async () => {
            const currentExpiresAt = readReviewExpiresAt(
              latest.current.input.data as Record<string, unknown>
            )
            if (
              currentExpiresAt > 0 &&
              currentExpiresAt - Date.now() < STATION_FUNDING_MIN_VALIDITY_MS
            ) {
              await adapter.refreshReview()
              throw new Error(t('dapp.reviewUpdatedConfirmAgain'))
            }
            if (!(await extendApprovalWindow(latest.current.input.requestId ?? ''))) {
              throw new Error(t('dapp.approvalUnavailable'))
            }
          },
          onComplete: task => completeStationFunding(task),
          describeError: cause =>
            cause instanceof Error && cause.message
              ? cause.message
              : t('gasStation.gasRequestIncomplete'),
          describeCompletedError: cause =>
            cause instanceof Error && cause.message ? cause.message : t('dapp.gasReadyRetry')
        }
      })
    } catch (cause) {
      result = {
        error:
          cause instanceof Error && cause.message
            ? cause.message
            : t('gasStation.gasRequestIncomplete')
      }
    }
    if (result.error) setStationError(result.error)
  }

  return {
    active,
    networkFeeRef,
    handleStateChange,
    transaction,
    fee,
    tierAmounts: {
      ...(feeQuote.standardFeeAmountRaw ? { standard: feeQuote.standardFeeAmountRaw } : {}),
      ...tierAmounts,
      ...(fees.dappEvmFeeSelection.kind === 'tier' && summary
        ? { [fees.dappEvmFeeSelection.tier]: summary.fields.maximumFeeWei }
        : {})
    },
    near: {
      active: nearActive,
      engaged: nearEngaged,
      transactionCount: nearFee?.transactionCount ?? 0,
      // Station follow-ups already have the funded gas; only the review remains.
      stationArrived: nearEngaged && !nearSelectable && data.stationPaysGas === true
    },
    openDepositTab,
    fundingActive,
    stationProgress,
    stationNotice,
    stationError,
    clearStationError: useCallback(() => setStationError(null), []),
    confirm
  }
}

export type GasStationApproval = ReturnType<typeof useGasStation>
