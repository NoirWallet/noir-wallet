/**
 * What the Worker answers at /api/privacy and /api/privacy/pq-checks, and when it refreshes, kept
 * apart from the Durable Object so the tests can run it with a stand-in store.
 */
import type { RefreshScope } from '../../web/src/home/privacy/market'
import type { Finding } from '../../web/src/home/privacy/pq-checks'
import type { MarketDocument } from '../../web/src/home/privacy/types'

export const API_PATH = '/api/privacy'
/** The latest check of PQ Tracker's stages against its own milestones (pq-checks.ts) */
export const CHECKS_PATH = '/api/privacy/pq-checks'

export interface StoredFinding extends Finding {
  /** When a check first found it, ISO 8601 */
  readonly firstSeen: string
  /** When it was posted to Slack; null until then, and for findings that need no one */
  readonly postedAt: string | null
}

export interface PqChecks {
  readonly checkedAt: string
  /** When PQ Tracker generated the stages that were checked */
  readonly pqGeneratedAt: string
  /** Alerts first */
  readonly findings: readonly StoredFinding[]
}

export interface MarketStore {
  latest(): Promise<MarketDocument | null>
  refresh(scope: RefreshScope): Promise<MarketDocument>
  checks(): Promise<PqChecks | null>
}

/**
 * Prices every run (every five minutes); TVL, pool balances and the post-quantum stages at :00,
 * :15, :30 and :45; on the hour, the BN254 protocols' flows since the EF advisory and the check of
 * PQ Tracker's stages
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
  if (path !== API_PATH && path !== CHECKS_PATH) {
    return new Response('Not found', { status: 404 })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  if (path === CHECKS_PATH) {
    const checks = await store.checks()
    return Response.json(checks ?? { checkedAt: null, pqGeneratedAt: null, findings: [] }, {
      headers: HEADERS
    })
  }
  // The first request after a deploy fills the store instead of waiting for the cron
  const market = (await store.latest()) ?? (await store.refresh('all'))
  return Response.json(market, { headers: HEADERS })
}
