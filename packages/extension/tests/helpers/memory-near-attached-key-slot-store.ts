import { isPlainRecord as isRecord } from '@/lib/record'
import {
  NearAttachedKeySlotError,
  parseNearAttachedKeySlotRecord,
  readNearAttachedKeyListedSlot,
  type NearAttachedKeySlotRecord,
  type NearAttachedKeySlotStore
} from '@/infrastructure/keyring/near-attached-keys/slot'

export class MemoryNearAttachedKeySlotStore implements NearAttachedKeySlotStore {
  private readonly records = new Map<string, unknown>()

  async get(slotId: string): Promise<NearAttachedKeySlotRecord | null> {
    const value = this.records.get(slotId)
    if (value === undefined) return null
    return parseNearAttachedKeySlotRecord(value)
  }

  async listByKeyDomain(keyDomainId: string): Promise<readonly NearAttachedKeySlotRecord[]> {
    const records: NearAttachedKeySlotRecord[] = []
    for (const value of this.records.values()) {
      const record = readNearAttachedKeyListedSlot(value)
      if (record?.keyDomainId === keyDomainId) records.push(record)
    }
    return Object.freeze(records)
  }

  async listAll(): Promise<readonly NearAttachedKeySlotRecord[]> {
    const records: NearAttachedKeySlotRecord[] = []
    for (const value of this.records.values()) {
      const record = readNearAttachedKeyListedSlot(value)
      if (record) records.push(record)
    }
    return Object.freeze(records)
  }

  async put(record: NearAttachedKeySlotRecord): Promise<void> {
    const parsed = parseNearAttachedKeySlotRecord(record)
    this.records.set(parsed.slotId, parsed)
  }

  async delete(slotId: string): Promise<void> {
    this.records.delete(slotId)
  }

  seed(value: unknown): void {
    if (!isRecord(value) || typeof value.slotId !== 'string')
      throw new NearAttachedKeySlotError(null)
    this.records.set(value.slotId, value)
  }

  async deleteByScope(scope: {
    readonly keyDomainId: string
    readonly accountId?: string
  }): Promise<void> {
    for (const [slotId, value] of this.records) {
      const fields = readScope(value)
      if (!fields || fields.keyDomainId !== scope.keyDomainId) continue
      if (scope.accountId !== undefined && fields.accountId !== scope.accountId) continue
      this.records.delete(slotId)
    }
  }
}

function readScope(
  value: unknown
): { readonly slotId: string; readonly keyDomainId: string; readonly accountId: string } | null {
  if (
    !isRecord(value) ||
    typeof value.slotId !== 'string' ||
    typeof value.keyDomainId !== 'string' ||
    typeof value.accountId !== 'string'
  ) {
    return null
  }
  return {
    slotId: value.slotId,
    keyDomainId: value.keyDomainId,
    accountId: value.accountId
  }
}
