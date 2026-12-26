import { english, type Translator } from '@/i18n/translator'
import { NoirApiError } from '@/services/api/noir-api-client'
import type { GasStationApi } from '../api/endpoints'
import { GasStationBindingError } from '../ensure-binding'
import { localizeGasStationMessage } from '../localize'

export const GAS_REQUEST_TERMINAL = new Set(['SETTLED', 'RELEASED', 'REJECTED', 'FAILED'])

export function gasRequestPollDelay(startedAt: number, now = Date.now()): number {
  return now - startedAt > 180_000 ? 15_000 : 2_500
}

export class GasRequestStopped extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GasRequestStopped'
  }
}

export interface GasRequestTarget {
  readonly chain: string
  readonly recipient: string
  readonly amount: string
  readonly time: number
  readonly signature: string
  readonly signer_family?: 'evm' | 'solana' | 'near' | 'zec'
  readonly signer_address?: string
}

interface GasRequestClient {
  createGasRequest: GasStationApi['createGasRequest']
  gasRequest: GasStationApi['gasRequest']
}

/** A caller keeps one idempotency key until this request reaches a terminal status. */
export async function requestGasThenContinue<T>(input: {
  readonly api: GasRequestClient
  readonly request: GasRequestTarget
  readonly idempotencyKey: string
  readonly signal: AbortSignal
  readonly onStatus: (status: string) => void
  readonly wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>
  readonly continue: () => Promise<T>
}): Promise<T> {
  if (input.signal.aborted) throw abortError(input.signal)
  const created = await input.api.createGasRequest(
    { ...input.request, idempotency_key: input.idempotencyKey },
    input.signal
  )
  let status = created.status
  let failure: string | null = null
  input.onStatus(status)
  const startedAt = Date.now()
  const wait = input.wait ?? waitForGasRequest
  while (!GAS_REQUEST_TERMINAL.has(status)) {
    await wait(gasRequestPollDelay(startedAt), input.signal)
    if (input.signal.aborted) throw abortError(input.signal)
    try {
      const detail = await input.api.gasRequest(created.id, input.signal)
      status = detail.status
      failure = detail.error
      input.onStatus(status)
    } catch (cause) {
      if (input.signal.aborted) throw cause
    }
  }
  if (status !== 'SETTLED') {
    throw new GasRequestStopped(
      (status === 'REJECTED' || status === 'FAILED') && failure
        ? failure
        : status === 'RELEASED'
          ? 'The gas request was not completed and the reserved balance was released.'
          : 'The gas request was not completed.'
    )
  }
  return input.continue()
}

export function gasStationErrorMessage(cause: unknown, t: Translator = english): string {
  if (cause instanceof GasRequestStopped || cause instanceof GasStationBindingError)
    return localizeGasStationMessage(cause.message, t)
  if (cause instanceof NoirApiError) {
    switch (cause.code) {
      case 600002:
      case 600005:
        return t('gasStation.gasRequestSignatureInvalid')
      case 600006:
        return t('gasStation.gasRequestSignatureExpired')
      case 600003:
        return t('gasStation.gasAmountOutOfRange')
      case 600004:
        return t('gasStation.balanceUnavailableDeposit')
      case 600008:
        return t('gasStation.gasPriceUnavailable')
      case 2004:
        return t('gasStation.newAttemptRequired')
      default:
        return t('gasStation.gasRequestFailed')
    }
  }
  return t('gasStation.gasRequestFailed')
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('The operation was aborted.', 'AbortError')
}

function waitForGasRequest(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, milliseconds)
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
