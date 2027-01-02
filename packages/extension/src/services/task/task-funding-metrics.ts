import type { TaskFundingLoop } from './task-funding-model'

// The validation target: one side of the Shield round trip may cost at most 0.60%.
export const TASK_FUNDING_ONE_WAY_TARGET_BPS = 60

export interface TaskFundingLatencySummary {
  readonly arrivals: number
  readonly p50Ms: number | null
  readonly p95Ms: number | null
  readonly maxMs: number | null
}

// Nearest-rank percentile, so P95 of a small batch is an observed value rather than an estimate.
function percentile(sorted: readonly number[], percent: number): number | null {
  if (sorted.length === 0) return null
  return sorted[Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1)]
}

/** Time from each delivery's submission to the block that put the funds on its leg. */
export function summarizeTaskFundingLatency(loop: TaskFundingLoop): TaskFundingLatencySummary {
  const samples = loop.legs
    .flatMap(leg => leg.deliveries)
    .flatMap(delivery => delivery.attempts)
    .flatMap(attempt =>
      attempt.outcome === 'arrived' &&
      attempt.submittedAt !== undefined &&
      attempt.arrivedAt !== undefined
        ? [Math.max(0, attempt.arrivedAt - attempt.submittedAt)]
        : []
    )
    .sort((left, right) => left - right)
  return Object.freeze({
    arrivals: samples.length,
    p50Ms: percentile(samples, 50),
    p95Ms: percentile(samples, 95),
    maxMs: samples.at(-1) ?? null
  })
}

export interface TaskFundingFriction {
  // Left Shield for deliveries that arrived.
  readonly fundedRaw: string
  // Landed on the legs.
  readonly receivedRaw: string
  // Left the legs in sweeps whose deposits settled.
  readonly sweptRaw: string
  // Credited back to Shield.
  readonly returnedRaw: string
  readonly networkFeesRaw: string
  readonly withdrawLossRaw: string
  readonly legLossRaw: string
  readonly depositLossRaw: string
  readonly roundTripLossRaw: string
  readonly roundTripBps: number
  readonly oneWayBps: number
  readonly fixedPerLegRaw: string
  readonly proportionalBps: number
  // Smallest leg amount whose one-way friction stays within the target; null when no amount can.
  readonly minimumSplitRaw: string | null
}

function bps(numerator: bigint, denominator: bigint): number {
  // Two decimals of a basis point are enough to compare against a 60 bps target.
  return Number((numerator * 1_000_000n) / denominator) / 100
}

/**
 * Round-trip cost of a closed SOL loop: Shield spend minus what returned to Shield, split into the
 * withdrawal, the work on the legs (fees, swaps, unreclaimed rent) and the deposit back. A fixed
 * per-leg cost (network fees) and a proportional rate give the smallest split that meets the target.
 */
export function computeTaskFundingFriction(
  loop: TaskFundingLoop,
  targetOneWayBps = TASK_FUNDING_ONE_WAY_TARGET_BPS
): TaskFundingFriction | null {
  // A loop whose Shield coin differs from its principal moves two coins; their losses do not add.
  if (
    loop.stage !== 'closed' ||
    loop.principal.mint !== null ||
    loop.gas !== null ||
    loop.shieldAsset !== undefined
  )
    return null
  let funded = 0n
  let received = 0n
  let swept = 0n
  let returned = 0n
  let fees = 0n
  let fundedLegs = 0n
  for (const leg of loop.legs) {
    let legFunded = false
    for (const delivery of leg.deliveries) {
      const arrival = delivery.attempts.find(attempt => attempt.outcome === 'arrived')
      if (!arrival?.receivedRaw) continue
      legFunded = true
      funded += BigInt(delivery.amountRaw)
      received += BigInt(arrival.receivedRaw)
    }
    if (legFunded) fundedLegs += 1n
    for (const deposit of leg.unwind.deposits) {
      if (deposit.outcome !== 'settled' || !deposit.settledOutputRaw) continue
      swept += BigInt(deposit.amountRaw)
      returned += BigInt(deposit.settledOutputRaw)
    }
    for (const transaction of leg.transactions) {
      if (transaction.outcome !== 'expired') fees += BigInt(transaction.feeLamports)
    }
  }
  if (funded === 0n || fundedLegs === 0n) return null
  const roundTripLoss = funded - returned
  const fixedPerLeg = fees / fundedLegs
  const proportionalLoss = roundTripLoss - fees > 0n ? roundTripLoss - fees : 0n
  const proportionalBps = bps(proportionalLoss, funded)
  // One way = (fixed + rate * A) / (2 * A) <= target with rate = proportional / funded, so
  // A >= fixed * 10000 * funded / (2 * targetBps * funded - 10000 * proportional), kept exact.
  const headroom = 2n * BigInt(targetOneWayBps) * funded - 10_000n * proportionalLoss
  const numerator = fixedPerLeg * 10_000n * funded
  const minimumSplit = headroom > 0n ? ((numerator + headroom - 1n) / headroom).toString() : null
  return Object.freeze({
    fundedRaw: funded.toString(),
    receivedRaw: received.toString(),
    sweptRaw: swept.toString(),
    returnedRaw: returned.toString(),
    networkFeesRaw: fees.toString(),
    withdrawLossRaw: (funded - received).toString(),
    legLossRaw: (received - swept).toString(),
    depositLossRaw: (swept - returned).toString(),
    roundTripLossRaw: roundTripLoss.toString(),
    roundTripBps: bps(roundTripLoss, funded),
    oneWayBps: bps(roundTripLoss, funded * 2n),
    fixedPerLegRaw: fixedPerLeg.toString(),
    proportionalBps,
    minimumSplitRaw: minimumSplit
  })
}
