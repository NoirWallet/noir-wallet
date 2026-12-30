/**
 * nearFullAccessKeys.v1 lives in chrome.storage.local.
 * A record is unique by walletId, accountId, chainId, and publicKey.
 * A primary is unique by walletId, accountId, and chainId, and points at one stored public key.
 * Writes take the shared metadata lock.
 */
import { withMetadataLock } from '@/lib/wallet-metadata-storage'
import {
  assertExactKeys,
  parseNearAccessKeyOwner,
  parseNearAccessKeyPrimary,
  parseNearAccessKeyRecord,
  parseNearAccessKeyScope,
  readPlainRecord,
  type NearAccessKeyChainId,
  type NearAccessKeyPrimary,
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

export interface NearAccessKeyScopeView {
  readonly records: readonly NearAccessKeyRecord[]
  readonly primaryPublicKey: string | null
}

export interface NearAccessKeyCatalog {
  readonly records: readonly NearAccessKeyRecord[]
  readonly primaries: readonly NearAccessKeyPrimary[]
}

export interface NearAccessKeyStore {
  read(scope: NearAccessKeyScope): Promise<readonly NearAccessKeyRecord[]>
  readScope(scope: NearAccessKeyScope): Promise<NearAccessKeyScopeView>
  readAll(): Promise<NearAccessKeyCatalog>
  save(record: unknown): Promise<void>
  setPrimary(
    walletId: string,
    accountId: string,
    chainId: NearAccessKeyChainId,
    publicKey: string
  ): Promise<void>
  deleteRecord(
    walletId: string,
    accountId: string,
    chainId: NearAccessKeyChainId,
    publicKey: string
  ): Promise<void>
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
  readonly primaries: readonly NearAccessKeyPrimary[]
}

const EMPTY_CATALOG: Catalog = Object.freeze({
  records: Object.freeze([]),
  primaries: Object.freeze([])
})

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
      return (await this.readScope(scope)).records
    },
    async readScope(scope) {
      const parsed = parseNearAccessKeyScope(scope)
      const catalog = await readCatalog(storage)
      const primary = catalog.primaries.find(item => sameScope(item, parsed))
      return Object.freeze({
        records: Object.freeze(catalog.records.filter(record => sameScope(record, parsed))),
        primaryPublicKey: primary?.publicKey ?? null
      })
    },
    async readAll() {
      return readCatalog(storage)
    },
    async save(record) {
      const parsed = parseNearAccessKeyRecord(record)
      assertPersistableNearAccessKey(parsed)
      await lock(async () => {
        const catalog = await readCatalog(storage)
        await writeCatalog(storage, {
          records: upsertRecord(catalog.records, parsed),
          primaries: catalog.primaries
        })
      })
    },
    async setPrimary(walletId, accountId, chainId, publicKey) {
      const target = parseNearAccessKeyPrimary({ walletId, accountId, chainId, publicKey })
      await lock(async () => {
        const catalog = await readCatalog(storage)
        if (!catalog.records.some(record => sameRecord(record, target))) {
          throw new Error('NEAR access key primary does not match a record')
        }
        const current = catalog.primaries.find(item => sameScope(item, target))
        if (current?.publicKey === target.publicKey) return
        const primaries = catalog.primaries.filter(item => !sameScope(item, target))
        primaries.push(target)
        await writeCatalog(storage, {
          records: catalog.records,
          primaries: Object.freeze(primaries)
        })
      })
    },
    async deleteRecord(walletId, accountId, chainId, publicKey) {
      const target = parseNearAccessKeyPrimary({ walletId, accountId, chainId, publicKey })
      await lock(async () => {
        const catalog = await readCatalog(storage)
        const records = catalog.records.filter(record => !sameRecord(record, target))
        if (records.length === catalog.records.length) return
        const primaries = catalog.primaries.filter(
          item => !(sameScope(item, target) && item.publicKey === target.publicKey)
        )
        await writeCatalog(storage, {
          records: Object.freeze(records),
          primaries: Object.freeze(primaries)
        })
      })
    },
    async deleteForAccount(walletId, accountId) {
      const owner = parseNearAccessKeyOwner(walletId, accountId)
      await lock(() => removeAccount(storage, owner.walletId, owner.accountId))
    },
    async resolveSigner(walletId, accountId, chainId, wallet) {
      const scope = parseNearAccessKeyScope({ walletId, accountId, chainId })
      const catalog = await readCatalog(storage)
      return selectNearSigner(primaryRecord(catalog, scope), wallet)
    }
  }
}

export function deleteNearAccessKeysForAccount(walletId: string, accountId: string): Promise<void> {
  return createNearAccessKeyStore(chromeNearAccessKeyStorage).deleteForAccount(walletId, accountId)
}

export function readNearAccessKeyScope(
  walletId: string,
  accountId: string,
  chainId: NearAccessKeyChainId
): Promise<NearAccessKeyScopeView> {
  return createNearAccessKeyStore(chromeNearAccessKeyStorage).readScope({
    walletId,
    accountId,
    chainId
  })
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

async function removeAccount(
  storage: NearAccessKeyStoragePort,
  walletId: string,
  accountId: string
): Promise<void> {
  // Skip the uniqueness check so this delete can remove a duplicate record.
  const catalog = (await readStoredCatalog(storage)) ?? EMPTY_CATALOG
  const records = catalog.records.filter(
    record => record.walletId !== walletId || record.accountId !== accountId
  )
  const primaries = catalog.primaries.filter(
    primary => primary.walletId !== walletId || primary.accountId !== accountId
  )
  if (records.length === catalog.records.length && primaries.length === catalog.primaries.length) {
    return
  }
  const next: Catalog = Object.freeze({
    records: Object.freeze(records),
    primaries: Object.freeze(primaries)
  })
  assertCatalogInvariants(next)
  await writeCatalog(storage, next)
}

function upsertRecord(
  records: readonly NearAccessKeyRecord[],
  record: NearAccessKeyRecord
): readonly NearAccessKeyRecord[] {
  const next = records.slice()
  const index = next.findIndex(item => sameRecord(item, record))
  if (index >= 0) next[index] = record
  else next.push(record)
  if (next.length > MAX_RECORDS) throw new Error('NEAR access key catalog is full')
  return Object.freeze(next)
}

function primaryRecord(catalog: Catalog, scope: NearAccessKeyScope): NearAccessKeyRecord | null {
  const primary = catalog.primaries.find(item => sameScope(item, scope))
  if (!primary) return null
  const record = catalog.records.find(item => sameRecord(item, primary))
  if (!record) throw new Error('NEAR access key primary does not match a record')
  return record
}

function sameRecord(record: NearAccessKeyPrimary, target: NearAccessKeyPrimary): boolean {
  return sameScope(record, target) && record.publicKey === target.publicKey
}

function sameScope(
  record: { readonly walletId: string; readonly accountId: string; readonly chainId: string },
  scope: { readonly walletId: string; readonly accountId: string; readonly chainId: string }
): boolean {
  return (
    record.walletId === scope.walletId &&
    record.accountId === scope.accountId &&
    record.chainId === scope.chainId
  )
}

async function readCatalog(storage: NearAccessKeyStoragePort): Promise<Catalog> {
  const catalog = (await readStoredCatalog(storage)) ?? EMPTY_CATALOG
  assertCatalogInvariants(catalog)
  return catalog
}

async function readStoredCatalog(storage: NearAccessKeyStoragePort): Promise<Catalog | null> {
  const stored = await storage.get([NEAR_FULL_ACCESS_KEYS_STORAGE_KEY])
  const metadata = stored[NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]
  if (metadata === undefined) return null
  return parseCatalogEntries(metadata)
}

async function writeCatalog(storage: NearAccessKeyStoragePort, catalog: Catalog): Promise<void> {
  await storage.set({
    [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]: {
      version: METADATA_VERSION,
      records: catalog.records,
      primaries: catalog.primaries
    }
  })
}

function parseCatalogEntries(value: unknown): Catalog {
  const record = readPlainRecord(value, 'NEAR access key metadata')
  assertExactKeys(record, ['version', 'records', 'primaries'], 'NEAR access key metadata')
  if (record.version !== METADATA_VERSION) throw new Error('Unsupported NEAR access key metadata')
  if (!Array.isArray(record.records) || record.records.length > MAX_RECORDS) {
    throw new Error('NEAR access key records must be a bounded array')
  }
  if (!Array.isArray(record.primaries) || record.primaries.length > MAX_RECORDS) {
    throw new Error('NEAR access key primaries must be a bounded array')
  }
  return Object.freeze({
    records: Object.freeze(record.records.map(item => parseNearAccessKeyRecord(item))),
    primaries: Object.freeze(record.primaries.map(item => parseNearAccessKeyPrimary(item)))
  })
}

function assertCatalogInvariants(catalog: Catalog): void {
  for (let index = 0; index < catalog.records.length; index += 1) {
    const record = catalog.records[index]
    for (let earlier = 0; earlier < index; earlier += 1) {
      if (sameRecord(catalog.records[earlier], record)) {
        throw new Error('NEAR access key record is ambiguous')
      }
    }
  }
  for (let index = 0; index < catalog.primaries.length; index += 1) {
    const primary = catalog.primaries[index]
    for (let earlier = 0; earlier < index; earlier += 1) {
      if (sameScope(catalog.primaries[earlier], primary)) {
        throw new Error('NEAR access key primary is ambiguous')
      }
    }
    if (!catalog.records.some(record => sameRecord(record, primary))) {
      throw new Error('NEAR access key primary does not match a record')
    }
  }
}
