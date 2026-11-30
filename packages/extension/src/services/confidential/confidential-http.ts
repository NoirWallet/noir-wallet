import { logDevelopmentError } from '@/lib/development-console'

const REQUEST_TIMEOUT_MS = 30_000

export class ConfidentialFundingApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly ambiguous: boolean,
    readonly businessCode: number | null = null
  ) {
    super(message)
    this.name = 'ConfidentialFundingApiError'
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch (error) {
    logDevelopmentError('[Confidential Funding] Invalid JSON response', error)
    throw new ConfidentialFundingApiError(
      response.ok
        ? 'Confidential service returned invalid data'
        : `Confidential request failed (${response.status})`,
      response.status,
      false
    )
  }
  if (!response.ok) {
    const message = isRecord(body)
      ? (optionalString(body, 'message') ??
        optionalString(body, 'msg') ??
        optionalString(body, 'error'))
      : undefined
    throw new ConfidentialFundingApiError(
      message ?? `Confidential request failed (${response.status})`,
      response.status,
      false
    )
  }
  if (isRecord(body) && typeof body.code === 'number') {
    if (body.code !== 0) {
      throw new ConfidentialFundingApiError(
        optionalString(body, 'msg') ??
          optionalString(body, 'message') ??
          'Confidential request failed',
        response.status,
        false,
        body.code
      )
    }
    return body.data
  }
  return body
}

export async function requestJson(
  url: string,
  init: RequestInit = {},
  accessToken?: string
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  const signal = init.signal
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init.headers
      }
    })
    return await readJson(response)
  } catch (error) {
    if (error instanceof ConfidentialFundingApiError) throw error
    logDevelopmentError('[Confidential Funding] HTTP request error', error)
    throw new ConfidentialFundingApiError(
      'Confidential service is temporarily unavailable',
      null,
      true
    )
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
