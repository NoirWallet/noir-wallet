/**
 * The BN254 monitor's figures (noir-privacy-data.aidai524.workers.dev/api/privacy, see
 * packages/web/src/home/privacy).
 * A cron refreshes prices every five minutes; also reads DefiLlama, ZecStats and Noir's RPC
 * registry (whether Quantum-Safe ZEC is on) every fifteen; and the BN254 protocols' DefiLlama
 * histories every hour.
 * One Durable Object keeps the latest document and the last one of each day. What to read comes
 * from the deployed site's privacy-needs.json, so the Worker follows the registry without a
 * deploy of its own; it keeps the last needs it read if the site cannot be reached.
 */
import { DurableObject } from 'cloudflare:workers'
import {
  fetchMarket,
  parseMarket,
  parseNeeds,
  type RefreshScope
} from '../../web/src/home/privacy/market'
import type { MarketDocument, MarketNeeds } from '../../web/src/home/privacy/types'
import { refreshScope, respond, type MarketStore } from './api'

interface Env {
  PRIVACY_DATA: DurableObjectNamespace<PrivacyData>
  NEEDS_URL: string
  /** Optional CoinGecko demo key, for higher rate limits */
  COINGECKO_API_KEY?: string
}

const LATEST = 'latest'
const NEEDS = 'needs'
const DAY_PREFIX = 'day:'
/** Daily copies kept for later history views */
const DAYS_KEPT = 400

export class PrivacyData extends DurableObject<Env> implements MarketStore {
  async latest(): Promise<MarketDocument | null> {
    return parseMarket(await this.ctx.storage.get(LATEST))
  }

  async refresh(scope: RefreshScope): Promise<MarketDocument> {
    const previous = await this.latest()
    const market = await fetchMarket(await this.needs(), {
      previous,
      // Nothing stored yet: read everything, whatever the schedule says
      scope: previous ? scope : 'all',
      coingeckoKey: this.env.COINGECKO_API_KEY || undefined
    })
    await this.ctx.storage.put(LATEST, market)
    await this.ctx.storage.put(`${DAY_PREFIX}${market.generatedAt.slice(0, 10)}`, market)
    const days = [...(await this.ctx.storage.list({ prefix: DAY_PREFIX })).keys()].sort()
    if (days.length > DAYS_KEPT)
      await this.ctx.storage.delete(days.slice(0, days.length - DAYS_KEPT))
    return market
  }

  private async needs(): Promise<MarketNeeds> {
    try {
      const response = await fetch(this.env.NEEDS_URL, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000)
      })
      const needs = response.ok ? parseNeeds(await response.json()) : null
      if (needs) {
        await this.ctx.storage.put(NEEDS, needs)
        return needs
      }
    } catch {
      // The site is unreachable: use the last needs read
    }
    return (
      parseNeeds(await this.ctx.storage.get(NEEDS)) ?? {
        defillama: [],
        coingecko: [],
        zecstats: false,
        flows: []
      }
    )
  }
}

function store(env: Env): DurableObjectStub<PrivacyData> {
  return env.PRIVACY_DATA.get(env.PRIVACY_DATA.idFromName('global'))
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return respond(request, store(env))
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    ctx.waitUntil(store(env).refresh(refreshScope(controller.scheduledTime)))
  }
} satisfies ExportedHandler<Env>
