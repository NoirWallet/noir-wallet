import { parseActivityReadModel, type ActivityItem } from '@/core/activity'
import {
  normalizeTransactionHash,
  transactionEvidenceForChain
} from '@/core/chains/registry/transactions'
import type {
  TransactionAssetAmount,
  TransactionFailureCode,
  TransactionGraph,
  TransactionLifecycleStatus,
  TransactionSegmentEvidence
} from '@/core/transactions/domain'
import { hasExactKeys, readRecord } from '@/lib/record'

export interface OnchainTransferActivity {
  readonly status: TransactionLifecycleStatus
  readonly updatedAt: number
  readonly transactionHash?: string
  readonly replacementTransactionHash?: string
  readonly replacementFeeLimit?: TransactionAssetAmount
  readonly confirmations?: number
  readonly requiredConfirmations?: number
  readonly failureCode?: TransactionFailureCode
  readonly reconfirming?: true
}

function plainValueMatches(value: unknown, expected: unknown, depth = 0): boolean {
  if (value === expected) return true
  if (depth > 8 || typeof value !== typeof expected || value === null || expected === null) {
    return false
  }
  if (Array.isArray(value) || Array.isArray(expected)) {
    return (
      Array.isArray(value) &&
      Array.isArray(expected) &&
      value.length === expected.length &&
      value.length <= 32 &&
      value.every((item, index) => plainValueMatches(item, expected[index], depth + 1))
    )
  }
  if (typeof value !== 'object' || typeof expected !== 'object') return false
  const record = readRecord(value, 'Activity value')
  const expectedRecord = expected as Record<string, unknown>
  const keys = Object.keys(record)
  const expectedKeys = Object.keys(expectedRecord)
  return (
    keys.length === expectedKeys.length &&
    expectedKeys.every(
      key =>
        Object.prototype.hasOwnProperty.call(record, key) &&
        plainValueMatches(record[key], expectedRecord[key], depth + 1)
    )
  )
}

function matchesTransferIdentity(
  expected: Pick<ActivityItem, 'id' | 'scope' | 'kind' | 'createdAt' | 'snapshot' | 'segments'>,
  item: ActivityItem
): boolean {
  return (
    item.source === 'wallet-v2' &&
    item.completeness === 'complete' &&
    item.id === expected.id &&
    item.kind === expected.kind &&
    item.createdAt === expected.createdAt &&
    plainValueMatches(item.scope, expected.scope) &&
    plainValueMatches(item.snapshot, expected.snapshot) &&
    item.segments.length === expected.segments.length &&
    expected.segments.every(original => {
      const segment = item.segments.find(candidate => candidate.id === original.id)
      const evidence = original.evidence
      return (
        segment?.role === original.role &&
        plainValueMatches(segment.target, original.target) &&
        (evidence?.transactionHash === undefined ||
          segment.evidence?.transactionHash === evidence.transactionHash) &&
        (evidence?.replacementTransactionHash === undefined ||
          segment.evidence?.replacementTransactionHash === evidence.replacementTransactionHash)
      )
    })
  )
}

export function isBoundBroadcastTransition(source: ActivityItem, next: ActivityItem): boolean {
  return (
    source.status === 'signed' &&
    source.segments.length === 1 &&
    matchesTransferIdentity(source, next) &&
    next.updatedAt >= source.updatedAt &&
    (next.status === 'signed' || next.status === 'broadcast') &&
    next.segments[0]?.status === next.status &&
    next.failureCode === undefined &&
    next.segments[0].failureCode === undefined
  )
}

function parseEvidence(evidence: TransactionSegmentEvidence, chainId: string) {
  const adapter = transactionEvidenceForChain(chainId)
  if (!adapter) throw new Error('Unsupported transfer Activity chain')
  if (evidence.assetEffects && !adapter.supportsAssetEffects) {
    throw new Error('Unsupported Activity asset effects')
  }
  const { transactionHash, replacementTransactionHash, confirmations, requiredConfirmations } =
    evidence
  for (const hash of [transactionHash, replacementTransactionHash]) {
    if (hash !== undefined && !adapter.validateTransactionHash(hash)) {
      throw new Error('Invalid Activity transaction hash')
    }
  }
  return {
    ...(transactionHash === undefined ? {} : { transactionHash }),
    ...(replacementTransactionHash === undefined ? {} : { replacementTransactionHash }),
    ...(confirmations === undefined ? {} : { confirmations }),
    ...(requiredConfirmations === undefined ? {} : { requiredConfirmations })
  }
}

export function parseOnchainTransferActivityResponse(
  value: unknown,
  expectedGraph: TransactionGraph
): OnchainTransferActivity | null {
  const response = readRecord(value, 'Activity response')
  if (!hasExactKeys(response, ['result'])) throw new Error('Invalid Activity response')
  if (response.result === null) return null
  const model = parseActivityReadModel(response.result)
  const { root, segments } = expectedGraph
  if (!plainValueMatches(model.scope, root.scope)) throw new Error('Invalid Activity scope')
  const matches = model.items.filter(item => item.id === root.id)
  if (!matches.length) return null
  const [item] = matches
  const [origin] = item.segments
  const hash = origin?.evidence?.transactionHash
  const replacement = origin?.evidence?.replacementTransactionHash
  const projected =
    root.intent &&
    item.snapshot &&
    root.kind !== 'cancel' &&
    item.status === 'final' &&
    item.segments.length === 1 &&
    origin.role === 'origin' &&
    origin.target.kind === 'onchain' &&
    origin.status === 'final' &&
    hash &&
    hash === segments[0]?.evidence?.transactionHash &&
    replacement &&
    normalizeTransactionHash(origin.target.chainId, hash) !==
      normalizeTransactionHash(origin.target.chainId, replacement)
      ? transactionEvidenceForChain(origin.target.chainId)?.projectReplacementFees?.(
          root.intent,
          item.snapshot
        )
      : undefined
  if (
    matches.length !== 1 ||
    !matchesTransferIdentity({ ...root, snapshot: projected ?? root.intent, segments }, item)
  ) {
    throw new Error('Invalid transfer Activity item')
  }
  const chainIds = new Set(
    segments.flatMap(segment => (segment.target.kind === 'onchain' ? [segment.target.chainId] : []))
  )
  if (chainIds.size !== 1) throw new Error('Invalid transfer Activity chain')
  const [chainId] = chainIds
  let evidence: ReturnType<typeof parseEvidence> = {}
  for (const segment of item.segments) {
    if (!segment.evidence) continue
    const parsed = parseEvidence(segment.evidence, chainId)
    if (segment.role === 'origin') evidence = parsed
  }
  return Object.freeze({
    status: item.status,
    updatedAt: item.updatedAt,
    ...evidence,
    ...(projected?.feeLimit ? { replacementFeeLimit: projected.feeLimit } : {}),
    ...(item.failureCode === undefined ? {} : { failureCode: item.failureCode }),
    ...(item.reconfirming === true ? { reconfirming: true as const } : {})
  })
}
