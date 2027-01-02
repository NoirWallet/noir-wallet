import { asRecord } from '@/lib/record'
import { getRheaAccessTokens } from '@/config/intents'
import { request } from '@/lib/fetch'
import { FOUR_MEME_BSC_ZEC, FOUR_MEME_BSC_ZEC_DECIMALS } from '@/core/dapp/four-meme/origin'
import type { FourMemeDirection } from '@/core/dapp/four-meme/params'

const bsc = { chain: '56', token: FOUR_MEME_BSC_ZEC, decimals: FOUR_MEME_BSC_ZEC_DECIMALS } as const
const zcash = { chain: 'zcash', token: 'zec', decimals: 8 } as const

export function fourMemeRoute(direction: FourMemeDirection) {
  return direction === 'shield'
    ? { source: bsc, destination: zcash }
    : { source: zcash, destination: bsc }
}

export function fourMemeParticipants(
  direction: FourMemeDirection,
  receiving: string,
  shielded: string
) {
  return direction === 'shield'
    ? { sender: receiving, recipient: shielded }
    : { sender: shielded, recipient: receiving }
}

export class FourMemeRheaError extends Error {
  readonly status: number
  readonly code: number | null

  constructor(status: number, code: number | null, publicMessage: string) {
    super(publicMessage)
    this.name = 'FourMemeRheaError'
    this.status = status
    this.code = code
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
  if (!ok || (code !== null && code !== 0)) {
    throw new FourMemeRheaError(status, code, unavailableMessage)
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
