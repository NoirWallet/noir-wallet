const DATABASE = 'noir-diagnostic-logs'
const ENTRIES = 'entries'
const METADATA = 'metadata'
const SALT_KEY = 'fingerprint_salt'

interface LegacyDiagnosticLogs {
  rows: unknown[]
  salt: unknown
  clear: () => Promise<void>
}

function openLegacyDatabase(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(undefined)
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE)
    let missing = false
    request.onupgradeneeded = () => {
      missing = true
      request.transaction?.abort()
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => {
      if (missing && request.error?.name === 'AbortError') resolve(undefined)
      else reject(request.error)
    }
  })
}

function readRequest<Value>(request: IDBRequest<Value>): Promise<Value> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function withLegacyDiagnosticLogs(
  migrate: (legacy?: LegacyDiagnosticLogs) => Promise<void>
): Promise<void> {
  const db = await openLegacyDatabase()
  if (!db) return migrate()
  try {
    const stores = [ENTRIES, METADATA].filter(store => db.objectStoreNames.contains(store))
    if (!stores.length) return await migrate()

    const transaction = db.transaction(stores)
    const [rows, salt] = await Promise.all([
      stores.includes(ENTRIES) ? readRequest(transaction.objectStore(ENTRIES).getAll()) : [],
      stores.includes(METADATA)
        ? readRequest(transaction.objectStore(METADATA).get(SALT_KEY))
        : undefined
    ])
    await migrate({
      rows,
      salt,
      clear: () =>
        new Promise<void>((resolve, reject) => {
          const cleanup = db.transaction(stores, 'readwrite')
          cleanup.oncomplete = () => resolve()
          cleanup.onabort = () => reject(cleanup.error)
          if (stores.includes(ENTRIES)) cleanup.objectStore(ENTRIES).clear()
          if (stores.includes(METADATA)) cleanup.objectStore(METADATA).delete(SALT_KEY)
        })
    })
  } finally {
    db.close()
  }
}
