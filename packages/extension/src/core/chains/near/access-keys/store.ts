/**
 * nearFullAccessKeys.v1 lives in chrome.storage.local.
 * One record per walletId, accountId, and chainId. Writes take the shared metadata lock.
 */
import { withMetadataLock } from '@/lib/wallet-metadata-storage'
import {
  parseNearAccessKeyOwner,
  parseNearAccessKeyRecord,
  parseNearAccessKeyScope,
  readPlainRecord,
  type NearAccessKeyChainId,
  type NearAccessKeyRecord,
  type NearAccessKeyScope,
  type NearResolvedSigner,
  type NearWalletKey
} from './model'
import { assertPersistableNearAccessKey, selectNearSigner } from './policy'

export const NEAR_FULL_ACCESS_KEYS_STORAGE_KEY = 'nearFullAccessKeys.v1'

const METADATA_VERSION = 1
const MAX_RECORDS = 256

export interface NearAccessKeyStoragePort {
  get(keys: readonly string[]): Promise<Readonly<Record<string, unknown>>>
  set(values: Readonly<Record<string, unknown>>): Promise<void>
}

export interface NearAccessKeyStore {
  read(scope: NearAccessKeyScope): Promise<NearAccessKeyRecord | null>
  save(record: unknown): Promise<void>
  deleteForAccount(walletId: string, accountId: string): Promise<void>
  resolveSigner(
    walletId: string,
    accountId: string,
    chainId: NearAccessKeyChainId,
    wallet?: NearWalletKey
  ): Promise<NearResolvedSigner>
}

interface Catalog {
  readonly records: readonly NearAccessKeyRecord[]
}

const EMPTY_CATALOG: Catalog = Object.freeze({ records: Object.freeze([]) })

const chromeNearAccessKeyStorage: NearAccessKeyStoragePort = Object.freeze({
  async get(keys: readonly string[]): Promise<Readonly<Record<string, unknown>>> {
    const stored = await chrome.storage.local.get([...keys])
    const result: Record<string, unknown> = {}
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(stored, key)) result[key] = stored[key]
    }
    return result
  },
  async set(values: Readonly<Record<string, unknown>>): Promise<void> {
    await chrome.storage.local.set({ ...values })
  }
})

export function createNearAccessKeyStore(
  storage: NearAccessKeyStoragePort,
  lock: <T>(operation: () => Promise<T>) => Promise<T> = withMetadataLock
): NearAccessKeyStore {
  return {
    async read(scope) {
      return readRecord(storage, parseNearAccessKeyScope(scope))
    },
    async save(record) {
      const parsed = parseNearAccessKeyRecord(record)
      assertPersistableNearAccessKey(parsed)
      await lock(async () => {
        const catalog = await readCatalog(storage)
        await writeCatalog(storage, { records: upsert(catalog.records, parsed) })
      })
    },
    async deleteForAccount(walletId, accountId) {
      const owner = parseNearAccessKeyOwner(walletId, accountId)
      await lock(() => removeAccount(storage, owner.walletId, owner.accountId))
    },
    async resolveSigner(walletId, accountId, chainId, wallet) {
      const scope = parseNearAccessKeyScope({ walletId, accountId, chainId })
      const record = await readRecord(storage, scope)
      return selectNearSigner(record, wallet)
    }
  }
}

export function deleteNearAccessKeysForAccount(walletId: string, accountId: string): Promise<void> {
  return createNearAccessKeyStore(chromeNearAccessKeyStorage).deleteForAccount(walletId, accountId)
}

export function resolveNearSigner(
  walletId: string,
  accountId: string,
  chainId: NearAccessKeyChainId,
  wallet?: NearWalletKey
): Promise<NearResolvedSigner> {
  return createNearAccessKeyStore(chromeNearAccessKeyStorage).resolveSigner(
    walletId,
    accountId,
    chainId,
    wallet
  )
}

async function readRecord(
  storage: NearAccessKeyStoragePort,
  scope: NearAccessKeyScope
): Promise<NearAccessKeyRecord | null> {
  const catalog = await readCatalog(storage)
  return findRecord(catalog.records, scope)
}

async function removeAccount(
  storage: NearAccessKeyStoragePort,
  walletId: string,
  accountId: string
): Promise<void> {
  const catalog = await readCatalog(storage)
  const records = catalog.records.filter(
    record => record.walletId !== walletId || record.accountId !== accountId
  )
  if (records.length === catalog.records.length) return
  await writeCatalog(storage, { records: Object.freeze(records) })
}

function upsert(
  records: readonly NearAccessKeyRecord[],
  record: NearAccessKeyRecord
): readonly NearAccessKeyRecord[] {
  const next = records.filter(item => !sameScope(item, record))
  next.push(record)
  if (next.length > MAX_RECORDS) throw new Error('NEAR access key catalog is full')
  return Object.freeze(next)
}

function findRecord(
  records: readonly NearAccessKeyRecord[],
  scope: NearAccessKeyScope
): NearAccessKeyRecord | null {
  const matches = records.filter(record => sameScope(record, scope))
  if (matches.length > 1) throw new Error('NEAR access key record is ambiguous')
  return matches[0] ?? null
}

function sameScope(
  record: NearAccessKeyRecord,
  scope: { readonly walletId: string; readonly accountId: string; readonly chainId: string }
): boolean {
  return (
    record.walletId === scope.walletId &&
    record.accountId === scope.accountId &&
    record.chainId === scope.chainId
  )
}

async function readCatalog(storage: NearAccessKeyStoragePort): Promise<Catalog> {
  const stored = await storage.get([NEAR_FULL_ACCESS_KEYS_STORAGE_KEY])
  const metadata = stored[NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]
  if (metadata === undefined) return EMPTY_CATALOG
  return Object.freeze({ records: Object.freeze(parseRecords(metadata)) })
}

async function writeCatalog(storage: NearAccessKeyStoragePort, catalog: Catalog): Promise<void> {
  await storage.set({
    [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]: {
      version: METADATA_VERSION,
      records: catalog.records
    }
  })
}

function parseRecords(value: unknown): readonly NearAccessKeyRecord[] {
  const record = readPlainRecord(value, 'NEAR access key metadata')
  assertMetadataKeys(record)
  if (record.version !== METADATA_VERSION) throw new Error('Unsupported NEAR access key metadata')
  if (!Array.isArray(record.records) || record.records.length > MAX_RECORDS) {
    throw new Error('NEAR access key records must be a bounded array')
  }
  return record.records.map(item => parseNearAccessKeyRecord(item))
}

function assertMetadataKeys(value: Record<string, unknown>): void {
  const allowed = new Set(['version', 'records'])
  if (
    !['version', 'records'].every(key => Object.prototype.hasOwnProperty.call(value, key)) ||
    Object.keys(value).some(key => !allowed.has(key))
  ) {
    throw new Error('NEAR access key metadata has invalid fields')
  }
}
