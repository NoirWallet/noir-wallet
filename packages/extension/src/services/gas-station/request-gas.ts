import { english, type Translator } from '@/i18n/translator'
import { NoirApiError } from '@/services/api/noir-api-client'
import { waitForDelayOrAbort } from '@/lib/async-utils'
import type { CreateGasRequest, GasRequest, GasStationApi } from './api/endpoints'
import { GasStationBindingError } from './binding-error'
import { localizeGasStationMessage } from './localize'

const GAS_REQUEST_TERMINAL = new Set(['SETTLED', 'RELEASED', 'REJECTED', 'FAILED'])

export function gasRequestPollDelay(startedAt: number, now = Date.now()): number {
  return now - startedAt > 180_000 ? 15_000 : 2_500
}

export class GasRequestStopped extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GasRequestStopped'
  }
}

export async function waitForGasSettlement(input: {
  readonly api: Pick<GasStationApi, 'gasRequest'>
  readonly request: Pick<GasRequest, 'id' | 'status'>
  readonly startedAt?: number
  readonly now?: () => number
  readonly canPoll?: () => Promise<boolean>
  readonly onUpdate?: (detail: GasRequest) => Promise<void>
  readonly signal?: AbortSignal
  readonly wait?: typeof waitForDelayOrAbort
  readonly failOnReadError?: boolean
}): Promise<'settled' | 'paused'> {
  const now = input.now ?? Date.now
  const startedAt = input.startedAt ?? now()
  const wait = input.wait ?? waitForDelayOrAbort
  let { status } = input.request
  let failure: string | null = null
  while (!GAS_REQUEST_TERMINAL.has(status)) {
    await wait(gasRequestPollDelay(startedAt, now()), input.signal)
    input.signal?.throwIfAborted()
    if (input.canPoll && !(await input.canPoll())) return 'paused'
    let detail: GasRequest
    try {
      detail = await input.api.gasRequest(input.request.id, input.signal)
    } catch (cause) {
      if (input.failOnReadError || input.signal?.aborted) throw cause
      continue
    }
    status = detail.status
    failure = detail.error
    await input.onUpdate?.(detail)
  }
  input.signal?.throwIfAborted()
  if (status !== 'SETTLED') {
    throw new GasRequestStopped(
      (status === 'REJECTED' || status === 'FAILED') && failure
        ? failure
        : status === 'RELEASED'
          ? 'The gas request was not completed and the reserved balance was released.'
          : 'The gas request was not completed.'
    )
  }
  return 'settled'
}

export async function requestGas(input: {
  readonly api: Pick<GasStationApi, 'createGasRequest' | 'gasRequest'>
  readonly request: CreateGasRequest
  readonly signal?: AbortSignal
  readonly wait?: typeof waitForDelayOrAbort
}): Promise<void> {
  input.signal?.throwIfAborted()
  const request = await input.api.createGasRequest(input.request, input.signal)
  await waitForGasSettlement({ ...input, request, failOnReadError: true })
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
