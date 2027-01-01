import { english, type Translator } from '@/i18n/translator'
import { currentGasStationChains } from '@/store/gas-station-store'
import { supportsGasStationAccount } from './dispatch'
import type { openEvmGasStationReview, openNearGasStationReview, GasStationReview } from './review'
import type { GasStationSigningSource } from '@/core/gas-station/signing'
import type {
  GasStationFundingActivityIntent,
  GasStationFundingContinuation,
  GasStationFundingTask
} from '@/core/gas-station/funding-task'

type GasStationReviewDraft =
  | Parameters<typeof openEvmGasStationReview>[0]
  | Parameters<typeof openNearGasStationReview>[0]

type OpenReviewResult = { ok: true; review: GasStationReview } | { ok: false; error: string }

export async function confirmWithGasStation(input: {
  readonly payer: 'token' | 'station'
  readonly chainId: string
  readonly walletSource?: GasStationSigningSource
  readonly review: GasStationReview | null
  /** Set when the session holds an unfinished delivery; it must finish before any new payment. */
  readonly resume?: () => Promise<{ error: string | null; resumable?: boolean }>
  readonly openReview: (
    draft: GasStationReviewDraft
  ) => OpenReviewResult | Promise<OpenReviewResult>
  readonly draft?: GasStationReviewDraft
  readonly beforeFund?: () => Promise<void>
  /** Runs when funding or its continuation fails after `beforeFund` released the review. */
  readonly onFundFailed?: () => void
  readonly fund: (request: {
    readonly review: GasStationReview
    readonly feeKey: string
    readonly continuation: GasStationFundingContinuation
    readonly activity?: GasStationFundingActivityIntent
    readonly expiresAt: number
    readonly continue: (task: GasStationFundingTask) => Promise<void>
    readonly describeError: (cause: unknown) => string
    readonly describeCompletedError?: (cause: unknown) => string
  }) => Promise<{ error: string | null; resumable?: boolean } | undefined>
  readonly feeKey: string
  readonly continuation: GasStationFundingContinuation
  readonly activity?: GasStationFundingActivityIntent
  readonly expiresAt: number
  readonly continue: (task?: GasStationFundingTask) => Promise<void>
  readonly describeError: (cause: unknown) => string
  readonly describeCompletedError?: (cause: unknown) => string
  readonly t?: Translator
}): Promise<{ error: string | null }> {
  const t = input.t ?? english
  const settle = (result: { error: string | null; resumable?: boolean } | undefined) => {
    if (result?.error && !result.resumable) input.onFundFailed?.()
    return { error: result?.error || null }
  }
  // Checked before the payer: paying from the wallet could repeat a submitted transaction.
  if (input.resume) {
    await input.beforeFund?.()
    return settle(await input.resume())
  }
  if (input.payer !== 'station') {
    await input.continue()
    return { error: null }
  }
  if (
    !supportsGasStationAccount(
      { chainId: input.chainId },
      currentGasStationChains(),
      input.walletSource
    )
  ) {
    return { error: t('gasStation.unavailableOnChain') }
  }
  let review = input.review
  const refreshNearFunding = input.chainId.startsWith('near:')
  if (refreshNearFunding || !review || review.feeKey !== input.feeKey) {
    if (!input.draft) return { error: t('gasStation.unavailableOnChain') }
    const opened = await input.openReview(input.draft)
    if (!opened.ok) return { error: opened.error }
    review = opened.review
  }
  if (input.beforeFund) await input.beforeFund()
  const result = await input.fund({
    review,
    feeKey: input.feeKey,
    continuation: input.continuation,
    activity: input.activity,
    expiresAt: input.expiresAt,
    continue: input.continue,
    describeError: input.describeError,
    describeCompletedError: input.describeCompletedError
  })
  return settle(result)
}
