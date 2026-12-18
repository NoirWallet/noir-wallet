/**
 * NEAR Ledger key enrollment runs in a full tab. The WebHID chooser takes
 * focus, and a toolbar popup closes when that happens. The password stays in
 * session storage for this tab only. The URL and the result written back to
 * the popup contain the session id and a safe status, never the password.
 */

import { readNearChainPublicKey } from '@/core/chains/near/access-keys'

const REQUEST_PREFIX = 'near_ledger_key_request_'
const RESULT_PREFIX = 'near_ledger_key_result_'
const SESSION_ERROR = 'Invalid NEAR Ledger key session'
const MAX_ID_LENGTH = 4_096
const MAX_PASSWORD_BYTES = 1024 * 1024
const MAX_ABSENT_KEYS = 1_024
const MAX_ACCOUNT_INDEX = 0x7fffffff
const SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const NEAR_LEDGER_KEY_SESSION_TTL_MS = 10 * 60 * 1000

export interface NearLedgerKeyTab {
  readonly sessionId: string
  readonly tabId: number
}

export type NearLedgerKeyRequest =
  | {
      readonly purpose: 'add'
      readonly walletId: string
      readonly accountId: string
      readonly accountIndex: number
      readonly password: string
      readonly createdAt: number
    }
  | {
      readonly purpose: 'import'
      readonly walletId: string
      readonly accountId: string
      readonly password: string
      readonly absentPublicKeys: readonly string[]
      readonly createdAt: number
    }

export type NearLedgerKeyRequestInput =
  | {
      readonly purpose: 'add'
      readonly walletId: string
      readonly accountId: string
      readonly accountIndex: number
      readonly password: string
    }
  | {
      readonly purpose: 'import'
      readonly walletId: string
      readonly accountId: string
      readonly password: string
      readonly absentPublicKeys: readonly string[]
    }

export type NearLedgerKeyResult =
  | { readonly status: 'done' }
  | { readonly status: 'error'; readonly message: string }

export interface NearLedgerKeyTabListener {
  readonly onDone: () => void
  readonly onError: (message: string) => void
  readonly onClosed: () => void
}

export function isNearLedgerKeySessionId(value: string): boolean {
  return SESSION_ID_PATTERN.test(value)
}

export function readNearLedgerKeySessionId(search: string): string | null {
  const session = new URLSearchParams(search).get('session')
  return session !== null && isNearLedgerKeySessionId(session) ? session : null
}

export function parseNearLedgerKeyRequest(value: unknown): NearLedgerKeyRequest {
  const record = recordWithKeys(value)
  const createdAt = timestamp(record.createdAt)
  const scope = {
    walletId: shortId(record.walletId),
    accountId: shortId(record.accountId),
    password: password(record.password),
    createdAt
  }
  if (record.purpose === 'add') {
    if (
      !hasExactKeys(record, [
        'purpose',
        'walletId',
        'accountId',
        'accountIndex',
        'password',
        'createdAt'
      ])
    ) {
      throw new Error(SESSION_ERROR)
    }
    return Object.freeze({
      purpose: 'add',
      ...scope,
      accountIndex: accountIndex(record.accountIndex)
    })
  }
  if (record.purpose === 'import') {
    if (
      !hasExactKeys(record, [
        'purpose',
        'walletId',
        'accountId',
        'password',
        'absentPublicKeys',
        'createdAt'
      ])
    ) {
      throw new Error(SESSION_ERROR)
    }
    return Object.freeze({
      purpose: 'import',
      ...scope,
      absentPublicKeys: Object.freeze(ed25519Keys(record.absentPublicKeys))
    })
  }
  throw new Error(SESSION_ERROR)
}

export function parseNearLedgerKeyResult(value: unknown): NearLedgerKeyResult {
  const record = recordWithKeys(value)
  if (record.status === 'done' && hasExactKeys(record, ['status'])) {
    return Object.freeze({ status: 'done' })
  }
  if (
    record.status === 'error' &&
    hasExactKeys(record, ['status', 'message']) &&
    typeof record.message === 'string' &&
    record.message.trim() === record.message &&
    record.message.length > 0 &&
    record.message.length <= MAX_ID_LENGTH
  ) {
    return Object.freeze({ status: 'error', message: record.message })
  }
  throw new Error(SESSION_ERROR)
}

export function nearLedgerKeyErrorMessage(message: string, password: string): string {
  const redacted = password.length > 0 ? message.split(password).join('') : message
  const trimmed = redacted.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_ID_LENGTH)
    return 'Could not complete this request'
  return trimmed
}

export function isNearLedgerKeyRequestFresh(
  request: NearLedgerKeyRequest,
  now = Date.now()
): boolean {
  return request.createdAt <= now && now - request.createdAt < NEAR_LEDGER_KEY_SESSION_TTL_MS
}

export async function openNearLedgerKeyTab(
  input: NearLedgerKeyRequestInput
): Promise<NearLedgerKeyTab> {
  const sessionId = crypto.randomUUID()
  const request = parseNearLedgerKeyRequest({ ...input, createdAt: Date.now() })
  const key = requestKey(sessionId)
  await chrome.storage.session.set({ [key]: request })
  try {
    const tab = await chrome.tabs.create({
      url: chrome.runtime.getURL(`index.html#/hardware/near-ledger-key?session=${sessionId}`),
      active: true
    })
    if (typeof tab.id !== 'number') throw new Error('Ledger tab opened without an ID')
    return Object.freeze({ sessionId, tabId: tab.id })
  } catch (error) {
    await chrome.storage.session.remove(key).catch(() => {})
    throw error
  }
}

export async function readNearLedgerKeyRequest(
  sessionId: string
): Promise<NearLedgerKeyRequest | null> {
  if (!isNearLedgerKeySessionId(sessionId)) return null
  const key = requestKey(sessionId)
  const data = await chrome.storage.session.get(key)
  if (data[key] === undefined) return null
  try {
    const request = parseNearLedgerKeyRequest(data[key])
    if (!isNearLedgerKeyRequestFresh(request)) throw new Error(SESSION_ERROR)
    return request
  } catch (error) {
    await clearNearLedgerKeyRequest(sessionId).catch(() => {})
    if (error instanceof Error && error.message === SESSION_ERROR) return null
    throw error
  }
}

export async function writeNearLedgerKeyResult(
  sessionId: string,
  result: NearLedgerKeyResult
): Promise<void> {
  const parsed = parseNearLedgerKeyResult(result)
  await chrome.storage.session.set({ [resultKey(sessionId)]: parsed })
}

export async function clearNearLedgerKeyRequest(sessionId: string): Promise<void> {
  if (!isNearLedgerKeySessionId(sessionId)) return
  await chrome.storage.session.remove(requestKey(sessionId))
}

export async function clearNearLedgerKeySession(sessionId: string): Promise<void> {
  if (!isNearLedgerKeySessionId(sessionId)) return
  await chrome.storage.session.remove([requestKey(sessionId), resultKey(sessionId)])
}

export async function closeNearLedgerKeyTab(): Promise<void> {
  const tab = await chrome.tabs.getCurrent()
  if (typeof tab?.id === 'number') {
    await chrome.tabs.remove(tab.id)
    return
  }
  window.close()
}

export function subscribeNearLedgerKeyTab(
  target: NearLedgerKeyTab,
  listener: NearLedgerKeyTabListener
): () => void {
  if (!isNearLedgerKeySessionId(target.sessionId)) return () => undefined
  const key = resultKey(target.sessionId)
  let settled = false
  const onChanged = (
    changes: { [name: string]: chrome.storage.StorageChange },
    areaName: chrome.storage.AreaName
  ) => {
    if (settled || areaName !== 'session') return
    const change = changes[key]
    if (!change || change.newValue === undefined) return
    let result: NearLedgerKeyResult
    try {
      result = parseNearLedgerKeyResult(change.newValue)
    } catch {
      return
    }
    settled = true
    void clearNearLedgerKeySession(target.sessionId).catch(() => {})
    if (result.status === 'done') listener.onDone()
    else listener.onError(result.message)
  }
  const onRemoved = (tabId: number) => {
    if (settled || tabId !== target.tabId) return
    settled = true
    void clearNearLedgerKeySession(target.sessionId).catch(() => {})
    listener.onClosed()
  }
  chrome.storage.onChanged.addListener(onChanged)
  chrome.tabs.onRemoved.addListener(onRemoved)
  return () => {
    chrome.storage.onChanged.removeListener(onChanged)
    chrome.tabs.onRemoved.removeListener(onRemoved)
  }
}

function requestKey(sessionId: string): string {
  if (!isNearLedgerKeySessionId(sessionId)) throw new Error(SESSION_ERROR)
  return REQUEST_PREFIX + sessionId
}

function resultKey(sessionId: string): string {
  if (!isNearLedgerKeySessionId(sessionId)) throw new Error(SESSION_ERROR)
  return RESULT_PREFIX + sessionId
}

function recordWithKeys(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(SESSION_ERROR)
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) throw new Error(SESSION_ERROR)
  return value as Record<string, unknown>
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const allowed = new Set(keys)
  return (
    keys.every(key => Object.prototype.hasOwnProperty.call(value, key)) &&
    Object.keys(value).every(key => allowed.has(key))
  )
}

function shortId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) {
    throw new Error(SESSION_ERROR)
  }
  return value
}

function password(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    new TextEncoder().encode(value).byteLength > MAX_PASSWORD_BYTES
  ) {
    throw new Error(SESSION_ERROR)
  }
  return value
}

function accountIndex(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_ACCOUNT_INDEX
  ) {
    throw new Error(SESSION_ERROR)
  }
  return value
}

function timestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(SESSION_ERROR)
  }
  return value
}

function ed25519Keys(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ABSENT_KEYS) {
    throw new Error(SESSION_ERROR)
  }
  return value.map(item => {
    if (typeof item !== 'string') throw new Error(SESSION_ERROR)
    try {
      const parsed = readNearChainPublicKey(item)
      if (parsed.form !== 'ed25519') throw new Error(SESSION_ERROR)
      return parsed.publicKey
    } catch (error) {
      if (error instanceof Error && error.message === SESSION_ERROR) throw error
      throw new Error(SESSION_ERROR)
    }
  })
}
