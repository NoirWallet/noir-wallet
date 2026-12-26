import { english, type Translator } from '@/i18n/translator'
import { currentGasStationChains } from '@/store/gas-station-store'
import { localizeGasStationMessage } from '../localize'
import { supportsGasStation } from './dispatch'
import { openEvmGasStationReview, type GasStationReview } from './evm'
import { openNearGasStationReview } from './near'

type GasStationReviewDraft =
  | Parameters<typeof openEvmGasStationReview>[0]
  | Parameters<typeof openNearGasStationReview>[0]
import type {
  GasStationFundingActivityIntent,
  GasStationFundingContinuation,
  GasStationFundingTask
} from '@/background/gas-station/gas-station-funding-task'

type OpenReviewResult = { ok: true; review: GasStationReview } | { ok: false; error: string }

export async function confirmWithGasStation(input: {
  readonly payer: 'token' | 'station'
  readonly chainId: string
  readonly review: GasStationReview | null
  readonly openReview: (draft: GasStationReviewDraft) => OpenReviewResult
  readonly draft?: GasStationReviewDraft
  readonly fund: (request: {
    readonly review: GasStationReview
    readonly feeKey: string
    readonly continuation: GasStationFundingContinuation
    readonly activity: GasStationFundingActivityIntent
    readonly expiresAt: number
    readonly continue: (task: GasStationFundingTask) => Promise<void>
    readonly describeError: (cause: unknown) => string
  }) => Promise<{ error: string | null } | undefined>
  readonly feeKey: string
  readonly continuation: GasStationFundingContinuation
  readonly activity: GasStationFundingActivityIntent
  readonly expiresAt: number
  readonly continue: (task?: GasStationFundingTask) => Promise<void>
  readonly describeError: (cause: unknown) => string
  readonly t?: Translator
}): Promise<{ error: string | null }> {
  const t = input.t ?? english
  if (input.payer !== 'station') {
    await input.continue()
    return { error: null }
  }
  if (!supportsGasStation({ chainId: input.chainId }, currentGasStationChains())) {
    return { error: t('gasStation.unavailableOnChain') }
  }
  let review = input.review
  if (!review) {
    if (!input.draft) return { error: t('gasStation.unavailableOnChain') }
    const opened = input.openReview(input.draft)
    if (!opened.ok) return { error: localizeGasStationMessage(opened.error, t) }
    review = opened.review
  }
  const result = await input.fund({
    review,
    feeKey: input.feeKey,
    continuation: input.continuation,
    activity: input.activity,
    expiresAt: input.expiresAt,
    continue: input.continue,
    describeError: input.describeError
  })
  return { error: result?.error ? localizeGasStationMessage(result.error, t) : null }
}
