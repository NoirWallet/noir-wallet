import { english } from '@/i18n/translator'
import { NoirApiError } from '@/services/api/noir-api-client'
import { readBusinessMessage } from '@/services/api/business-message'
import { waitForDelayOrAbort } from '@/lib/async-utils'
import type { CreateGasRequest, GasRequest, GasStationApi } from './api/endpoints'
import { gasStationFailure } from './errors'
import { isGasRequestTerminal } from './history-status'

export function gasRequestPollDelay(startedAt: number, now = Date.now()): number {
  return now - startedAt > 180_000 ? 15_000 : 2_500
}

export class GasRequestStopped extends Error {
  constructor(
    readonly status: string,
    readonly userMessage?: string
  ) {
    super(
      userMessage ??
        english(
          status === 'RELEASED'
            ? 'gasStation.gasRequestReleased'
            : 'gasStation.gasRequestIncomplete'
        )
    )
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
  while (!isGasRequestTerminal(status)) {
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
      status,
      status === 'REJECTED' || status === 'FAILED' ? readBusinessMessage(failure) : undefined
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

export function gasRequestFailure(cause: unknown): string {
  if (cause instanceof GasRequestStopped) {
    if (cause.status === 'RELEASED') return 'gasStation.gasRequestReleased'
    return cause.userMessage ?? 'gasStation.gasRequestIncomplete'
  }
  if (!(cause instanceof NoirApiError))
    return gasStationFailure(cause) ?? 'gasStation.gasRequestIncomplete'
  switch (cause.code) {
    case 600002:
    case 600005:
      return 'gasStation.gasRequestSignatureInvalid'
    case 600006:
      return 'gasStation.gasRequestSignatureExpired'
    case 600003:
      return cause.userMessage ?? 'gasStation.gasAmountOutOfRange'
    case 600004:
      return cause.userMessage ?? 'gasStation.balanceUnavailableDeposit'
    case 600008:
      return cause.userMessage ?? 'gasStation.gasPriceUnavailable'
    case 2004:
      return 'gasStation.newAttemptRequired'
    default:
      return cause.userMessage ?? 'gasStation.gasRequestFailed'
  }
}
