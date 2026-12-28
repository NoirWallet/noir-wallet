import type { FourMemeDirection, FourMemeScope } from '@/core/dapp/four-meme/params'
import type { Network } from '@/types'
import { readRheaSwapReportRecordId } from '@/services/clients/crosschain-dex/protocol'
import type { FourMemeHistoryCursor } from '@/services/dapp/four-meme/order-status'

export const FOUR_MEME_STATUSES = Object.freeze([
  'awaiting-deposit',
  'ready-to-shield',
  'awaiting-approval',
  'awaiting-gas',
  'funding-gas',
  'setting-up-account',
  'bridging',
  'confidential-processing',
  'confirming',
  'completed',
  'rejected',
  'failed',
  'recovery-required'
] as const)

export type FourMemeStatusName = (typeof FOUR_MEME_STATUSES)[number]

export interface FourMemeReceivingRecord {
  readonly createdAt: number
  readonly referenceId: string
  readonly index: number
  readonly address: string
  readonly subAccountId: string
}

export interface FourMemeStatusRecord {
  readonly status: FourMemeStatusName
  readonly referenceId: string
  readonly requestId?: string
  readonly transactionHash?: string
  readonly receivingBalanceRaw?: string
  readonly quoteId?: string
  readonly reportRecordId?: string
  readonly historyCursor?: FourMemeHistoryCursor
  readonly depositAddress?: string
  readonly amount?: string
  readonly estimatedOut?: string
  readonly updatedAt: number
}

export interface FourMemeMcaFundingReceipt {
  readonly transactionHash: string
  readonly depositAddress?: string
  readonly updatedAt: number
}

const IN_FLIGHT_STATUSES = new Set<FourMemeStatusName>([
  'awaiting-approval',
  'awaiting-gas',
  'funding-gas',
  'setting-up-account',
  'bridging',
  'confidential-processing',
  'confirming'
])

/**
 * A leftover approval wait, gas wait, or MCA setup record must not block the next
 * Shield request. Those calls have already returned to the dApp when a retry arrives.
 */
export function isBlockingFourMemeRequest(
  latest: { status: FourMemeStatusName; requestId?: string } | null,
  requestId: string
): boolean {
  if (!latest || latest.requestId === requestId) return false
  if (!IN_FLIGHT_STATUSES.has(latest.status)) return false
  if (!latest.requestId) return false
  if (
    latest.status === 'awaiting-approval' ||
    latest.status === 'awaiting-gas' ||
    latest.status === 'setting-up-account'
  ) {
    return false
  }
  return true
}

interface AccountBatch {
  nextIndex: number
  records: FourMemeReceivingRecord[]
  recovered: FourMemeReceivingRecord[]
}

const locks = new Map<string, Promise<void>>()

function batchKey(network: Network, keyDomainId: string, accountId: string): string {
  return `four-meme:batch:${network}:${keyDomainId}:${accountId}`
}

function statusKey(
  network: Network,
  keyDomainId: string,
  accountId: string,
  direction: FourMemeDirection,
  referenceId: string,
  requestId?: string
): string {
  const base = `four-meme:status:${network}:${keyDomainId}:${accountId}:${direction}:${referenceId}`
  return requestId ? `${base}:${requestId}` : base
}

function latestStatusKey(
  network: Network,
  keyDomainId: string,
  accountId: string,
  direction: FourMemeDirection,
  referenceId: string
): string {
  return `four-meme:status-latest:${network}:${keyDomainId}:${accountId}:${direction}:${referenceId}`
}

function fundingKey(
  network: Network,
  keyDomainId: string,
  accountId: string,
  direction: FourMemeDirection,
  referenceId: string
): string {
  return `four-meme:mca-funding:${network}:${keyDomainId}:${accountId}:${direction}:${referenceId}`
}

async function withBatchLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  let release: () => void = () => undefined
  const current = new Promise<void>(resolve => {
    release = resolve
  })
  const pending = previous.then(() => current)
  locks.set(key, pending)
  await previous
  try {
    return await operation()
  } finally {
    release()
    if (locks.get(key) === pending) locks.delete(key)
  }
}

function emptyBatch(): AccountBatch {
  return { nextIndex: 0, records: [], recovered: [] }
}

function parseBatch(value: unknown): AccountBatch {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return emptyBatch()
  const record = value as Partial<AccountBatch>
  return {
    nextIndex:
      typeof record.nextIndex === 'number' && Number.isSafeInteger(record.nextIndex)
        ? record.nextIndex
        : 0,
    records: Array.isArray(record.records) ? record.records.filter(isReceivingRecord) : [],
    recovered: Array.isArray(record.recovered) ? record.recovered.filter(isReceivingRecord) : []
  }
}

function isReceivingRecord(value: unknown): value is FourMemeReceivingRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Partial<FourMemeReceivingRecord>
  return (
    typeof record.createdAt === 'number' &&
    typeof record.referenceId === 'string' &&
    typeof record.index === 'number' &&
    typeof record.address === 'string' &&
    typeof record.subAccountId === 'string'
  )
}

export async function readFourMemeBatch(
  network: Network,
  keyDomainId: string,
  accountId: string
): Promise<AccountBatch> {
  const key = batchKey(network, keyDomainId, accountId)
  const stored = await chrome.storage.local.get(key)
  return parseBatch(stored[key])
}

export async function writeFourMemeBatch(
  network: Network,
  keyDomainId: string,
  accountId: string,
  batch: AccountBatch
): Promise<void> {
  await chrome.storage.local.set({ [batchKey(network, keyDomainId, accountId)]: batch })
}

export async function withFourMemeBatchLock<T>(
  network: Network,
  keyDomainId: string,
  accountId: string,
  operation: () => Promise<T>
): Promise<T> {
  return withBatchLock(batchKey(network, keyDomainId, accountId), operation)
}

function parseStatusRecord(value: unknown): FourMemeStatusRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Partial<FourMemeStatusRecord>
  if (
    typeof record.status !== 'string' ||
    !(FOUR_MEME_STATUSES as readonly string[]).includes(record.status) ||
    typeof record.referenceId !== 'string'
  ) {
    return null
  }
  return Object.freeze({
    status: record.status as FourMemeStatusName,
    referenceId: record.referenceId,
    ...(typeof record.requestId === 'string' && record.requestId.length > 0
      ? { requestId: record.requestId }
      : {}),
    ...(typeof record.transactionHash === 'string'
      ? { transactionHash: record.transactionHash }
      : {}),
    ...(typeof record.receivingBalanceRaw === 'string'
      ? { receivingBalanceRaw: record.receivingBalanceRaw }
      : {}),
    ...(typeof record.quoteId === 'string' &&
    record.quoteId.length > 0 &&
    record.quoteId.length <= 128
      ? { quoteId: record.quoteId }
      : {}),
    ...(readRheaSwapReportRecordId(record.reportRecordId)
      ? { reportRecordId: readRheaSwapReportRecordId(record.reportRecordId) }
      : {}),
    ...(record.historyCursor &&
    readRheaSwapReportRecordId(record.historyCursor.firstId) &&
    Number.isSafeInteger(record.historyCursor.nextPage) &&
    record.historyCursor.nextPage > 1
      ? { historyCursor: record.historyCursor }
      : {}),
    ...(typeof record.depositAddress === 'string' && record.depositAddress.length > 0
      ? { depositAddress: record.depositAddress }
      : {}),
    ...(typeof record.amount === 'string' && record.amount.length > 0
      ? { amount: record.amount }
      : {}),
    ...(typeof record.estimatedOut === 'string' && record.estimatedOut.length > 0
      ? { estimatedOut: record.estimatedOut }
      : {}),
    updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0
  })
}

async function readStoredStatus(key: string): Promise<FourMemeStatusRecord | null> {
  const stored = await chrome.storage.local.get(key)
  return parseStatusRecord(stored[key])
}

export async function readFourMemeStatus(
  network: Network,
  keyDomainId: string,
  accountId: string,
  direction: FourMemeDirection,
  referenceId: string,
  requestId?: string
): Promise<FourMemeStatusRecord | null> {
  if (requestId) {
    return readStoredStatus(
      statusKey(network, keyDomainId, accountId, direction, referenceId, requestId)
    )
  }
  const latest = await chrome.storage.local.get(
    latestStatusKey(network, keyDomainId, accountId, direction, referenceId)
  )
  const latestRequestId =
    latest[latestStatusKey(network, keyDomainId, accountId, direction, referenceId)]
  if (typeof latestRequestId === 'string' && latestRequestId.length > 0) {
    const current = await readStoredStatus(
      statusKey(network, keyDomainId, accountId, direction, referenceId, latestRequestId)
    )
    if (current) return current
  }
  // Older wallets stored one status per referenceId.
  return readStoredStatus(statusKey(network, keyDomainId, accountId, direction, referenceId))
}

export async function writeFourMemeStatus(
  { network, keyDomainId, accountId }: FourMemeScope,
  direction: FourMemeDirection,
  record: Omit<FourMemeStatusRecord, 'updatedAt'>,
  observation = false
): Promise<FourMemeStatusRecord> {
  const latestKey = latestStatusKey(network, keyDomainId, accountId, direction, record.referenceId)
  const requestKey = statusKey(
    network,
    keyDomainId,
    accountId,
    direction,
    record.referenceId,
    record.requestId
  )
  return withBatchLock(latestKey, async () => {
    const previous = await readStoredStatus(requestKey)
    if (
      previous?.status === 'completed' ||
      (previous?.status === 'failed' && (observation || previous.transactionHash))
    ) {
      return previous
    }
    const stored = Object.freeze({ ...previous, ...record, updatedAt: Date.now() })
    const writes: Record<string, unknown> = { [requestKey]: stored }
    if (observation) {
      if (!previous || previous.transactionHash !== record.transactionHash)
        return previous ?? stored
      const latest = await chrome.storage.local.get(latestKey)
      if (latest[latestKey] !== record.requestId) {
        if (record.requestId) await chrome.storage.local.set(writes)
        return stored
      }
    }
    if (record.requestId) {
      writes[latestKey] = record.requestId
      writes[statusKey(network, keyDomainId, accountId, direction, record.referenceId)] = stored
    }
    await chrome.storage.local.set(writes)
    return stored
  })
}

/**
 * Drop a Shield request that never reached the chain. A leftover awaiting-gas
 * record would otherwise keep the next request blocked.
 */
export async function deleteFourMemeStatus(
  network: Network,
  keyDomainId: string,
  accountId: string,
  direction: FourMemeDirection,
  referenceId: string,
  requestId?: string
): Promise<void> {
  const requestKey = statusKey(network, keyDomainId, accountId, direction, referenceId, requestId)
  const legacyKey = statusKey(network, keyDomainId, accountId, direction, referenceId)
  const latestKey = latestStatusKey(network, keyDomainId, accountId, direction, referenceId)
  await withBatchLock(latestKey, async () => {
    const previous = await readStoredStatus(requestKey)
    if (previous?.transactionHash || previous?.status === 'completed') return
    const keys = [requestKey]
    const legacy = await readStoredStatus(legacyKey)
    if (!requestId || !legacy || legacy.requestId === requestId) {
      keys.push(legacyKey)
    }
    const latest = await chrome.storage.local.get(latestKey)
    if (!requestId || latest[latestKey] === requestId) {
      keys.push(latestKey)
    }
    await chrome.storage.local.remove([...new Set(keys)])
  })
}

export async function readFourMemeMcaFundingReceipt(
  network: Network,
  keyDomainId: string,
  accountId: string,
  direction: FourMemeDirection,
  referenceId: string
): Promise<FourMemeMcaFundingReceipt | null> {
  const key = fundingKey(network, keyDomainId, accountId, direction, referenceId)
  const stored = await chrome.storage.local.get(key)
  const value = stored[key]
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Partial<FourMemeMcaFundingReceipt>
  if (typeof record.transactionHash !== 'string' || record.transactionHash.length === 0) return null
  return Object.freeze({
    transactionHash: record.transactionHash,
    ...(typeof record.depositAddress === 'string' && record.depositAddress.length > 0
      ? { depositAddress: record.depositAddress }
      : {}),
    updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0
  })
}

const EXECUTION_DIAGNOSTIC_KEY = 'fourmeme:last-execution'

export interface FourMemeExecutionDiagnostic {
  readonly stage: string
  readonly message: string
  readonly updatedAt: number
  readonly httpStatus?: number
  readonly envelopeCode?: number | null
}

/** Persist the last Privacy Mode execution failure without signatures or tokens. */
export async function writeFourMemeExecutionDiagnostic(
  record: Omit<FourMemeExecutionDiagnostic, 'updatedAt'>
): Promise<void> {
  try {
    await chrome.storage.local.set({
      [EXECUTION_DIAGNOSTIC_KEY]: Object.freeze({ ...record, updatedAt: Date.now() })
    })
  } catch {
    // Diagnostics must not hide the original execution error.
  }
}

export async function writeFourMemeMcaFundingReceipt(
  network: Network,
  keyDomainId: string,
  accountId: string,
  direction: FourMemeDirection,
  referenceId: string,
  transactionHash: string,
  depositAddress: string
): Promise<FourMemeMcaFundingReceipt> {
  const stored = Object.freeze({ transactionHash, depositAddress, updatedAt: Date.now() })
  await chrome.storage.local.set({
    [fundingKey(network, keyDomainId, accountId, direction, referenceId)]: stored
  })
  return stored
}
