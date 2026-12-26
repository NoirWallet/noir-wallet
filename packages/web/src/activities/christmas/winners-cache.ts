import {
  browserStorage,
  readStored,
  removeStored,
  writeStored,
  type KeyValueStorage
} from '../../lib/storage'
import { winnersFromUnknown, type ScratchWinner } from './api'

const STORAGE_KEY = 'shield-scratch.winners.v1'

export type WinnersStorage = KeyValueStorage

export interface CachedWinners {
  readonly campaignId: number
  readonly list: readonly ScratchWinner[]
}

export function readCachedWinners(
  campaignId?: number,
  storage: WinnersStorage | null = browserStorage()
): CachedWinners | null {
  const cached = readStored(STORAGE_KEY, parseCachedWinners, storage)
  if (!cached) return null
  if (campaignId !== undefined && cached.campaignId !== campaignId) return null
  return cached
}

export function writeCachedWinners(
  campaignId: number,
  list: readonly ScratchWinner[],
  storage: WinnersStorage | null = browserStorage()
): void {
  writeStored(STORAGE_KEY, { campaignId, list }, storage)
}

export function clearCachedWinners(storage: WinnersStorage | null = browserStorage()): void {
  removeStored(STORAGE_KEY, storage)
}

function parseCachedWinners(value: unknown): CachedWinners | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as { campaignId?: unknown; list?: unknown }
  if (
    typeof record.campaignId !== 'number' ||
    !Number.isInteger(record.campaignId) ||
    record.campaignId < 0
  ) {
    return null
  }
  const list = winnersFromUnknown(record.list)
  if (!list || list.length === 0) return null
  return { campaignId: record.campaignId, list }
}
