import { wordlist } from '@scure/bip39/wordlists/english'
import { isDevelopmentBuild } from '@/config/build-channel'
import { SerialTaskQueue, withTimeout } from './async-utils'
import { withLegacyDiagnosticLogs } from './diagnostic-log-migration'
import type { Network } from '@/types'

const debugLogsEnabled = typeof __DEBUG_LOGS__ !== 'boolean' || __DEBUG_LOGS__

const developmentConsoleErrors = isDevelopmentBuild()

export function developmentErrorArgs(error: unknown): unknown[] {
  return developmentConsoleErrors && error !== undefined ? [error] : []
}

export function logDevelopmentError(message: string, error: unknown): void {
  if (developmentConsoleErrors) console.error(message, error)
}

export function formatWalletLogPrefix(walletLabel: string, accountId?: string): string {
  return accountId ? `[${walletLabel}:${accountId.slice(-4)}]` : `[${walletLabel}]`
}

export function formatLogError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error'
}

let nextRequestSequence = 0

export function createDebugRequestId(scope: string): string {
  nextRequestSequence += 1
  return `${scope}-${nextRequestSequence}`
}

export function traceDebugStage<T>(
  requestId: string | undefined,
  stage: string,
  operation: () => Promise<T>
): Promise<T> {
  if (!debugLogsEnabled || !requestId) return operation()

  const startedAt = performance.now()
  return operation().then(
    result => {
      console.log(
        `[Timing] ${requestId} ${stage} ok ${Math.round(performance.now() - startedAt)}ms`
      )
      return result
    },
    error => {
      const category = error instanceof Error ? error.name : 'UnknownError'
      console.log(
        `[Timing] ${requestId} ${stage} ${category} ${Math.round(performance.now() - startedAt)}ms`
      )
      throw error
    }
  )
}

export function logDebugTiming(
  requestId: string | undefined,
  stage: string,
  startedAt: number
): void {
  if (!debugLogsEnabled || !requestId) return
  logDebugDuration(requestId, stage, performance.now() - startedAt)
}

export function logDebugDuration(requestId: string, stage: string, durationMs: number): void {
  if (!debugLogsEnabled) return
  console.log(`[Timing] ${requestId} ${stage} ${Math.round(durationMs)}ms`)
}

const MAX_DEPTH = 4
const recoveryWords = new Set(wordlist)
const nativeStackGetter = Object.getOwnPropertyDescriptor(new Error(), 'stack')?.get
const nativeDomExceptionGetters = new Map(
  ['name', 'message', 'code'].map(key => [
    key,
    typeof DOMException === 'undefined'
      ? undefined
      : Object.getOwnPropertyDescriptor(DOMException.prototype, key)?.get
  ])
)

export const DIAGNOSTIC_LOG_MAX_ENTRIES = 5_000
export const DIAGNOSTIC_LOG_MAX_ENTRY_BYTES = 2 * 1024

export function isDiagnosticContextId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|context-\d+)$/.test(value)
  )
}

export function getDiagnosticErrorDetails(error: unknown): unknown {
  return projectError(error, new WeakSet(), 0)
}

function projectError(error: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (error === null || error === undefined) return error
  if (typeof error !== 'object') {
    return typeof error === 'string' || typeof error === 'number' || typeof error === 'boolean'
      ? error
      : '[Non-standard error]'
  }
  if (seen.has(error)) return '[Circular error]'
  if (depth >= MAX_DEPTH) return '[Error cause truncated]'
  seen.add(error)

  try {
    const fields: Record<string, unknown> = {}
    for (const key of [
      'name',
      '_tag',
      'message',
      'code',
      'errorCode',
      'status',
      'statusCode',
      'type',
      'retryable',
      'details',
      'stack',
      'cause',
      'originalError',
      'err'
    ]) {
      let owner: object | null = error
      let descriptor: PropertyDescriptor | undefined
      for (let level = 0; owner && level < MAX_DEPTH; level += 1) {
        descriptor = Object.getOwnPropertyDescriptor(owner, key)
        if (descriptor) break
        owner = Object.getPrototypeOf(owner)
      }
      if (!descriptor) continue
      let value: unknown
      if ('value' in descriptor) {
        value = descriptor.value
      } else if (
        key === 'stack' &&
        error instanceof Error &&
        nativeStackGetter &&
        descriptor.get === nativeStackGetter
      ) {
        // V8 exposes its lazy native stack through a shared accessor. Custom
        // accessors stay excluded, just like other error payload properties.
        value = nativeStackGetter.call(error)
      } else if (
        typeof DOMException !== 'undefined' &&
        error instanceof DOMException &&
        descriptor.get &&
        descriptor.get === nativeDomExceptionGetters.get(key)
      ) {
        // Browser transport failures use native prototype accessors. Only call
        // the captured intrinsic; user-defined getters remain excluded.
        value = descriptor.get.call(error)
      } else {
        continue
      }
      if (key === 'cause' || key === 'originalError' || key === 'err') {
        fields[key] = projectError(value, seen, depth + 1)
      } else if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        fields[key] = value
      }
    }
    return Object.keys(fields).length ? fields : '[Non-standard error without diagnostic fields]'
  } catch {
    return '[Unserializable error]'
  } finally {
    seen.delete(error)
  }
}

function redactRecoveryPhrases(value: string): string {
  const ranges: Array<{ start: number; end: number }> = []
  let start = 0
  let end = 0
  let count = 0
  const finish = () => {
    if (count >= 12) ranges.push({ start, end })
    count = 0
  }
  for (const match of value.matchAll(/\b[a-z]+\b/gi)) {
    const index = match.index ?? 0
    if (!recoveryWords.has(match[0].toLowerCase())) {
      finish()
      continue
    }
    if (count && !/^\s+$/.test(value.slice(end, index))) finish()
    if (!count) start = index
    end = index + match[0].length
    count += 1
  }
  finish()
  let result = ''
  let cursor = 0
  for (const range of ranges) {
    result += value.slice(cursor, range.start) + '[Recovery phrase redacted]'
    cursor = range.end
  }
  return result + value.slice(cursor)
}

type DiagnosticLogLevel = 'debug' | 'info' | 'warn' | 'error'
type DiagnosticLogSource = 'background' | 'popup' | 'offscreen' | 'worker'

interface DiagnosticLogDraft {
  source: DiagnosticLogSource
  level: DiagnosticLogLevel
  message: string
  timestamp: number
  sequence: number
  contextId?: string
}

const encoder = new TextEncoder()
const SECRET_KEY =
  /mnemonic|seed|password|passphrase|private.?key|spending.?key|viewing.?key|ufvk|ciphertext|key.?material|secret|credential|signature|memo|token|auth/i
const PRIVATE_KEY = /amount|balance|value|fee|price|usd|^bonsai$/i
const IDENTIFIER_KEY =
  /address|wallet.?id|account.?id|transaction.?id|tx.?hash|txid|request.?id|origin|domain|hostname|endpoint/i

function utf8Length(value: string): number {
  return encoder.encode(value).byteLength
}

function truncateDiagnosticText(value: string, maxBytes: number): string {
  if (utf8Length(value) <= maxBytes) return value
  const suffix = '...[Truncated]'
  const bytes = encoder.encode(value)
  let end = Math.max(0, maxBytes - utf8Length(suffix))
  let prefix = new TextDecoder().decode(bytes.slice(0, end))
  while (utf8Length(prefix) > maxBytes - utf8Length(suffix)) {
    end -= 1
    prefix = new TextDecoder().decode(bytes.slice(0, end))
  }
  return `${prefix}${suffix}`
}

function redactText(input: string): string {
  input = redactRecoveryPhrases(input)
  const redacted = input
    .replace(
      /["']?\b(seed(?:\s*phrase)?|mnemonic)\b["']?\s*[:=]\s*["']?((?:[a-z]{2,}\s+){11,23}[a-z]{2,})["']?/gi,
      '$1=[Recovery phrase redacted]'
    )
    .replace(
      /["']?\b(seed(?:\s*phrase)?|mnemonic|password|passphrase|private[\s_-]*key|spending[\s_-]*key|viewing[\s_-]*key|ufvk|ciphertext|key[\s_-]*material|credential|signature|memo|auth(?:orization)?[\s_-]*token|access[\s_-]*token|refresh[\s_-]*token)\b["']?\s*[:=]\s*(?:(\[Recovery phrase redacted\])|\[Redacted\]|"[^"]*"|'[^']*'|[^\s,;)}\]]+)/gi,
      (_match, key, recoveryPlaceholder) => `${key}=${recoveryPlaceholder ?? '[Redacted]'}`
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [Redacted]')
    .replace(/\buview(?:test)?1[a-z0-9]+\b/gi, '[Viewing key redacted]')
    .replace(
      /["']?\b(amount|balance|fee|price|value|usd(?:\s*value)?|transparent|shielded|bonsai|sapling|orchard|ironwood|unshielded|spendable|available|pending|total)(?:\s+balance)?\b["']?\s*[:=]\s*["']?-?\d+(?:\.\d+)?/gi,
      '$1=[Redacted]'
    )
    .replace(
      /["']?\b(address|walletId|accountId|transactionId|txHash|txid|requestId|origin|domain|hostname|endpoint)\b["']?\s*[:=]\s*(?:\[Redacted identifier\]|"[^"]*"|'[^']*'|[^\s,;)}\]]+)/gi,
      '$1=[Redacted identifier]'
    )
    .replace(/-?\d+(?:\.\d+)?\s*(?:ZEC|zatoshis?|USD)\b/gi, '[Redacted amount]')
    .replace(/\b(?:https?|wss?):\/\/[^\s)\]}>,]+/gi, '[URL]')
    .replace(
      /\b(?:(?:[tz]?u|tex)(?:test)?1|zs1|ztestsapling1|t1|t2|t3|tm)[a-z0-9]{28,}\b/gi,
      '[Redacted address]'
    )
    .replace(/\b(?:bc1|tb1|bcrt1)[a-z0-9]{25,90}\b/gi, '[Redacted address]')
    .replace(/\b[13][a-km-zA-HJ-NP-Z1-9]{25,34}\b/g, '[Redacted address]')
    .replace(/\b0x[0-9a-fA-F]{40,}\b/g, '[Redacted identifier]')
    .replace(/\bml-dsa-65(?:-hash)?:[1-9A-HJ-NP-Za-km-z]+\b/g, '[Redacted identifier]')
    .replace(/\b[a-z0-9]+(?:[._-][a-z0-9]+)*\.(?:near|testnet)\b/gi, '[Redacted address]')
    .replace(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g, '[Redacted address]')
    .replace(/\b[0-9a-fA-F]{64}\b/g, '[Redacted identifier]')
    .replace(
      /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g,
      '[Redacted identifier]'
    )
  return /^(?:[a-z]{2,}\s+){11,23}[a-z]{2,}$/i.test(redacted.trim())
    ? '[Recovery phrase redacted]'
    : redacted
}

function serialize(value: unknown, depth = 0, key = ''): unknown {
  if (SECRET_KEY.test(key) || PRIVATE_KEY.test(key)) return '[Redacted]'
  if (IDENTIFIER_KEY.test(key)) return '[Redacted identifier]'
  if (depth >= 4) return '[MaxDepth]'
  if (typeof value === 'string') return redactText(value)
  if (typeof value === 'number') return PRIVATE_KEY.test(key) ? '[Redacted]' : value
  if (typeof value === 'bigint') return '[Redacted]'
  if (typeof value === 'boolean' || value === null) return value
  if (value instanceof Error) return serialize(getDiagnosticErrorDetails(value), depth, key)
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? '[Invalid Date]' : value.toISOString()
  if (typeof URL !== 'undefined' && value instanceof URL) return '[Redacted URL]'
  if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer)
    return `[ArrayBuffer:${value.byteLength} bytes]`
  if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(value))
    return `[${Object.prototype.toString.call(value).slice(8, -1)}:${value.byteLength} bytes]`
  if (typeof Blob !== 'undefined' && value instanceof Blob) return `[Blob:${value.size} bytes]`
  if (Array.isArray(value)) return value.slice(0, 50).map(item => serialize(item, depth + 1))
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {}
    let descriptors: PropertyDescriptorMap
    try {
      descriptors = Object.getOwnPropertyDescriptors(value)
    } catch {
      return '[Unserializable]'
    }
    for (const property of Object.keys(descriptors).sort().slice(0, 30)) {
      const descriptor = descriptors[property]
      if (!descriptor?.enumerable) continue
      result[property] =
        'value' in descriptor
          ? serialize(descriptor.value, depth + 1, property)
          : '[Unserializable]'
    }
    return result
  }
  return value === undefined ? '[Undefined]' : String(value)
}

export function serializeDiagnosticArgs(args: unknown[]): string {
  const message = args
    .map(value => {
      const safe = serialize(value)
      return typeof safe === 'string' ? safe : JSON.stringify(safe)
    })
    .join(' ')
  return truncateDiagnosticText(message, DIAGNOSTIC_LOG_MAX_ENTRY_BYTES)
}

export function sanitizeDiagnosticMessage(message: string): string {
  return truncateDiagnosticText(redactText(message), DIAGNOSTIC_LOG_MAX_ENTRY_BYTES)
}

function parseDiagnosticLogDraft(value: unknown): DiagnosticLogDraft | null {
  if (!value || typeof value !== 'object') return null
  const draft = value as Partial<DiagnosticLogDraft>
  if (
    !['background', 'popup', 'offscreen', 'worker'].includes(draft.source ?? '') ||
    !['debug', 'info', 'warn', 'error'].includes(draft.level ?? '') ||
    typeof draft.message !== 'string' ||
    !Number.isFinite(draft.timestamp) ||
    (draft.contextId !== undefined && !isDiagnosticContextId(draft.contextId)) ||
    !Number.isSafeInteger(draft.sequence) ||
    (draft.sequence ?? -1) < 0
  )
    return null
  return {
    source: draft.source as DiagnosticLogSource,
    level: draft.level as DiagnosticLogLevel,
    message: draft.message,
    timestamp: draft.timestamp as number,
    sequence: draft.sequence as number,
    ...(draft.contextId ? { contextId: draft.contextId } : {})
  }
}

const DIRECTORY_NAME = 'noir-diagnostics-v1'
const SALT_FILE = 'fingerprint-salt'
const MIGRATION_FILE = 'indexeddb-migration.jsonl'
const SEGMENT_SIZE = 100
const SEGMENT_COUNT = DIAGNOSTIC_LOG_MAX_ENTRIES / SEGMENT_SIZE
const WRITE_BATCH_DELAY_MS = 20
const DIAGNOSTIC_EXPORT_TIMEOUT_MS = 15_000

interface DiagnosticLogEntry extends DiagnosticLogDraft {
  id: number
}

interface DiagnosticLogScope {
  walletId?: string
  accountId?: string
}

interface PendingEntry {
  draft: DiagnosticLogDraft
  scope?: DiagnosticLogScope
  resolve: () => void
  reject: (error: unknown) => void
}

const writeQueue = new SerialTaskQueue()
let pendingEntries: PendingEntry[] = []
let writeTimer: ReturnType<typeof setTimeout> | undefined
let nextId: number | undefined
let saltPromise: Promise<string> | undefined
let migrationComplete = false

async function openDiagnosticDirectory(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(DIRECTORY_NAME, { create: true })
}

async function readFile(directory: FileSystemDirectoryHandle, name: string): Promise<string> {
  try {
    const handle = await directory.getFileHandle(name)
    return await (await handle.getFile()).text()
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return ''
    throw error
  }
}

async function writeFile(
  directory: FileSystemDirectoryHandle,
  name: string,
  text: string
): Promise<void> {
  const handle = await directory.getFileHandle(name, { create: true })
  const writer = await handle.createWritable()
  try {
    await writer.write(text)
    await writer.close()
  } catch (error) {
    await writer.abort().catch(() => {})
    throw error
  }
}

function segmentIndex(id: number): number {
  return Math.floor(id / SEGMENT_SIZE) % SEGMENT_COUNT
}

function segmentFilename(index: number): string {
  return `entries-${index}.jsonl`
}

function parseEntry(value: unknown): DiagnosticLogEntry | null {
  const draft = parseDiagnosticLogDraft(value)
  if (!draft || draft.timestamp <= 0 || draft.timestamp > 8.64e15) return null
  const { id } = value as { id?: unknown }
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) return null
  return { ...draft, id }
}

function parseRecord(line: string): DiagnosticLogEntry | null {
  try {
    return parseEntry(JSON.parse(line))
  } catch {
    return null
  }
}

async function readSegment(
  directory: FileSystemDirectoryHandle,
  index: number
): Promise<Map<number, DiagnosticLogEntry>> {
  const text = await readFile(directory, segmentFilename(index))
  const slots = new Map<number, DiagnosticLogEntry>()
  for (const line of text.trimEnd().split('\n')) {
    if (!line) continue
    const entry = parseRecord(line)
    if (!entry || segmentIndex(entry.id) !== index) continue
    const slot = entry.id % SEGMENT_SIZE
    if (entry.id > (slots.get(slot)?.id ?? -1)) slots.set(slot, entry)
  }
  return slots
}

async function readEntries(directory: FileSystemDirectoryHandle): Promise<DiagnosticLogEntry[]> {
  const segments = await Promise.all(
    Array.from({ length: SEGMENT_COUNT }, (_, index) => readSegment(directory, index))
  )
  return segments.flatMap(slots => [...slots.values()])
}

function getNextId(entries: DiagnosticLogEntry[]): number {
  return entries.reduce((next, entry) => Math.max(next, entry.id + 1), 0)
}

function retainedEntries(entries: DiagnosticLogEntry[]): DiagnosticLogEntry[] {
  const oldestId = getNextId(entries) - DIAGNOSTIC_LOG_MAX_ENTRIES
  return entries
    .filter(entry => entry.id >= oldestId)
    .sort((left, right) => left.timestamp - right.timestamp || left.id - right.id)
}

function serializeEntries(entries: Iterable<DiagnosticLogEntry>): string {
  return `${Array.from(entries, entry => JSON.stringify(entry)).join('\n')}\n`
}

function sanitizeStoredEntry(entry: DiagnosticLogEntry): DiagnosticLogEntry {
  return { ...entry, message: sanitizeDiagnosticMessage(entry.message) }
}

function mergeLegacyEntries(
  legacy: DiagnosticLogEntry[],
  existing: DiagnosticLogEntry[]
): DiagnosticLogEntry[] {
  const identity = ({ id: _id, ...draft }: DiagnosticLogEntry): string => JSON.stringify(draft)
  const retained = existing.map(sanitizeStoredEntry)
  const copies = new Map<string, number>()
  for (const entry of retained) {
    const key = identity(entry)
    copies.set(key, (copies.get(key) ?? 0) + 1)
  }
  for (const entry of legacy.map(sanitizeStoredEntry)) {
    const key = identity(entry)
    const count = copies.get(key) ?? 0
    if (count) copies.set(key, count - 1)
    else retained.push(entry)
  }
  return retained
    .sort((left, right) => left.timestamp - right.timestamp || left.id - right.id)
    .slice(-DIAGNOSTIC_LOG_MAX_ENTRIES)
    .map((entry, id) => ({ ...entry, id }))
}

async function removeFile(directory: FileSystemDirectoryHandle, name: string): Promise<void> {
  try {
    await directory.removeEntry(name)
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
  }
}

function isFingerprintSalt(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 16
}

async function migrateDiagnosticStorage(directory: FileSystemDirectoryHandle): Promise<void> {
  if (migrationComplete) return
  await withLegacyDiagnosticLogs(async legacy => {
    if (isFingerprintSalt(legacy?.salt)) {
      const { salt } = legacy
      await navigator.locks.request(`${DIRECTORY_NAME}:${SALT_FILE}`, async () => {
        if ((await readFile(directory, SALT_FILE)) !== salt) {
          await writeFile(directory, SALT_FILE, salt)
        }
      })
    }

    const checkpoint = await readFile(directory, MIGRATION_FILE)
    let entries: DiagnosticLogEntry[] = []
    if (checkpoint) {
      const records = checkpoint.trimEnd().split('\n').map(parseRecord)
      if (
        records.length > DIAGNOSTIC_LOG_MAX_ENTRIES ||
        !records.every((entry, id): entry is DiagnosticLogEntry => entry?.id === id)
      ) {
        throw new Error('Invalid diagnostic migration checkpoint')
      }
      entries = records.map(sanitizeStoredEntry)
    } else if (legacy?.rows.length) {
      const rows = legacy.rows.map(parseEntry).filter(entry => entry !== null)
      if (rows.length) {
        entries = mergeLegacyEntries(rows, retainedEntries(await readEntries(directory)))
        await writeFile(directory, MIGRATION_FILE, serializeEntries(entries))
      }
    }

    if (entries.length) {
      for (let index = 0; index < SEGMENT_COUNT; index++) {
        const start = index * SEGMENT_SIZE
        const name = segmentFilename(index)
        if (start < entries.length) {
          await writeFile(
            directory,
            name,
            serializeEntries(entries.slice(start, start + SEGMENT_SIZE))
          )
        } else {
          await removeFile(directory, name)
        }
      }
    }

    if (legacy && (legacy.rows.length || legacy.salt !== undefined)) await legacy.clear()
    await removeFile(directory, MIGRATION_FILE)
  })
  migrationComplete = true
}

async function readOrCreateSalt(): Promise<string> {
  return navigator.locks.request(`${DIRECTORY_NAME}:${SALT_FILE}`, async () => {
    const directory = await openDiagnosticDirectory()
    const existing = await readFile(directory, SALT_FILE)
    if (isFingerprintSalt(existing)) return existing
    const salt = crypto.randomUUID()
    await writeFile(directory, SALT_FILE, salt)
    return salt
  })
}

async function formatDiagnosticContext(walletId?: string, accountId?: string): Promise<string> {
  if (!walletId && !accountId) return ''
  try {
    saltPromise ??= readOrCreateSalt().catch(error => {
      saltPromise = undefined
      throw error
    })
    const salt = await saltPromise
    const labels = await Promise.all(
      [
        ['wallet', walletId],
        ['account', accountId]
      ].map(async ([kind, id]) => {
        if (!id) return ''
        const digest = await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(`${salt}:${id}`)
        )
        const fingerprint = Array.from(new Uint8Array(digest).slice(0, 6), byte =>
          byte.toString(16).padStart(2, '0')
        ).join('')
        return `[${kind}:${fingerprint}]`
      })
    )
    return labels.filter(Boolean).join(' ')
  } catch {
    return ''
  }
}

async function sendDiagnosticLog(
  entry: DiagnosticLogDraft,
  scope?: DiagnosticLogScope
): Promise<void> {
  await chrome.runtime.sendMessage({ type: 'APPEND_DIAGNOSTIC_LOG', entry, ...scope })
}

async function writeBatch(batch: PendingEntry[]): Promise<void> {
  const directory = await openDiagnosticDirectory()
  await migrateDiagnosticStorage(directory)
  let id = (nextId ??= getNextId(await readEntries(directory)))
  for (let offset = 0; offset < batch.length; ) {
    const index = segmentIndex(id)
    const slots = await readSegment(directory, index)
    const group = batch.slice(offset, offset + SEGMENT_SIZE - (id % SEGMENT_SIZE))
    const entries = await Promise.all(
      group.map(async ({ draft, scope }, position): Promise<DiagnosticLogEntry> => {
        const context = await formatDiagnosticContext(scope?.walletId, scope?.accountId)
        return {
          ...draft,
          id: id + position,
          message: sanitizeDiagnosticMessage([draft.message, context].filter(Boolean).join(' '))
        }
      })
    )
    for (const entry of entries) slots.set(entry.id % SEGMENT_SIZE, entry)
    await writeFile(directory, segmentFilename(index), serializeEntries(slots.values()))
    id += group.length
    nextId = id
    offset += group.length
    for (const entry of group) entry.resolve()
  }
}

function flushPendingEntries(): void {
  clearTimeout(writeTimer)
  writeTimer = undefined
  if (pendingEntries.length === 0) return
  const batch = pendingEntries
  pendingEntries = []
  void writeQueue.run(async () => {
    try {
      await writeBatch(batch)
    } catch (error) {
      nextId = undefined
      for (const entry of batch) entry.reject(error)
    }
  })
}

export function appendDiagnosticLog(
  draft: DiagnosticLogDraft,
  scope?: DiagnosticLogScope
): Promise<void> {
  const now = Date.now()
  const { timestamp } = draft
  const entry = {
    ...draft,
    timestamp:
      !Number.isFinite(timestamp) || timestamp > now + 300_000 || timestamp <= 0 ? now : timestamp
  }
  return new Promise((resolve, reject) => {
    pendingEntries.push({ draft: entry, scope, resolve, reject })
    writeTimer ??= setTimeout(flushPendingEntries, WRITE_BATCH_DELAY_MS)
  })
}

function exportDiagnosticLogs(
  network: Network
): Promise<{ text: string; filename: string; count: number }> {
  flushPendingEntries()
  return writeQueue.run(async () => {
    const directory = await openDiagnosticDirectory()
    await migrateDiagnosticStorage(directory)
    const retained = retainedEntries(await readEntries(directory))
    const exportedAt = new Date()
    const lines = [
      'Noir Wallet Diagnostics',
      `Version: ${chrome.runtime.getManifest().version}`,
      `Network: ${network}`,
      `Exported at: ${exportedAt.toISOString()}`,
      `Entries: ${retained.length}`,
      '',
      ...retained.map(
        entry =>
          `[${new Date(entry.timestamp).toISOString()}] [${entry.source}] [${entry.level.toUpperCase()}]${entry.contextId ? ` [${entry.contextId}:${entry.sequence}]` : ''} ${sanitizeDiagnosticMessage(entry.message)}`
      )
    ]
    const stamp = exportedAt
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}Z$/, 'Z')
    return {
      text: `${lines.join('\n')}\n`,
      filename: `noir-wallet-diagnostics-${stamp}.txt`,
      count: retained.length
    }
  })
}

const isServiceWorker =
  typeof self !== 'undefined' &&
  'ServiceWorkerGlobalScope' in self &&
  self instanceof (self as any).ServiceWorkerGlobalScope
const diagnosticContextId =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `context-${Date.now()}`
const diagnosticSource: DiagnosticLogSource = isServiceWorker
  ? 'background'
  : typeof location !== 'undefined' && location.pathname.includes('/offscreen/')
    ? 'offscreen'
    : 'popup'
interface WalletLogMetadata {
  readonly id: string
  readonly name: string
  readonly accounts: ReadonlyArray<{ readonly id: string }>
}

class WalletLogger {
  private accountWalletCache = new Map<string, string>()
  private walletNameCache = new Map<string, string>()
  private diagnosticSequence = 0
  private diagnosticWriter:
    | ((entry: DiagnosticLogDraft, scope?: DiagnosticLogScope) => Promise<void>)
    | null = null

  configureDiagnostics(
    write: ((entry: DiagnosticLogDraft, scope?: DiagnosticLogScope) => Promise<void>) | null
  ): void {
    this.diagnosticWriter = write
  }

  private persist(
    level: DiagnosticLogLevel,
    message: string,
    walletId?: string,
    accountId?: string,
    error?: unknown
  ): void {
    if (!this.diagnosticWriter && typeof chrome === 'undefined') return
    const entry = {
      source: diagnosticSource,
      level,
      message: serializeDiagnosticArgs(error === undefined ? [message] : [message, error]),
      timestamp: Date.now(),
      contextId: diagnosticContextId,
      sequence: this.diagnosticSequence++
    }
    if (this.diagnosticWriter) {
      void this.diagnosticWriter(entry, { walletId, accountId }).catch(() => {})
      return
    }
    void sendDiagnosticLog(entry, {
      ...(walletId ? { walletId } : {}),
      ...(accountId ? { accountId } : {})
    }).catch(() => {})
  }

  log(msg: string, walletId?: string, accountId?: string, error?: unknown): void {
    this.persist('debug', msg, walletId, accountId, error)
    if (!debugLogsEnabled) return
    const prefix = this.getPrefix(walletId, accountId)
    console.log(prefix, sanitizeDiagnosticMessage(msg), ...developmentErrorArgs(error))
  }

  info(msg: string, walletId?: string, accountId?: string, error?: unknown): void {
    this.persist('info', msg, walletId, accountId, error)
    if (!debugLogsEnabled) return
    const prefix = this.getPrefix(walletId, accountId)
    console.info(prefix, sanitizeDiagnosticMessage(msg), ...developmentErrorArgs(error))
  }

  warn(msg: string, walletId?: string, accountId?: string, error?: unknown): void {
    this.persist('warn', msg, walletId, accountId, error)
    if (!debugLogsEnabled) return
    const prefix = this.getPrefix(walletId, accountId)
    console.warn(prefix, sanitizeDiagnosticMessage(msg), ...developmentErrorArgs(error))
  }

  error(msg: string, walletId?: string, accountId?: string, error?: unknown): void {
    console.error(this.getPrefix(walletId, accountId), msg, ...(error === undefined ? [] : [error]))
    this.persist('error', msg, walletId, accountId, error)
  }

  getPrefix(walletId?: string, accountId?: string): string {
    if (!walletId) return '[Log]'

    if (accountId) {
      return this.formatPrefix(this.accountWalletCache.get(accountId) ?? walletId, accountId)
    }

    return this.formatPrefix(walletId)
  }

  getSyncPrefix(walletId: string, accountId: string): string {
    return this.formatPrefix(this.accountWalletCache.get(accountId) ?? walletId, accountId)
  }

  private formatPrefix(walletId: string, accountId?: string): string {
    const walletName = this.walletNameCache.get(walletId) || walletId.slice(0, 6)
    return formatWalletLogPrefix(walletName, accountId)
  }

  refreshCache(wallets: readonly WalletLogMetadata[]): void {
    if (!wallets.length) return

    this.accountWalletCache.clear()
    this.walletNameCache.clear()

    for (let i = 0; i < wallets.length; i++) {
      const wallet = wallets[i]
      const displayName =
        wallet.name.match(/^Wallet \d+$/) && wallet.name.length > 15
          ? `Wallet ${i + 1}`
          : wallet.name
      this.walletNameCache.set(wallet.id, displayName)

      for (const account of wallet.accounts) {
        this.accountWalletCache.set(account.id, wallet.id)
      }
    }
  }

  clearCache(): void {
    this.accountWalletCache.clear()
    this.walletNameCache.clear()
  }
}

export const logger = new WalletLogger()

type SendResponse = (response: unknown) => void

let forwardedDiagnosticSequence = 0

function respondToWrite(write: Promise<void>, sendResponse: SendResponse): true {
  void write.then(
    () => sendResponse({ success: true }),
    () => sendResponse({ success: false, error: 'Diagnostic logging is unavailable' })
  )
  return true
}

function writeForwardedLog(
  payload: Readonly<Record<string, unknown>>,
  source: 'worker' | 'offscreen',
  sendResponse: SendResponse
): true {
  const { level } = payload
  const message = String(payload.message)
  const walletId = typeof payload.walletId === 'string' ? payload.walletId : undefined
  const write = appendDiagnosticLog(
    {
      source,
      level:
        level === 'warn' || level === 'error'
          ? level
          : source === 'worker' && level === 'info'
            ? 'info'
            : 'debug',
      message,
      timestamp: Date.now(),
      sequence: forwardedDiagnosticSequence++
    },
    { walletId }
  )
  respondToWrite(write, sendResponse)

  if (
    debugLogsEnabled &&
    level !== 'error' &&
    (source === 'offscreen' || walletId || level === 'warn')
  ) {
    const consoleLevel = level === 'warn' || level === 'info' ? level : 'log'
    const prefix = walletId ? logger.getPrefix(walletId) : `[Worker ${consoleLevel.toUpperCase()}]`
    const text = sanitizeDiagnosticMessage(
      source === 'worker' ? message.replace(/^\[Worker\]\s*/, '') : message
    )
    console[consoleLevel](prefix, text)
  }
  return true
}

export function handleDiagnosticLogMessage(
  message: Readonly<Record<string, unknown>>,
  sendResponse: SendResponse,
  isOffscreenSender: () => boolean,
  readNetwork: () => Promise<Network>
): boolean {
  switch (message.type) {
    case 'WORKER_LOG':
      return writeForwardedLog(message, 'worker', sendResponse)
    case 'FORWARD_WALLET_LOG': {
      const { payload } = message
      if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
        return writeForwardedLog(
          payload as Readonly<Record<string, unknown>>,
          'offscreen',
          sendResponse
        )
      }
      sendResponse({ success: false, error: 'Invalid diagnostic log entry' })
      return true
    }
    case 'APPEND_DIAGNOSTIC_LOG': {
      const entry = parseDiagnosticLogDraft(message.entry)
      if (!entry) {
        sendResponse({ success: false, error: 'Invalid diagnostic log entry' })
        return true
      }
      const source = isOffscreenSender() ? 'offscreen' : 'popup'
      const walletId = typeof message.walletId === 'string' ? message.walletId : undefined
      const accountId = typeof message.accountId === 'string' ? message.accountId : undefined
      return respondToWrite(
        appendDiagnosticLog({ ...entry, source }, { walletId, accountId }),
        sendResponse
      )
    }
    case 'EXPORT_DIAGNOSTIC_LOGS':
      void readNetwork()
        .then(exportDiagnosticLogs)
        .then(
          exported => sendResponse({ success: true, ...exported }),
          () => sendResponse({ success: false, error: 'Diagnostic export is unavailable' })
        )
      return true
    default:
      return false
  }
}

let offscreenDiagnosticSequence = 0

export function offscreenLog(message: string, walletId?: string): void {
  if (!debugLogsEnabled) return
  forwardOffscreenLog('log', message, walletId)
}

export function offscreenWarn(message: string, walletId?: string): void {
  forwardOffscreenLog('warn', message, walletId)
}

export function offscreenError(message: string, error: unknown, walletId?: string): void {
  console.error('[Offscreen]', message, error)
  void sendDiagnosticLog(
    {
      source: 'offscreen',
      level: 'error',
      message: serializeDiagnosticArgs([`Offscreen: ${message}`, error]),
      timestamp: Date.now(),
      sequence: offscreenDiagnosticSequence++
    },
    walletId ? { walletId } : undefined
  ).catch(() => {})
}

function forwardOffscreenLog(level: 'log' | 'warn', message: string, walletId?: string): void {
  const safeMessage = sanitizeDiagnosticMessage(message)
  const formattedMessage = `Offscreen: ${safeMessage}`

  if (!walletId) {
    void sendDiagnosticLog({
      source: 'offscreen',
      level: level === 'log' ? 'debug' : level,
      message: formattedMessage,
      timestamp: Date.now(),
      sequence: offscreenDiagnosticSequence++
    }).catch(() => {})
    if (debugLogsEnabled) console[level]('[Offscreen]', safeMessage)
    return
  }

  chrome.runtime
    .sendMessage({
      type: 'FORWARD_WALLET_LOG',
      payload: { level, walletId, message: formattedMessage }
    })
    .catch(() => {
      if (debugLogsEnabled) console[level](`[${walletId.slice(0, 6)}]`, formattedMessage)
    })
}

type WorkerLogLevel = 'log' | 'warn' | 'error' | 'info'

export function installWorkerLogForwarding(getWalletId: () => string | undefined): void {
  const levels: readonly WorkerLogLevel[] = debugLogsEnabled
    ? ['log', 'warn', 'error', 'info']
    : ['error']
  for (const level of levels) {
    const original = console[level]
    console[level] = (...args: unknown[]) => {
      if (level === 'error') original.apply(console, args)
      const walletId = getWalletId()
      const message = serializeDiagnosticArgs(args)
      if (level === 'warn' && developmentConsoleErrors) {
        original.apply(console, args)
      } else if (level !== 'error' && !walletId) {
        original.call(console, message)
      }

      if (typeof self !== 'undefined' && typeof postMessage !== 'undefined') {
        try {
          self.postMessage({
            type: 'WORKER_LOG',
            level,
            message,
            walletId
          })
        } catch {}
      }
    }
  }
}

export async function downloadDiagnosticLogs(): Promise<number> {
  const result = (await withTimeout(
    chrome.runtime.sendMessage({ type: 'EXPORT_DIAGNOSTIC_LOGS' }),
    DIAGNOSTIC_EXPORT_TIMEOUT_MS,
    'Diagnostic log export'
  )) as
    | {
        success?: boolean
        text?: string
        filename?: string
        count?: number
      }
    | undefined
  if (!result?.success || typeof result.text !== 'string' || typeof result.filename !== 'string') {
    throw new Error('Could not export diagnostic logs')
  }

  const url = URL.createObjectURL(new Blob([result.text], { type: 'text/plain;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = result.filename
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  return result.count ?? 0
}
