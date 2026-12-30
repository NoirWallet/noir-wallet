export const NEAR_ACCESS_KEY_LABELS_STORAGE_KEY = 'near_access_key_labels_v1'
export const NEAR_ACCESS_KEY_LABEL_MAX_LENGTH = 24
const NEAR_ACCESS_KEY_LABEL_LOCK = 'near-access-key-labels'

export interface NearAccessKeyLabelScope {
  readonly network: string
  readonly walletId: string
  readonly accountId: string
}

export interface NearAccessKeyLabelEntry {
  readonly ordinal?: number
  readonly custom?: string
}

export interface NearAccessKeyLabelAccount {
  readonly nextOrdinal: number
  readonly keys: Readonly<Record<string, NearAccessKeyLabelEntry>>
}

export interface NearAccessKeyLabelFile {
  readonly version: 2
  readonly accounts: Readonly<Record<string, NearAccessKeyLabelAccount>>
}

export interface NearAccessKeyLabelSortKey {
  readonly publicKey: string
  readonly primary: boolean
  readonly addedAt: number | null
  readonly onDevice: boolean
  readonly createdBlock: number | null
  readonly ordinal: number | null
}

export interface NearAccessKeyLabelStorage {
  get(): Promise<unknown>
  set(value: NearAccessKeyLabelFile): Promise<void>
}

const EMPTY_LABEL_FILE: NearAccessKeyLabelFile = { version: 2, accounts: {} }
const EMPTY_ACCOUNT: NearAccessKeyLabelAccount = { nextOrdinal: 1, keys: {} }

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

function isOrdinal(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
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

export function orderNearAccessKeyPublicKeys(
  keys: readonly NearAccessKeyLabelSortKey[]
): readonly string[] {
  const primary = keys.filter(key => key.primary).sort(compareNearAccessKeyOrder)
  const rest = keys.filter(key => !key.primary)
  const onDevice = rest.filter(key => key.onDevice).sort(compareNearAccessKeyOrder)
  const absent = rest.filter(key => !key.onDevice).sort(compareNearAccessKeyOrder)
  const seen = new Set<string>()
  const ordered: string[] = []
  for (const key of [...primary, ...onDevice, ...absent]) {
    if (!isSafeKey(key.publicKey) || seen.has(key.publicKey)) continue
    seen.add(key.publicKey)
    ordered.push(key.publicKey)
  }
  return ordered
}

function compareNearAccessKeyOrder(
  left: NearAccessKeyLabelSortKey,
  right: NearAccessKeyLabelSortKey
): number {
  if (left.ordinal !== null || right.ordinal !== null) {
    if (left.ordinal === null) return 1
    if (right.ordinal === null) return -1
    return left.ordinal - right.ordinal
  }
  const created = compareMissingLast(left.createdBlock, right.createdBlock)
  if (created !== 0) return created
  return compareMissingLast(left.addedAt, right.addedAt)
}

function compareMissingLast(left: number | null, right: number | null): number {
  if (left === null && right === null) return 0
  if (left === null) return 1
  if (right === null) return -1
  return left - right
}

export function visibleNearAccessKeyLabel(
  entry: NearAccessKeyLabelEntry | undefined,
  formatOrdinal: (ordinal: number) => string
): string {
  if (entry?.custom) return entry.custom
  if (entry?.ordinal !== undefined) return formatOrdinal(entry.ordinal)
  return ''
}

export function parseNearAccessKeyLabelFile(value: unknown): NearAccessKeyLabelFile {
  if (!isRecord(value) || !isRecord(value.accounts)) return EMPTY_LABEL_FILE
  if (value.version === 1) return migrateVersionOne(value.accounts)
  if (value.version !== 2) return EMPTY_LABEL_FILE
  return { version: 2, accounts: parseAccounts(value.accounts) }
}

export function nearAccessKeyLabelEntriesFor(
  file: NearAccessKeyLabelFile,
  scope: NearAccessKeyLabelScope
): Readonly<Record<string, NearAccessKeyLabelEntry>> {
  return file.accounts[nearAccessKeyLabelAccountKey(scope)]?.keys ?? {}
}

export function withNearAccessKeyCustomLabel(
  file: NearAccessKeyLabelFile,
  scope: NearAccessKeyLabelScope,
  publicKey: string,
  custom: string | null
): NearAccessKeyLabelFile {
  if (!isSafeKey(publicKey)) return file
  const accountKey = nearAccessKeyLabelAccountKey(scope)
  const current = file.accounts[accountKey] ?? EMPTY_ACCOUNT
  const keys = { ...current.keys }
  const existing = keys[publicKey]
  if (custom === null) {
    if (!existing) return file
    if (existing.ordinal === undefined) delete keys[publicKey]
    else keys[publicKey] = { ordinal: existing.ordinal }
  } else {
    keys[publicKey] =
      existing?.ordinal === undefined ? { custom } : { ordinal: existing.ordinal, custom }
  }
  return writeAccount(file, accountKey, { nextOrdinal: current.nextOrdinal, keys })
}

export function ensureNearAccessKeyOrdinals(
  file: NearAccessKeyLabelFile,
  scope: NearAccessKeyLabelScope,
  publicKeys: readonly string[]
): NearAccessKeyLabelFile {
  const accountKey = nearAccessKeyLabelAccountKey(scope)
  const current = file.accounts[accountKey] ?? EMPTY_ACCOUNT
  const keys = { ...current.keys }
  // A removed key keeps its number reserved, so the next key does not reuse it.
  let nextOrdinal = Math.max(current.nextOrdinal, highestOrdinal(keys) + 1)
  let changed = false
  const seen = new Set<string>()
  for (const publicKey of publicKeys) {
    if (!isSafeKey(publicKey) || seen.has(publicKey)) continue
    seen.add(publicKey)
    const existing = keys[publicKey]
    if (existing?.ordinal !== undefined) continue
    keys[publicKey] = existing?.custom
      ? { ordinal: nextOrdinal, custom: existing.custom }
      : { ordinal: nextOrdinal }
    nextOrdinal += 1
    changed = true
  }
  if (!changed) return file
  return writeAccount(file, accountKey, { nextOrdinal, keys })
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
  const keys: Record<string, NearAccessKeyLabelEntry> = {}
  let changed = false
  for (const [publicKey, entry] of Object.entries(current.keys)) {
    if (!live.has(publicKey)) {
      changed = true
      continue
    }
    keys[publicKey] = entry
  }
  if (!changed) return file
  return writeAccount(file, accountKey, { nextOrdinal: current.nextOrdinal, keys })
}

export function deleteNearAccessKeyLabelsForWallet(
  file: NearAccessKeyLabelFile,
  walletId: string
): NearAccessKeyLabelFile {
  return deleteAccounts(file, owner => owner.walletId === walletId)
}

export function deleteNearAccessKeyLabelsForAccount(
  file: NearAccessKeyLabelFile,
  walletId: string,
  accountId: string
): NearAccessKeyLabelFile {
  return deleteAccounts(file, owner => owner.walletId === walletId && owner.accountId === accountId)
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

function migrateVersionOne(accounts: Readonly<Record<string, unknown>>): NearAccessKeyLabelFile {
  const next: Record<string, NearAccessKeyLabelAccount> = {}
  for (const [accountKey, labels] of Object.entries(accounts)) {
    if (!isSafeKey(accountKey) || !isRecord(labels)) continue
    const keys: Record<string, NearAccessKeyLabelEntry> = {}
    for (const [publicKey, label] of Object.entries(labels)) {
      if (!isSafeKey(publicKey) || typeof label !== 'string') continue
      const custom = normalizeNearAccessKeyLabel(label)
      if (custom) keys[publicKey] = { custom }
    }
    if (Object.keys(keys).length > 0) next[accountKey] = { nextOrdinal: 1, keys }
  }
  return { version: 2, accounts: next }
}

function parseAccounts(
  accounts: Readonly<Record<string, unknown>>
): Readonly<Record<string, NearAccessKeyLabelAccount>> {
  const next: Record<string, NearAccessKeyLabelAccount> = {}
  for (const [accountKey, value] of Object.entries(accounts)) {
    if (!isSafeKey(accountKey) || !isRecord(value) || !isRecord(value.keys)) continue
    const keys: Record<string, NearAccessKeyLabelEntry> = {}
    for (const [publicKey, entry] of Object.entries(value.keys)) {
      if (!isSafeKey(publicKey)) continue
      const parsed = parseEntry(entry)
      if (parsed) keys[publicKey] = parsed
    }
    const nextOrdinal = isOrdinal(value.nextOrdinal) ? value.nextOrdinal : highestOrdinal(keys) + 1
    if (Object.keys(keys).length === 0 && nextOrdinal === 1) continue
    next[accountKey] = { nextOrdinal, keys }
  }
  return next
}

function parseEntry(value: unknown): NearAccessKeyLabelEntry | null {
  if (!isRecord(value)) return null
  const custom = typeof value.custom === 'string' ? normalizeNearAccessKeyLabel(value.custom) : null
  if (!isOrdinal(value.ordinal) && !custom) return null
  return {
    ...(isOrdinal(value.ordinal) ? { ordinal: value.ordinal } : {}),
    ...(custom ? { custom } : {})
  }
}

function highestOrdinal(keys: Readonly<Record<string, NearAccessKeyLabelEntry>>): number {
  let highest = 0
  for (const entry of Object.values(keys)) {
    if (entry.ordinal !== undefined && entry.ordinal > highest) highest = entry.ordinal
  }
  return highest
}

function writeAccount(
  file: NearAccessKeyLabelFile,
  accountKey: string,
  account: NearAccessKeyLabelAccount
): NearAccessKeyLabelFile {
  const accounts = { ...file.accounts }
  if (Object.keys(account.keys).length === 0 && account.nextOrdinal <= 1)
    delete accounts[accountKey]
  else accounts[accountKey] = account
  return { version: 2, accounts }
}

function deleteAccounts(
  file: NearAccessKeyLabelFile,
  match: (owner: {
    readonly network: string
    readonly walletId: string
    readonly accountId: string
  }) => boolean
): NearAccessKeyLabelFile {
  const accounts = { ...file.accounts }
  let changed = false
  for (const accountKey of Object.keys(accounts)) {
    const owner = readLabelOwner(accountKey)
    if (!owner || !match(owner)) continue
    delete accounts[accountKey]
    changed = true
  }
  if (!changed) return file
  return { version: 2, accounts }
}

function readLabelOwner(
  accountKey: string
): { readonly network: string; readonly walletId: string; readonly accountId: string } | null {
  const parts = accountKey.split('\u0000')
  if (parts.length !== 3) return null
  const [network, walletId, accountId] = parts
  if (!network || !walletId || !accountId) return null
  return { network, walletId, accountId }
}
