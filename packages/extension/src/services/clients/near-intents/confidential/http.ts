import { FetchError, request, type RequestOptions } from '@/lib/fetch'
import { logger } from '@/lib/logger'

export class ConfidentialFundingApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly ambiguous: boolean,
    readonly businessCode: number | null = null,
    options?: ErrorOptions
  ) {
    super(message, options)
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

export async function requestConfidential(
  url: string,
  init: RequestOptions = {},
  accessToken?: string
): Promise<unknown> {
  try {
    const headers = new Headers(init.headers)
    if (accessToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${accessToken}`)
    }
    const { ok, status, body, parseError } = await request(url, {
      ...init,
      headers,
      responseType: 'jsonResponse'
    })
    if (!ok) {
      const message = isRecord(body)
        ? (optionalString(body, 'message') ??
          optionalString(body, 'msg') ??
          optionalString(body, 'error'))
        : undefined
      throw new ConfidentialFundingApiError(
        message ?? `Confidential request failed (${status})`,
        status,
        false
      )
    }
    if (parseError) {
      if (body === '') return null
      throw new ConfidentialFundingApiError(
        'Confidential service returned invalid data',
        status,
        false,
        null,
        { cause: parseError }
      )
    }
    if (!isRecord(body) || typeof body.code !== 'number') return body
    if (body.code !== 0) {
      throw new ConfidentialFundingApiError(
        optionalString(body, 'msg') ??
          optionalString(body, 'message') ??
          'Confidential request failed',
        status,
        false,
        body.code
      )
    }
    return body.data
  } catch (error) {
    if (!init.signal?.aborted)
      logger.error('[Confidential Funding] HTTP request failed', undefined, undefined, error)
    if (error instanceof ConfidentialFundingApiError) throw error
    const failure = error instanceof FetchError ? error : undefined
    throw new ConfidentialFundingApiError(
      failure?.userMessage ?? 'Confidential service is temporarily unavailable',
      null,
      failure?.delivery !== 'unsent',
      null,
      { cause: error }
    )
  }
}
