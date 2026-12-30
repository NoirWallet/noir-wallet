import {
  CREDENTIAL_REPOSITORY_DATABASE,
  NEAR_ATTACHED_KEY_SLOT_STORE,
  openCredentialRepositoryDatabase
} from '@/infrastructure/persistence/repositories/indexed-db-credential-repository'
import {
  parseNearAttachedKeySlotRecord,
  readNearAttachedKeyListedSlot,
  type NearAttachedKeySlotRecord,
  type NearAttachedKeySlotStore
} from './slot'

export class IndexedDbNearAttachedKeySlotStore implements NearAttachedKeySlotStore {
  private readonly databaseName: string

  constructor(databaseName = CREDENTIAL_REPOSITORY_DATABASE.name) {
    if (!databaseName || databaseName.length > 256) {
      throw new Error('Invalid credential database name')
    }
    this.databaseName = databaseName
  }

  get(slotId: string): Promise<NearAttachedKeySlotRecord | null> {
    return this.read(
      store => store.get(slotId),
      value => (value === undefined ? null : parseNearAttachedKeySlotRecord(value))
    )
  }

  listAll(): Promise<readonly NearAttachedKeySlotRecord[]> {
    return this.read(
      store => store.getAll(),
      value => {
        if (!Array.isArray(value)) return Object.freeze([])
        return Object.freeze(
          value.flatMap(item => {
            const record = readNearAttachedKeyListedSlot(item)
            return record ? [record] : []
          })
        )
      }
    )
  }

  listByKeyDomain(keyDomainId: string): Promise<readonly NearAttachedKeySlotRecord[]> {
    return this.read(
      store => store.getAll(),
      value => {
        if (!Array.isArray(value)) return Object.freeze([])
        return Object.freeze(
          value.flatMap(item => {
            const record = readNearAttachedKeyListedSlot(item)
            return record?.keyDomainId === keyDomainId ? [record] : []
          })
        )
      }
    )
  }

  put(record: NearAttachedKeySlotRecord): Promise<void> {
    const parsed = parseNearAttachedKeySlotRecord(record)
    return this.write(store => {
      store.put(parsed)
    })
  }

  delete(slotId: string): Promise<void> {
    return this.write(store => {
      store.delete(slotId)
    })
  }

  deleteByScope(scope: {
    readonly keyDomainId: string
    readonly accountId?: string
  }): Promise<void> {
    return withDatabase(this.databaseName, 'readwrite', (store, done, fail) => {
      const request = store.getAll()
      request.onsuccess = () => {
        try {
          const values = request.result
          if (Array.isArray(values)) {
            for (const value of values) {
              if (!isRecord(value) || typeof value.slotId !== 'string') continue
              if (value.keyDomainId !== scope.keyDomainId) continue
              if (scope.accountId !== undefined && value.accountId !== scope.accountId) continue
              store.delete(value.slotId)
            }
          }
          done(undefined)
        } catch (error) {
          fail(error)
        }
      }
      request.onerror = () => fail(request.error ?? new Error('NEAR attached key delete failed'))
    })
  }

  private read<T>(
    requestFor: (store: IDBObjectStore) => IDBRequest,
    parse: (value: unknown) => T
  ): Promise<T> {
    return withDatabase(this.databaseName, 'readonly', (store, done, fail) => {
      const request = requestFor(store)
      request.onsuccess = () => {
        try {
          done(parse(request.result))
        } catch (error) {
          fail(error)
        }
      }
    })
  }

  private write(fill: (store: IDBObjectStore) => void): Promise<void> {
    return withDatabase(this.databaseName, 'readwrite', (store, done) => {
      fill(store)
      done(undefined)
    })
  }
}

export const indexedDbNearAttachedKeySlotStore = new IndexedDbNearAttachedKeySlotStore()

function withDatabase<T>(
  databaseName: string,
  mode: IDBTransactionMode,
  fill: (store: IDBObjectStore, done: (value: T) => void, fail: (error: unknown) => void) => void
): Promise<T> {
  return openCredentialRepositoryDatabase(databaseName).then(
    database =>
      new Promise<T>((resolve, reject) => {
        const results: T[] = []
        let failed = false
        const finish = (result: T) => {
          results[0] = result
        }
        const fail = (error: unknown) => {
          failed = true
          reject(error)
          transaction.abort()
        }
        const transaction = database.transaction(NEAR_ATTACHED_KEY_SLOT_STORE, mode)
        try {
          fill(transaction.objectStore(NEAR_ATTACHED_KEY_SLOT_STORE), finish, fail)
        } catch (error) {
          fail(error)
        }
        transaction.oncomplete = () => {
          database.close()
          if (failed) return
          if (results.length === 0) {
            reject(new Error('NEAR attached key store returned no result'))
            return
          }
          resolve(results[0])
        }
        transaction.onerror = () => {
          database.close()
          if (!failed) reject(transaction.error ?? new Error('NEAR attached key store failed'))
        }
        transaction.onabort = () => {
          database.close()
          if (!failed) reject(transaction.error ?? new Error('NEAR attached key store aborted'))
        }
      })
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
