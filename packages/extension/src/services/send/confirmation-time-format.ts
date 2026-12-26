import { english, type Translator } from '@/i18n/translator'

export function formatIntentsConfirmationTime(
  seconds: number | undefined,
  maximumMinutes = 5,
  t: Translator = english
): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return '—'
  const maximumSeconds = maximumMinutes * 60
  const minimumSeconds = Math.min(Math.ceil(seconds), maximumSeconds)
  if (minimumSeconds < 60)
    return `~${t('send.seconds', { value: minimumSeconds })}–${t('send.minutes', { value: maximumMinutes })}`
  return formatConfirmationTime({ minimumSeconds, maximumSeconds }, t)
}

export function formatConfirmationTime(
  estimate: { readonly minimumSeconds: number; readonly maximumSeconds: number } | null,
  t: Translator = english
): string {
  if (!estimate) return '—'
  const { minimumSeconds, maximumSeconds } = estimate
  if (
    !Number.isFinite(minimumSeconds) ||
    !Number.isFinite(maximumSeconds) ||
    minimumSeconds <= 0 ||
    maximumSeconds < minimumSeconds
  )
    return '—'
  if (maximumSeconds < 1) return t('send.seconds', { value: '<1' })
  const divisor = maximumSeconds < 60 ? 1 : 60
  const minimum = Math.max(1, Math.ceil(minimumSeconds / divisor))
  const maximum = Math.max(minimum, Math.ceil(maximumSeconds / divisor))
  const value = minimum === maximum ? `~${minimum}` : `~${minimum}–${maximum}`
  return t(divisor === 1 ? 'send.seconds' : 'send.minutes', { value })
}
