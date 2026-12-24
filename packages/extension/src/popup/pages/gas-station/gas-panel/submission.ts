import { english, type Translator } from '@/i18n/translator'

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
  if (phase !== 'funding') return undefined
  return {
    submissionTitle: t('gasStation.requestingGas'),
    submissionDescription:
      status === 'SENT' ? t('gasStation.sentWaiting') : t('portfolio.processing')
  }
}
