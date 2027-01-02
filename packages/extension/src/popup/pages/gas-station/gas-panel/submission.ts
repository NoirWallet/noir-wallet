import { english, type Translator } from '@/i18n/translator'
import { formatBaseUnitAmount } from '@/lib/number-format'
import type { NetworkFeeSessionSnapshot } from '@/services/gas-station/network-fee-session'

/** Replaces the transaction amount while gas is requested. A null value is not known yet. */
export interface GasStationSubmissionAmount {
  readonly value: string | null
  readonly symbol: string
}

export interface GasStationSubmission {
  readonly submissionTitle: string
  readonly submissionDescription: string
  readonly submissionAmount?: GasStationSubmissionAmount
}

export function gasStationSubmission(
  session: Pick<NetworkFeeSessionSnapshot, 'fundingPhase' | 'fundingStatus' | 'fundingAmount'>,
  native: { readonly symbol: string; readonly decimals: number },
  t: Translator = english
): GasStationSubmission | undefined {
  const copy = gasStationSubmissionCopy(session.fundingPhase, session.fundingStatus, t)
  if (!copy || session.fundingPhase !== 'funding') return copy
  return {
    ...copy,
    submissionAmount: {
      value:
        session.fundingAmount === null
          ? null
          : formatBaseUnitAmount(session.fundingAmount, native.decimals),
      symbol: native.symbol
    }
  }
}

export function gasStationSubmissionCopy(
  phase: 'funding' | 'submitting' | null,
  status: string | null,
  t: Translator = english
):
  | {
      readonly submissionTitle: string
      readonly submissionDescription: string
    }
  | undefined {
  if (phase === null) return undefined
  if (phase === 'submitting') {
    return {
      submissionTitle: t('send.submitting'),
      submissionDescription: t('portfolio.processing')
    }
  }
  return {
    submissionTitle: t('gasStation.requestingGas'),
    submissionDescription:
      status === 'SENT' ? t('gasStation.sentWaiting') : t('portfolio.processing')
  }
}
