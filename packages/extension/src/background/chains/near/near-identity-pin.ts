import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { withMetadataLock } from '@/lib/wallet-metadata-storage'

export const NEAR_IDENTITY_PIN_STORAGE_KEY = 'nearIdentityPins.v1'

const MAX_PINS = 256

export interface NearIdentityPinRecord {
  readonly version: 1
  readonly network: 'mainnet'
  readonly walletId: string
  readonly accountId: string
  readonly address: string
  readonly implicitAddress: string | null
  readonly accountIds: readonly string[]
  readonly pinned: true
}

export interface NearIdentityPinStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

export interface NearIdentityPinStore {
  read(scope: NearIdentityPinScope): Promise<NearIdentityPinRecord | null>
  list(): Promise<readonly NearIdentityPinRecord[]>
  write(record: NearIdentityPinRecord): Promise<void>
  delete(scope: NearIdentityPinScope): Promise<void>
}

export interface NearIdentityPinScope {
  readonly network: 'mainnet'
  readonly walletId: string
  readonly accountId: string
}

export function createNearIdentityPin(input: {
  readonly walletId: string
  readonly accountId: string
  readonly address: string
  readonly implicitAddress: string | null
}): NearIdentityPinRecord {
  const walletId = parseOwnerId(input.walletId, 'walletId')
  const accountId = parseOwnerId(input.accountId, 'accountId')
  const address = parseNearAccountId(input.address, 'NEAR identity')
  const implicitAddress = parseImplicitAddress(input.implicitAddress)
  const accountIds =
    implicitAddress === null || implicitAddress === address
      ? Object.freeze([address])
      : Object.freeze([address, implicitAddress])
  return Object.freeze({
    version: 1,
    network: 'mainnet',
    walletId,
    accountId,
    address,
    implicitAddress,
    accountIds,
    pinned: true
  })
}

export function createExtensionNearIdentityPinStore(): NearIdentityPinStore {
  return createNearIdentityPinStore({
    async get(key) {
      const stored = await chrome.storage.local.get(key)
      return Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : undefined
    },
    async set(key, value) {
      await chrome.storage.local.set({ [key]: value })
    }
  })
}

export function createNearIdentityPinStore(
  storage: NearIdentityPinStorage,
  lock: <T>(operation: () => Promise<T>) => Promise<T> = withMetadataLock
): NearIdentityPinStore {
  return {
    async read(scope) {
      const catalog = await readCatalog(storage)
      return catalog.find(record => sameScope(record, scope)) ?? null
    },
    async list() {
      return readCatalog(storage)
    },
    async delete(scope) {
      const parsed = {
        network: scope.network,
        walletId: parseOwnerId(scope.walletId, 'walletId'),
        accountId: parseOwnerId(scope.accountId, 'accountId')
      }
      await lock(async () => {
        const catalog = await readCatalog(storage)
        const next = catalog.filter(item => !sameScope(item, parsed))
        if (next.length === catalog.length) return
        await storage.set(NEAR_IDENTITY_PIN_STORAGE_KEY, {
          version: 1,
          pins: next
        })
      })
    },
    async write(record) {
      const parsed = parseNearIdentityPinRecord(record)
      await lock(async () => {
        const catalog = await readCatalog(storage)
        const next = catalog.filter(item => !sameScope(item, parsed))
        next.push(parsed)
        if (next.length > MAX_PINS) throw new Error('NEAR identity pin catalog is full')
        await storage.set(NEAR_IDENTITY_PIN_STORAGE_KEY, {
          version: 1,
          pins: next
        })
      })
    }
  }
}

function parseNearIdentityPinRecord(value: unknown): NearIdentityPinRecord {
  const record = readRecord(value)
  assertExactKeys(record, [
    'version',
    'network',
    'walletId',
    'accountId',
    'address',
    'implicitAddress',
    'accountIds',
    'pinned'
  ])
  if (record.version !== 1 || record.network !== 'mainnet' || record.pinned !== true) {
    throw new Error('NEAR identity pin is invalid')
  }
  if (!Array.isArray(record.accountIds)) throw new Error('NEAR identity pin is invalid')
  const pin = createNearIdentityPin({
    walletId: stringField(record.walletId),
    accountId: stringField(record.accountId),
    address: stringField(record.address),
    implicitAddress: record.implicitAddress === null ? null : stringField(record.implicitAddress)
  })
  if (
    record.accountIds.length !== pin.accountIds.length ||
    record.accountIds.some((accountId, index) => accountId !== pin.accountIds[index])
  ) {
    throw new Error('NEAR identity pin is invalid')
  }
  return pin
}

async function readCatalog(storage: NearIdentityPinStorage): Promise<NearIdentityPinRecord[]> {
  const stored = await storage.get(NEAR_IDENTITY_PIN_STORAGE_KEY)
  if (stored === undefined) return []
  const record = readRecord(stored)
  assertExactKeys(record, ['version', 'pins'])
  if (record.version !== 1 || !Array.isArray(record.pins) || record.pins.length > MAX_PINS) {
    throw new Error('NEAR identity pin catalog is invalid')
  }
  return record.pins.map(item => parseNearIdentityPinRecord(item))
}

function parseImplicitAddress(value: string | null): string | null {
  if (value === null) return null
  const accountId = parseNearAccountId(value, 'NEAR implicit account')
  if (!/^[0-9a-f]{64}$/.test(accountId)) throw new Error('NEAR implicit account is invalid')
  return accountId
}

function parseOwnerId(value: string, label: string): string {
  if (value.length === 0 || value.length > 512 || value.trim() !== value) {
    throw new Error(`NEAR identity pin ${label} is invalid`)
  }
  return value
}

function stringField(value: unknown): string {
  if (typeof value !== 'string') throw new Error('NEAR identity pin is invalid')
  return value
}

function sameScope(record: NearIdentityPinScope, scope: NearIdentityPinScope): boolean {
  return (
    record.network === scope.network &&
    record.walletId === scope.walletId &&
    record.accountId === scope.accountId
  )
}

function readRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('NEAR identity pin is invalid')
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('NEAR identity pin is invalid')
  }
  return value as Record<string, unknown>
}

function assertExactKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  const actual = Object.keys(value)
  if (
    actual.length !== keys.length ||
    keys.some(key => !Object.prototype.hasOwnProperty.call(value, key))
  ) {
    throw new Error('NEAR identity pin is invalid')
  }
}
