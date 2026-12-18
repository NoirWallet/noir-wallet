/**
 * Checks PQ Tracker's stages against PQ Tracker's own milestones, for the chains the
 * post-quantum tab lists first: Noir's and those coming soon. PQ Tracker sometimes logs that a
 * milestone is done before it moves the stage (on 17 Dec 2026 it marked NU8 on Zcash Mainnet
 * done and still graded Zcash's accounts as Public testnet), so a done milestone with a stage
 * that has not caught up is the main thing to look for. A milestone long past its date, a chain
 * or a file PQ Tracker has not checked for a while, and a correction in PQ_OVERRIDES that PQ
 * Tracker has since changed are flagged too. So is an entry of ours in OWN_CHAINS, which nothing
 * updates, once it is two weeks old or PQ Tracker lists the chain itself.
 *
 * Nothing here changes a stage: the privacy-data Worker runs these checks every hour and posts
 * new ones to Slack, and a person checks the primary source, then adds or removes a correction
 * in PQ_OVERRIDES and tells PQ Tracker. Only PQ Tracker's own files are read, which its terms
 * allow (https://pqtracker.xyz/legal/terms/#reuse). Like the rest of privacy/, this module stays
 * free of browser, React and Vite globals.
 */
import {
  COMING_SOON,
  METRIC_LABELS,
  NOIR_CHAINS,
  OWN_CHAINS,
  PQ_OVERRIDES,
  furthestStage,
  isDay,
  partLabel,
  stageStep,
  type PqOverride
} from './pq'
import { PQ_STAGES, type PqChain, type PqData, type PqStage } from './types'

export const PQTRACKER_MILESTONES_URL = 'https://pqtracker.xyz/api/milestones.json'

const DAY = 24 * 60 * 60_000
/** How long a milestone with an exact date may run past it before it counts as overdue */
const GRACE_EXACT = 2 * DAY
/** The same for a month, a quarter or a rough date */
const GRACE_ROUGH = 14 * DAY
/** A chain of ours that PQ Tracker has not checked for this long, or an entry we have not */
export const CHAIN_CHECKED_WITHIN = 14 * DAY
/** PQ Tracker's file not regenerated for this long */
const FILE_WITHIN = 3 * DAY

/** The stage a done milestone of each type should have brought at least; others move no stage */
const MILESTONE_STAGES: Readonly<Record<string, PqStage>> = {
  'Proposal Target': 'draft-spec',
  'Devnet Target': 'devnet',
  'Testnet Target': 'public-testnet',
  'Mainnet Target': 'mainnet'
}

export interface Milestone {
  readonly id: string
  /** PQ Tracker's chain id */
  readonly chain: string
  readonly type: string
  readonly status: string
  readonly dateLabel: string
  /** YYYY-MM-DD, PQ Tracker's date for sorting (the end of a month or quarter for rough dates) */
  readonly sortDate: string
  /** Whether the date is a day or a block height, not a month or a quarter */
  readonly exact: boolean
  readonly deliverable: string
  readonly source: string | null
  /** Whether it brings post-quantum account signing to a mainnet */
  readonly mainnetSigning: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    return new URL(value).protocol === 'https:' ? value : null
  } catch {
    return null
  }
}

/** PQ Tracker's milestones.json; null if it is not one */
export function parseMilestones(value: unknown): Milestone[] | null {
  if (!isRecord(value) || !Array.isArray(value.milestones)) return null
  const milestones: Milestone[] = []
  for (const raw of value.milestones) {
    if (
      !isRecord(raw) ||
      typeof raw.id !== 'string' ||
      typeof raw.chainId !== 'string' ||
      typeof raw.milestoneType !== 'string' ||
      typeof raw.status !== 'string' ||
      !isDay(raw.sortDate)
    ) {
      continue
    }
    const timing = isRecord(raw.timing) ? raw.timing : {}
    const effects = Array.isArray(raw.effects) ? raw.effects : []
    milestones.push({
      id: raw.id,
      chain: raw.chainId,
      type: raw.milestoneType,
      status: raw.status,
      dateLabel: typeof raw.dateLabel === 'string' ? raw.dateLabel : raw.sortDate,
      sortDate: raw.sortDate,
      exact: timing.precision === 'day' || timing.precision === 'block',
      deliverable: typeof raw.deliverable === 'string' ? raw.deliverable : raw.id,
      source: httpsUrl(raw.sourceUrl),
      mainnetSigning: effects.some(
        effect =>
          isRecord(effect) &&
          effect.scope === 'signing' &&
          typeof effect.deploymentId === 'string' &&
          effect.deploymentId.endsWith('-mainnet')
      )
    })
  }
  return milestones
}

export type CheckKind =
  | 'stage-behind'
  | 'milestone-overdue'
  | 'chain-unchecked'
  | 'file-stale'
  | 'correction-outdated'
  | 'correction-active'
  | 'own-unchecked'
  | 'own-listed'

export interface Finding {
  /** Stable across runs, so a problem is posted once */
  readonly key: string
  readonly kind: CheckKind
  /** False when it needs no one: a correction already covers it, or it records one in force */
  readonly alert: boolean
  readonly chain: string | null
  readonly message: string
  readonly source: string | null
}

/** "NU8 activates on Zcash Mainnet, with …" cut to a readable length */
function short(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > 110 ? `${flat.slice(0, 109).trimEnd()}…` : flat
}

function covered(overrides: readonly PqOverride[], chain: string, data: PqData): PqOverride | null {
  const current = data.chains.find(item => item.id === chain)
  return (
    overrides.find(
      override =>
        override.chain === chain &&
        current?.parts[override.part] === override.was &&
        stageStep(override.stage, override.part) > stageStep(override.was, override.part)
    ) ?? null
  )
}

/** What to look at, alerts first; an empty list means PQ Tracker looks up to date */
export function checkPq(
  data: PqData,
  milestones: readonly Milestone[],
  now: number,
  overrides: readonly PqOverride[] = PQ_OVERRIDES,
  own: readonly PqChain[] = OWN_CHAINS
): Finding[] {
  const watched = new Set([...NOIR_CHAINS, ...COMING_SOON])
  const chains = new Map(data.chains.map(chain => [chain.id, chain]))
  const findings: Finding[] = []

  if (now - Date.parse(data.generatedAt) > FILE_WITHIN) {
    findings.push({
      key: 'file-stale',
      kind: 'file-stale',
      alert: true,
      chain: null,
      message: `PQ Tracker’s chains file was last generated ${data.generatedAt.slice(0, 10)}.`,
      source: 'https://pqtracker.xyz/chains/'
    })
  }

  for (const id of watched) {
    const chain = chains.get(id)
    if (!chain) continue
    if (now - Date.parse(`${chain.checked}T00:00:00Z`) > CHAIN_CHECKED_WITHIN) {
      findings.push({
        key: `chain-unchecked:${id}`,
        kind: 'chain-unchecked',
        alert: true,
        chain: id,
        message: `PQ Tracker last checked ${chain.name} on ${chain.checked}.`,
        source: `https://pqtracker.xyz/chains/${id}/`
      })
    }
  }

  for (const milestone of milestones) {
    const chain = chains.get(milestone.chain)
    const needed = MILESTONE_STAGES[milestone.type]
    if (!chain || !watched.has(milestone.chain) || !needed) continue
    if (milestone.status === 'completed') {
      // A mainnet signing milestone moves accounts; any other moves at least one part
      const step = milestone.mainnetSigning
        ? stageStep(chain.parts.accounts, 'accounts')
        : PQ_STAGES.indexOf(furthestStage(chain)) + 1
      if (step >= PQ_STAGES.indexOf(needed) + 1) continue
      const where = milestone.mainnetSigning
        ? `its accounts are still ${partLabel(chain.parts.accounts, 'accounts')}`
        : `no part is past ${partLabel(furthestStage(chain), 'accounts')}`
      const correction = milestone.mainnetSigning ? covered(overrides, chain.id, data) : null
      findings.push({
        key: `stage-behind:${milestone.id}`,
        kind: 'stage-behind',
        alert: correction === null,
        chain: chain.id,
        message:
          `${chain.name}: PQ Tracker marks “${short(milestone.deliverable)}” done, ` +
          `dated ${milestone.dateLabel}, but ${where}.` +
          (correction ? ' A correction in PQ_OVERRIDES already covers it.' : ''),
        source: milestone.source
      })
    } else if (
      now - Date.parse(`${milestone.sortDate}T00:00:00Z`) >
      (milestone.exact ? GRACE_EXACT : GRACE_ROUGH)
    ) {
      findings.push({
        key: `milestone-overdue:${milestone.id}`,
        kind: 'milestone-overdue',
        alert: true,
        chain: chain.id,
        message: `${chain.name}: “${short(milestone.deliverable)}” was due ${milestone.dateLabel}, and PQ Tracker still shows it ${milestone.status}.`,
        source: milestone.source
      })
    }
  }

  for (const override of overrides) {
    const chain = chains.get(override.chain)
    if (!chain) continue
    const current = chain.parts[override.part]
    const label = `${chain.name} ${METRIC_LABELS[override.part].toLowerCase()}`
    findings.push(
      current === override.was
        ? {
            key: `correction-active:${override.chain}:${override.part}`,
            kind: 'correction-active',
            alert: false,
            chain: override.chain,
            message: `${label}: shown as ${partLabel(override.stage, override.part)}; PQ Tracker still says ${partLabel(current, override.part)}.`,
            source: override.source
          }
        : {
            key: `correction-outdated:${override.chain}:${override.part}:${current}`,
            kind: 'correction-outdated',
            alert: true,
            chain: override.chain,
            message: `${label}: PQ Tracker now says ${partLabel(current, override.part)}, so our correction (${partLabel(override.was, override.part)} to ${partLabel(override.stage, override.part)}) no longer applies. Remove it from PQ_OVERRIDES.`,
            source: `https://pqtracker.xyz/chains/${override.chain}/`
          }
    )
  }

  for (const chain of own) {
    if (chains.has(chain.id)) {
      findings.push({
        key: `own-listed:${chain.id}`,
        kind: 'own-listed',
        alert: true,
        chain: chain.id,
        message: `${chain.name}: PQ Tracker lists it now, so the page shows its entry. Remove ours from OWN_CHAINS.`,
        source: `https://pqtracker.xyz/chains/${chain.id}/`
      })
    } else if (now - Date.parse(`${chain.checked}T00:00:00Z`) > CHAIN_CHECKED_WITHIN) {
      findings.push({
        key: `own-unchecked:${chain.id}`,
        kind: 'own-unchecked',
        alert: true,
        chain: chain.id,
        message: `${chain.name}: we last checked our own entry on ${chain.checked}. Check it again and update OWN_CHAINS.`,
        source: chain.sources[0]?.url ?? null
      })
    }
  }

  return findings.sort((a, b) => Number(b.alert) - Number(a.alert))
}
