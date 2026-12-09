import { RheaSwapClientError } from './errors'

export interface RuntimeMessenger {
  (message: Readonly<Record<string, unknown>>): Promise<unknown>
}

export function unwrap<T>(value: unknown, parse: (input: unknown) => T): T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RheaSwapClientError('RHEA Swap returned an invalid response')
  }
  const response = value as Record<string, unknown>
  if (typeof response.error === 'string') throw new RheaSwapClientError(response.error)
  if (!Object.prototype.hasOwnProperty.call(response, 'result')) {
    throw new RheaSwapClientError('RHEA Swap returned an invalid response')
  }
  try {
    return parse(response.result)
  } catch {
    throw new RheaSwapClientError('RHEA Swap returned an invalid response')
  }
}

export function assertAccepted(response: unknown, message: string): void {
  if (
    !response ||
    typeof response !== 'object' ||
    Array.isArray(response) ||
    Reflect.get(response, 'success') !== true
  ) {
    throw new RheaSwapClientError(message)
  }
}
