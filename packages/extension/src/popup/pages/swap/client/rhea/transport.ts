import { isRuntimeReply } from '@/background/runtime/response'
import { RheaSwapClientError } from './errors'

export interface RuntimeMessenger {
  (message: Readonly<Record<string, unknown>>): Promise<unknown>
}

export function unwrap<T>(value: unknown, parse: (input: unknown) => T): T {
  if (!isRuntimeReply(value))
    throw new RheaSwapClientError('RHEA Swap returned an invalid response')
  if (!value.ok) throw new RheaSwapClientError(value.error)
  try {
    return parse(value.result)
  } catch {
    throw new RheaSwapClientError('RHEA Swap returned an invalid response')
  }
}

export function assertAccepted(response: unknown, message: string): void {
  if (!isRuntimeReply(response) || !response.ok) throw new RheaSwapClientError(message)
  if (response.result === null) return
  if (
    !response.result ||
    typeof response.result !== 'object' ||
    Array.isArray(response.result) ||
    Reflect.get(response.result, 'success') !== true
  ) {
    throw new RheaSwapClientError(message)
  }
}
