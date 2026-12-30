import { DurableObject } from 'cloudflare:workers'
import {
  RETRY_INTERVAL_MS,
  advanceMonitorState,
  markNotificationSent,
  parseStoredSnapshot,
  type MonitorSnapshot
} from './alert-state'
import { getRpcTargets, probeAllTargets, probeTarget } from './probes'
import { sendSlackNotification } from './slack'
import { PRIVATE_MAINNET, resultKey, type ProbeCheck, type ProbeResult } from './types'
import { handleRegistryRequest } from './api'
import { serveStatusPage } from './status-page'
import { RPC_REGISTRY } from './registry'
import {
  reconcileStoredAvailability,
  updateEndpointQuarantine,
  type EndpointAvailabilityChange,
  type EndpointQuarantine,
  type MonitorStatus
} from './endpoint-availability'

const STORAGE_KEY = 'monitor-snapshot-v2'
const QUARANTINE_KEY = 'endpoint-quarantine-v1'
const COORDINATOR_NAME = 'rpc-registry'

interface Env {
  PRIVATE_RPC_ORIGIN?: string
  SLACK_WEBHOOK_URL: string
  SLACK_REMINDER_USER_IDS?: string
  MONITOR_COORDINATOR: DurableObjectNamespace<MonitorCoordinator>
}

export interface MonitorRunSummary {
  checkedAt: string
  results: ProbeResult[]
  availabilityChanges: EndpointAvailabilityChange[]
  notificationErrors: string[]
}

export class MonitorCoordinator extends DurableObject<Env> {
  private pending = Promise.resolve()

  async probe(
    chainId: string,
    targetId: string,
    fullHistory: boolean,
    only?: ProbeCheck[]
  ): Promise<ProbeResult[]> {
    const target = getRpcTargets(this.env.PRIVATE_RPC_ORIGIN).find(
      item => item.chainId === chainId && item.id === targetId
    )
    if (!target) throw new Error('Unknown RPC monitor target')
    return probeTarget(target, fetch, undefined, { fullHistory, only })
  }

  async getStatus(): Promise<MonitorStatus> {
    const stored = await this.ctx.storage.get([STORAGE_KEY, QUARANTINE_KEY])
    return reconcileStoredAvailability({
      snapshot: parseStoredSnapshot(stored.get(STORAGE_KEY)),
      quarantine: (stored.get(QUARANTINE_KEY) as EndpointQuarantine | undefined) ?? {}
    })
  }

  async alarm(): Promise<void> {
    await this.run()
  }

  run(scheduledTime?: number): Promise<MonitorRunSummary | undefined> {
    const run = this.pending.then(() => this.execute(scheduledTime))
    this.pending = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async execute(scheduledTime?: number): Promise<MonitorRunSummary | undefined> {
    const { snapshot: previous, quarantine: previousQuarantine } = await this.getStatus()
    if (
      scheduledTime !== undefined &&
      previous.lastScheduledTime !== undefined &&
      previous.lastScheduledTime >= scheduledTime
    )
      return

    const startedAt = Date.now()
    const fullHistory = scheduledTime !== undefined && new Date(scheduledTime).getUTCMinutes() === 0
    const due = new Map<string, ProbeCheck[]>()
    if (scheduledTime === undefined) {
      for (const state of Object.values(previous.checks)) {
        if (state.nextRetryAt === undefined || state.nextRetryAt > startedAt) continue
        const key = `${state.chainId}:${state.targetId}`
        const checks = due.get(key) ?? []
        checks.push({ check: state.check, pool: state.pool, fullHistory: state.fullHistory })
        due.set(key, checks)
      }
    }
    const configured = getRpcTargets(this.env.PRIVATE_RPC_ORIGIN)
    const targets =
      scheduledTime === undefined
        ? configured.filter(target => due.has(`${target.chainId}:${target.id}`))
        : configured
    const results = await probeAllTargets(targets, async ({ chainId, id }) => {
      try {
        const worker = this.env.MONITOR_COORDINATOR.getByName(`probe:${chainId}:${id}`)
        return await worker.probe(chainId, id, fullHistory, due.get(`${chainId}:${id}`))
      } catch (error) {
        console.error(
          JSON.stringify({
            event: 'rpc_probe_failed',
            chainId,
            id,
            error: chainId === PRIVATE_MAINNET ? undefined : safeErrorMessage(error)
          })
        )
        return []
      }
    })
    const checkedAt = Date.now()
    const transition = advanceMonitorState(previous, results, checkedAt, configured, startedAt)
    let snapshot: MonitorSnapshot = transition.snapshot
    if (scheduledTime !== undefined) snapshot.lastScheduledTime = scheduledTime
    const notificationErrors: string[] = []
    const { quarantine, changes: availabilityChanges } = updateEndpointQuarantine(
      RPC_REGISTRY,
      previousQuarantine,
      snapshot,
      results
    )

    await this.ctx.storage.put({ [STORAGE_KEY]: snapshot, [QUARANTINE_KEY]: quarantine })
    const deadlines = Object.values(snapshot.checks)
      .filter(state =>
        configured.some(target => target.chainId === state.chainId && target.id === state.targetId)
      )
      .flatMap(state => {
        if (state.nextRetryAt === undefined) return []
        return [state.nextRetryAt <= startedAt ? startedAt + RETRY_INTERVAL_MS : state.nextRetryAt]
      })
    if (deadlines.length) {
      await this.ctx.storage.setAlarm(Math.min(...deadlines))
    } else await this.ctx.storage.deleteAlarm()

    for (const notification of transition.notifications) {
      try {
        await sendSlackNotification(this.env.SLACK_WEBHOOK_URL, notification, checkedAt, {
          reminderUserIds: this.env.SLACK_REMINDER_USER_IDS
        })
        snapshot = markNotificationSent(snapshot, notification, startedAt)
        await this.ctx.storage.put(STORAGE_KEY, snapshot)
      } catch (error) {
        const message = safeErrorMessage(error)
        notificationErrors.push(`${notification.kind}: ${message}`)
        console.error(
          JSON.stringify({
            event: 'slack_notification_failed',
            kind: notification.kind,
            checks: notification.items.map(resultKey),
            error: message
          })
        )
      }
    }

    const summary = {
      checkedAt: new Date(checkedAt).toISOString(),
      fullHistory,
      results,
      availabilityChanges,
      notificationErrors
    }
    console.log(JSON.stringify({ event: 'rpc_monitor_run', ...summary }))
    return summary
  }
}

export default {
  fetch(request, env): Promise<Response> {
    if (request.method === 'GET' && new URL(request.url).pathname === '/') {
      return serveStatusPage(() => env.MONITOR_COORDINATOR.getByName(COORDINATOR_NAME).getStatus())
    }
    return handleRegistryRequest(request, () =>
      env.MONITOR_COORDINATOR.getByName(COORDINATOR_NAME).getStatus()
    )
  },
  scheduled(controller, env, ctx): void {
    const stub = env.MONITOR_COORDINATOR.getByName(COORDINATOR_NAME)
    ctx.waitUntil(stub.run(controller.scheduledTime).then(() => undefined))
  }
} satisfies ExportedHandler<Env>

function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 500)
}
