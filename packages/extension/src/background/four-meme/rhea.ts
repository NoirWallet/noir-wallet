import { getRheaAccessTokens } from '@/config/intents'
import { request } from '@/lib/fetch'

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export class FourMemeRheaError extends Error {
  readonly status: number
  readonly code: number | null
  readonly apiMessage: string

  constructor(status: number, code: number | null, apiMessage: string, publicMessage: string) {
    super(publicMessage)
    this.name = 'FourMemeRheaError'
    this.status = status
    this.code = code
    this.apiMessage = apiMessage
  }
}

async function readFourMemeRheaResponse(
  url: string,
  unavailableMessage: string,
  init: { readonly method: 'GET' | 'POST'; readonly body?: unknown }
): Promise<unknown> {
  const token = getRheaAccessTokens().swap.trim()
  if (!token) throw new Error(unavailableMessage)
  const {
    ok,
    status,
    body: parsedBody,
    parseError
  } = await request(url, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${token}`
    },
    ...(init.body !== undefined ? { json: init.body } : {}),
    responseType: 'jsonResponse'
  })
  const parsed: unknown = parseError ? null : parsedBody
  const envelope = asRecord(parsed)
  const code = envelope && typeof envelope.code === 'number' ? envelope.code : null
  const apiMessage =
    envelope && typeof envelope.msg === 'string' ? envelope.msg.trim().slice(0, 180) : ''
  if (!ok) {
    throw new FourMemeRheaError(status, code, apiMessage, unavailableMessage)
  }
  // Omni Trade uses HTTP 200 with a non-zero envelope code for business failures.
  if (code !== null && code !== 0) {
    throw new FourMemeRheaError(status, code, apiMessage, unavailableMessage)
  }
  return envelope && 'data' in envelope ? envelope.data : parsed
}

/** POST a RHEA cross-chain swap request with the swap access token. */
export async function postFourMemeRheaJson(
  url: string,
  body: unknown,
  unavailableMessage: string
): Promise<unknown> {
  return readFourMemeRheaResponse(url, unavailableMessage, { method: 'POST', body })
}

/** GET a RHEA swap request with the swap access token. */
export async function getFourMemeRheaJson(
  url: string,
  unavailableMessage: string
): Promise<unknown> {
  return readFourMemeRheaResponse(url, unavailableMessage, { method: 'GET' })
}
