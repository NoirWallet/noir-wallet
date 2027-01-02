import { english, type MessageKey, type Translator } from '@/i18n/translator'
import { gasStationMessages } from '@/i18n/messages/gasStation'
import { isUserRejectedSigning } from '@/lib/signing-rejection'
import { NoirApiError } from '@/services/api/noir-api-client'
import { readBusinessMessage } from '@/services/api/business-message'
import { getRheaSwapMinimumAmountMessage } from '@/services/clients/crosschain-dex/error'

export type GasStationMessageKey = Extract<MessageKey, `gasStation.${string}`>

export function isGasStationMessageKey(value: unknown): value is GasStationMessageKey {
  return (
    typeof value === 'string' &&
    value.startsWith('gasStation.') &&
    Object.prototype.hasOwnProperty.call(gasStationMessages, value.slice('gasStation.'.length))
  )
}

export class GasStationError extends Error {
  constructor(
    readonly messageKey: GasStationMessageKey,
    message = english(messageKey)
  ) {
    super(message)
    this.name = 'GasStationError'
  }
}

export class WithdrawalCommandError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean
  ) {
    super(message)
  }
}

export function gasStationFailure(cause: unknown): string | undefined {
  if (cause instanceof GasStationError) return cause.messageKey
  if (cause instanceof NoirApiError) return cause.userMessage
  if (isUserRejectedSigning(cause)) return 'signing.rejected'
}

export function gasStationFeedback(cause: unknown, t: Translator, fallback: string): string {
  const reason = cause instanceof WithdrawalCommandError ? cause.message : gasStationFailure(cause)
  return gasStationFailureText(reason, t, fallback)
}

export function gasStationFailureText(reason: unknown, t: Translator, fallback: string): string {
  if (reason === 'signing.rejected') return t(reason)
  if (isGasStationMessageKey(reason)) return t(reason)
  return readBusinessMessage(reason) ?? fallback
}

export function quoteFailureMessage(message?: string): string | undefined {
  if (!message) return
  return readBusinessMessage(message) ?? getRheaSwapMinimumAmountMessage(message) ?? undefined
}
