import {
  NEAR_ACCESS_KEY_LABELS_STORAGE_KEY,
  deleteNearAccessKeyLabelsForAccount,
  deleteNearAccessKeyLabelsForWallet,
  ensureNearAccessKeyOrdinals,
  nearAccessKeyLabelEntriesFor,
  normalizeNearAccessKeyLabel,
  parseNearAccessKeyLabelFile,
  pruneNearAccessKeyLabelFile,
  withNearAccessKeyCustomLabel,
  type NearAccessKeyLabelEntry,
  type NearAccessKeyLabelScope,
  type NearAccessKeyLabelStorage
} from '@/core/chains/near/access-keys/labels'

const NEAR_ACCESS_KEY_LABEL_LOCK = 'near-access-key-labels'

let writeQueue: Promise<void> = Promise.resolve()

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task, task)
  writeQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

function browserLabelStorage(): NearAccessKeyLabelStorage | null {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null
  const local = chrome.storage.local
  return {
    async get() {
      const stored = await local.get(NEAR_ACCESS_KEY_LABELS_STORAGE_KEY)
      return stored[NEAR_ACCESS_KEY_LABELS_STORAGE_KEY]
    },
    async set(value) {
      await local.set({ [NEAR_ACCESS_KEY_LABELS_STORAGE_KEY]: value })
    }
  }
}

async function withLabelLock<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return enqueue(task)
  return navigator.locks.request(NEAR_ACCESS_KEY_LABEL_LOCK, () => enqueue(task))
}

export function readNearAccessKeyLabels(
  scope: NearAccessKeyLabelScope,
  storage: NearAccessKeyLabelStorage | null = browserLabelStorage()
): Promise<Readonly<Record<string, NearAccessKeyLabelEntry>>> {
  if (!storage) return Promise.resolve({})
  return withLabelLock(async () => {
    const file = parseNearAccessKeyLabelFile(await storage.get())
    return nearAccessKeyLabelEntriesFor(file, scope)
  })
}

export function saveNearAccessKeyLabel(
  scope: NearAccessKeyLabelScope,
  publicKey: string,
  rawLabel: string,
  storage: NearAccessKeyLabelStorage | null = browserLabelStorage()
): Promise<Readonly<Record<string, NearAccessKeyLabelEntry>>> {
  if (!storage) return Promise.resolve({})
  return withLabelLock(async () => {
    const next = withNearAccessKeyCustomLabel(
      parseNearAccessKeyLabelFile(await storage.get()),
      scope,
      publicKey,
      normalizeNearAccessKeyLabel(rawLabel)
    )
    await storage.set(next)
    return nearAccessKeyLabelEntriesFor(next, scope)
  })
}

export function rememberNearAccessKeyOrdinals(
  scope: NearAccessKeyLabelScope,
  publicKeys: readonly string[],
  storage: NearAccessKeyLabelStorage | null = browserLabelStorage()
): Promise<void> {
  if (!storage) return Promise.resolve()
  return withLabelLock(async () => {
    const file = parseNearAccessKeyLabelFile(await storage.get())
    const next = ensureNearAccessKeyOrdinals(file, scope, publicKeys)
    if (next === file) return
    await storage.set(next)
  })
}

export function pruneStoredNearAccessKeyLabels(
  scope: NearAccessKeyLabelScope,
  livePublicKeys: readonly string[],
  storage: NearAccessKeyLabelStorage | null = browserLabelStorage()
): Promise<void> {
  if (!storage) return Promise.resolve()
  return withLabelLock(async () => {
    const file = parseNearAccessKeyLabelFile(await storage.get())
    const next = pruneNearAccessKeyLabelFile(file, scope, livePublicKeys)
    if (next === file) return
    await storage.set(next)
  })
}

export function deleteStoredNearAccessKeyLabelsForWallet(
  walletId: string,
  storage: NearAccessKeyLabelStorage | null = browserLabelStorage()
): Promise<void> {
  if (!storage) return Promise.resolve()
  return withLabelLock(async () => {
    const file = parseNearAccessKeyLabelFile(await storage.get())
    const next = deleteNearAccessKeyLabelsForWallet(file, walletId)
    if (next === file) return
    await storage.set(next)
  })
}

export function deleteStoredNearAccessKeyLabelsForAccount(
  walletId: string,
  accountId: string,
  storage: NearAccessKeyLabelStorage | null = browserLabelStorage()
): Promise<void> {
  if (!storage) return Promise.resolve()
  return withLabelLock(async () => {
    const file = parseNearAccessKeyLabelFile(await storage.get())
    const next = deleteNearAccessKeyLabelsForAccount(file, walletId, accountId)
    if (next === file) return
    await storage.set(next)
  })
}
