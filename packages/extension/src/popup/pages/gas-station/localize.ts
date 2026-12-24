import { gasStationMessages } from '@/i18n/messages/gasStation'
import { english, type MessageKey, type Translator } from '@/i18n/translator'

const englishToKey = new Map<string, MessageKey>(
  Object.entries(gasStationMessages).map(([key, translations]) => [
    translations[0],
    `gasStation.${key}` as MessageKey
  ])
)

const submissionUncertainPrefix = gasStationMessages.submissionUncertain[0]

/** Map a wallet-owned English Gas Station message to the active locale. */
export function localizeGasStationMessage(message: string, t: Translator = english): string {
  const key = englishToKey.get(message)
  if (key) return t(key)
  if (message.startsWith(submissionUncertainPrefix)) {
    const detail = message.slice(submissionUncertainPrefix.length).trim()
    const localized = t('gasStation.submissionUncertain')
    return detail ? `${localized} ${localizeGasStationMessage(detail, t)}` : localized
  }
  return message
}
