/**
 * The BN254 monitor's figures (noir-privacy-data.aidai524.workers.dev/api/privacy, see
 * packages/web/src/home/privacy).
 * A cron refreshes prices every five minutes; also reads DefiLlama, ZecStats, PQ Tracker's
 * post-quantum stages of each chain and Noir's RPC registry (whether Quantum-Safe ZEC is on) every
 * fifteen; and the BN254 protocols' DefiLlama histories every hour.
 * Every hour it also checks PQ Tracker's stages against PQ Tracker's own milestones
 * (privacy/pq-checks.ts): the result is at /api/privacy/pq-checks, and new problems go to Slack
 * when the optional SLACK_WEBHOOK_URL secret is set.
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
import {
  PQTRACKER_MILESTONES_URL,
  checkPq,
  parseMilestones,
  type Milestone
} from '../../web/src/home/privacy/pq-checks'
import type { MarketDocument, MarketNeeds } from '../../web/src/home/privacy/types'
import { refreshScope, respond, type MarketStore, type PqChecks, type StoredFinding } from './api'
import { checksMessage, isSlackWebhook, postToSlack } from './slack'

interface Env {
  PRIVACY_DATA: DurableObjectNamespace<PrivacyData>
  NEEDS_URL: string
  /** Optional CoinGecko demo key, for higher rate limits */
  COINGECKO_API_KEY?: string
  /** Optional Slack incoming webhook for new findings of the PQ Tracker check */
  SLACK_WEBHOOK_URL?: string
}

const LATEST = 'latest'
const NEEDS = 'needs'
const CHECKS = 'pq-checks'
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
    // PQ Tracker's stages are checked against its own milestones every hour
    if (scope === 'hourly' || !(await this.checks())) await this.check(market)
    return market
  }

  async checks(): Promise<PqChecks | null> {
    return (await this.ctx.storage.get<PqChecks>(CHECKS)) ?? null
  }

  private async check(market: MarketDocument): Promise<void> {
    if (!market.pq) return
    let milestones: Milestone[] | null = null
    try {
      const response = await fetch(PQTRACKER_MILESTONES_URL, {
        headers: { Accept: 'application/json', 'User-Agent': 'privacy-dashboard/1.0' },
        signal: AbortSignal.timeout(20_000)
      })
      milestones = response.ok ? parseMilestones(await response.json()) : null
    } catch {
      // PQ Tracker cannot be reached: the last check stands
    }
    if (!milestones) return
    const now = new Date().toISOString()
    const before = new Map(
      ((await this.checks())?.findings ?? []).map(finding => [finding.key, finding])
    )
    let findings: StoredFinding[] = checkPq(market.pq, milestones, Date.parse(now)).map(
      finding => ({
        ...finding,
        firstSeen: before.get(finding.key)?.firstSeen ?? now,
        postedAt: before.get(finding.key)?.postedAt ?? null
      })
    )
    const unposted = findings.filter(finding => finding.alert && !finding.postedAt)
    if (unposted.length > 0 && isSlackWebhook(this.env.SLACK_WEBHOOK_URL)) {
      try {
        await postToSlack(this.env.SLACK_WEBHOOK_URL, checksMessage(unposted))
        const posted = new Set(unposted.map(finding => finding.key))
        findings = findings.map(finding =>
          posted.has(finding.key) ? { ...finding, postedAt: now } : finding
        )
      } catch {
        // Slack did not take it: the same findings go out on the next check
      }
    }
    const checks: PqChecks = { checkedAt: now, pqGeneratedAt: market.pq.generatedAt, findings }
    await this.ctx.storage.put(CHECKS, checks)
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
