export const NEAR_ACCESS_KEY_LABELS_STORAGE_KEY = 'near_access_key_labels_v1'
export const NEAR_ACCESS_KEY_LABEL_MAX_LENGTH = 24

export interface NearAccessKeyLabelScope {
  readonly network: string
  readonly walletId: string
  readonly accountId: string
}

export interface NearAccessKeyLabelFile {
  readonly version: 1
  readonly accounts: Readonly<Record<string, Readonly<Record<string, string>>>>
}

export interface NearAccessKeyLabelStorage {
  get(): Promise<unknown>
  set(value: NearAccessKeyLabelFile): Promise<void>
}

const EMPTY_LABEL_FILE: NearAccessKeyLabelFile = { version: 1, accounts: {} }

let writeQueue: Promise<void> = Promise.resolve()

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task, task)
  writeQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
}

export function normalizeNearAccessKeyLabel(value: string): string | null {
  const singleLine = value.replace(/[\r\n]+/g, ' ').trim()
  if (singleLine.length === 0) return null
  return singleLine.slice(0, NEAR_ACCESS_KEY_LABEL_MAX_LENGTH)
}

export async function rememberCreatedAccessKeyLabel(
  raw: string,
  save: (label: string) => Promise<void>
): Promise<boolean> {
  const label = normalizeNearAccessKeyLabel(raw)
  if (!label) return false
  await save(label)
  return true
}

export function nearAccessKeyLabelAccountKey(scope: NearAccessKeyLabelScope): string {
  return `${scope.network}\u0000${scope.walletId}\u0000${scope.accountId}`
}

export function parseNearAccessKeyLabelFile(value: unknown): NearAccessKeyLabelFile {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.accounts)) return EMPTY_LABEL_FILE
  const accounts: Record<string, Record<string, string>> = {}
  for (const [accountKey, labels] of Object.entries(value.accounts)) {
    if (!isSafeKey(accountKey) || !isRecord(labels)) continue
    const next: Record<string, string> = {}
    for (const [publicKey, label] of Object.entries(labels)) {
      if (!isSafeKey(publicKey) || typeof label !== 'string') continue
      const normalized = normalizeNearAccessKeyLabel(label)
      if (normalized) next[publicKey] = normalized
    }
    if (Object.keys(next).length > 0) accounts[accountKey] = next
  }
  return { version: 1, accounts }
}

export function nearAccessKeyLabelsFor(
  file: NearAccessKeyLabelFile,
  scope: NearAccessKeyLabelScope
): Readonly<Record<string, string>> {
  return file.accounts[nearAccessKeyLabelAccountKey(scope)] ?? {}
}

export function withNearAccessKeyLabel(
  file: NearAccessKeyLabelFile,
  scope: NearAccessKeyLabelScope,
  publicKey: string,
  label: string | null
): NearAccessKeyLabelFile {
  if (!isSafeKey(publicKey)) return file
  const accountKey = nearAccessKeyLabelAccountKey(scope)
  const current = { ...(file.accounts[accountKey] ?? {}) }
  if (label === null) delete current[publicKey]
  else current[publicKey] = label
  const accounts = { ...file.accounts }
  if (Object.keys(current).length === 0) delete accounts[accountKey]
  else accounts[accountKey] = current
  return { version: 1, accounts }
}

export function pruneNearAccessKeyLabelFile(
  file: NearAccessKeyLabelFile,
  scope: NearAccessKeyLabelScope,
  livePublicKeys: readonly string[]
): NearAccessKeyLabelFile {
  const accountKey = nearAccessKeyLabelAccountKey(scope)
  const current = file.accounts[accountKey]
  if (!current) return file
  const live = new Set(livePublicKeys)
  const next: Record<string, string> = {}
  let changed = false
  for (const [publicKey, label] of Object.entries(current)) {
    if (!live.has(publicKey)) {
      changed = true
      continue
    }
    next[publicKey] = label
  }
  if (!changed) return file
  const accounts = { ...file.accounts }
  if (Object.keys(next).length === 0) delete accounts[accountKey]
  else accounts[accountKey] = next
  return { version: 1, accounts }
}

function browserLabelStorage(): NearAccessKeyLabelStorage {
  return {
    async get() {
      const stored = await chrome.storage.local.get(NEAR_ACCESS_KEY_LABELS_STORAGE_KEY)
      return stored[NEAR_ACCESS_KEY_LABELS_STORAGE_KEY]
    },
    async set(value) {
      await chrome.storage.local.set({ [NEAR_ACCESS_KEY_LABELS_STORAGE_KEY]: value })
    }
  }
}

export function readNearAccessKeyLabels(
  scope: NearAccessKeyLabelScope,
  storage: NearAccessKeyLabelStorage = browserLabelStorage()
): Promise<Readonly<Record<string, string>>> {
  return enqueue(async () => {
    const file = parseNearAccessKeyLabelFile(await storage.get())
    return nearAccessKeyLabelsFor(file, scope)
  })
}

export function saveNearAccessKeyLabel(
  scope: NearAccessKeyLabelScope,
  publicKey: string,
  rawLabel: string,
  storage: NearAccessKeyLabelStorage = browserLabelStorage()
): Promise<Readonly<Record<string, string>>> {
  return enqueue(async () => {
    const next = withNearAccessKeyLabel(
      parseNearAccessKeyLabelFile(await storage.get()),
      scope,
      publicKey,
      normalizeNearAccessKeyLabel(rawLabel)
    )
    await storage.set(next)
    return nearAccessKeyLabelsFor(next, scope)
  })
}

export function pruneStoredNearAccessKeyLabels(
  scope: NearAccessKeyLabelScope,
  livePublicKeys: readonly string[],
  storage: NearAccessKeyLabelStorage = browserLabelStorage()
): Promise<void> {
  return enqueue(async () => {
    const file = parseNearAccessKeyLabelFile(await storage.get())
    const next = pruneNearAccessKeyLabelFile(file, scope, livePublicKeys)
    if (next === file) return
    await storage.set(next)
  })
}
