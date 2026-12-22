/**
 * What the Worker answers at /api/privacy, and when it refreshes, kept apart from the Durable Object so the tests can run it with a stand-in store.
 */
import type { RefreshScope } from '../../web/src/home/privacy/market'
import type { MarketDocument } from '../../web/src/home/privacy/types'

export const API_PATH = '/api/privacy'

export interface MarketStore {
  latest(): Promise<MarketDocument | null>
  refresh(scope: RefreshScope): Promise<MarketDocument>
}

/**
 * Prices every run (every five minutes); TVL, pool balances and the Quantum-Safe ZEC flags at :00,
 * :15, :30 and :45; the BN254 protocols' flows since the EF advisory on the hour
 */
export function refreshScope(scheduledTime: number): RefreshScope {
  const minutes = new Date(scheduledTime).getUTCMinutes()
  if (minutes === 0) return 'hourly'
  return minutes % 15 === 0 ? 'all' : 'prices'
}

const HEADERS = {
  'Cache-Control': 'public, max-age=60',
  'X-Content-Type-Options': 'nosniff',
  // Public figures read by www.zknoir.com from the workers.dev address
  'Access-Control-Allow-Origin': '*'
}

export async function respond(request: Request, store: MarketStore): Promise<Response> {
  const path = new URL(request.url).pathname.replace(/\/$/, '')
  if (path !== API_PATH) {
    return new Response('Not found', { status: 404 })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  // The first request after a deploy fills the store instead of waiting for the cron
  const market = (await store.latest()) ?? (await store.refresh('all'))
  return Response.json(market, { headers: HEADERS })
}
