import { parseNearAnyPublicKey } from '@/core/chains/near'
import {
  CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
  parseCredentialGenerationId,
  parseEngineCredentialRef,
  parseKeyDomainId,
  type CredentialGenerationId,
  type EngineCredentialRef,
  type KeyDomainId
} from '@/core/keyring/domain'
import {
  CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
  type EncryptedCredentialEnvelopeRecord
} from '@/ports/repositories'
import { parseCredentialTransactionId } from '@/infrastructure/persistence/schema'
import {
  authenticatePrivateKeyCredentialEnvelope,
  unwrapPrivateKeyCredentialEnvelope
} from '@/infrastructure/keyring/credential-envelope-authentication'
import {
  decodeVault,
  encodeVault
} from '@/infrastructure/keyring/migration/credential-password-change-support'
import type { RawEncryptedVault } from '@/infrastructure/keyring/multichain/raw-wallet-engine'

export const NEAR_ATTACHED_KEY_SLOT_VERSION = 1 as const

const WRAPPER_MAGIC = new TextEncoder().encode('NOIRCEV2')
const AUTHENTICATION_TAG_BYTES = 32
const TEXT_ENCODER = new TextEncoder()
const SLOT_FIELDS = Object.freeze([
  'version',
  'slotId',
  'keyDomainId',
  'accountId',
  'attachmentId',
  'credentialGenerationId',
  'scheme',
  'origin',
  'publicKey',
  'authenticatedVault'
])

// The private-key MAC covers transactionId and createdAt. The slot does not store
// them, so every wrap and open rebuilds this same pair.
const SLOT_ENVELOPE_TRANSACTION_ID = parseCredentialTransactionId('credential:near-attached')
const SLOT_ENVELOPE_CREATED_AT = 0

export class NearAttachedKeySlotError extends Error {
  readonly slotId: string | null

  constructor(slotId: string | null) {
    super('NEAR attached key slot is invalid')
    this.name = 'NearAttachedKeySlotError'
    this.slotId = slotId
  }
}

export type NearAttachedKeyScheme = 'ed25519' | 'ml-dsa-65'
export type NearAttachedKeyOrigin = 'generated' | 'imported'

export interface NearAttachedKeySlotRecord {
  readonly version: typeof NEAR_ATTACHED_KEY_SLOT_VERSION
  readonly slotId: string
  readonly keyDomainId: KeyDomainId
  readonly accountId: string
  readonly attachmentId: string
  readonly credentialGenerationId: CredentialGenerationId
  readonly scheme: NearAttachedKeyScheme
  readonly origin: NearAttachedKeyOrigin
  readonly publicKey: string
  readonly authenticatedVault: Uint8Array
  // AES-GCM ciphertext of a generated 24-word phrase, then MAC'd like the vault.
  // Imported keys and older slots leave this empty. The words are not stored in plaintext.
  readonly recoveryPhrase: Uint8Array | null
}

export interface NearAttachedKeyPublicIndex {
  readonly version: typeof NEAR_ATTACHED_KEY_SLOT_VERSION
  readonly slotId: string
  readonly keyDomainId: string
  readonly accountId: string
  readonly attachmentId: string
  readonly credentialGenerationId: string
  readonly scheme: NearAttachedKeyScheme
  readonly origin: NearAttachedKeyOrigin
  readonly publicKey: string
  readonly signer: {
    readonly kind: 'attached-key'
    readonly attachmentId: string
    readonly origin: NearAttachedKeyOrigin
  }
}

export interface NearAttachedKeySlotStore {
  get(slotId: string): Promise<NearAttachedKeySlotRecord | null>
  listByKeyDomain(keyDomainId: string): Promise<readonly NearAttachedKeySlotRecord[]>
  listAll(): Promise<readonly NearAttachedKeySlotRecord[]>
  put(record: NearAttachedKeySlotRecord): Promise<void>
  delete(slotId: string): Promise<void>
  deleteByScope(scope: { readonly keyDomainId: string; readonly accountId?: string }): Promise<void>
}

export interface NearAttachedKeyPasswordChange {
  readonly keyDomainId: string
  readonly sourceCredentialGenerationId: string
  readonly targetCredentialGenerationId: string
}

export function nearAttachedKeySlotId(input: {
  readonly keyDomainId: string
  readonly accountId: string
  readonly attachmentId: string
  readonly credentialGenerationId: string
}): string {
  return JSON.stringify([
    input.keyDomainId,
    input.accountId,
    input.attachmentId,
    input.credentialGenerationId
  ])
}

export function nearAttachedCredentialRef(
  accountId: string,
  attachmentId: string
): EngineCredentialRef {
  return parseEngineCredentialRef(
    `near-attached:${base64url(TEXT_ENCODER.encode(accountId))}.${base64url(TEXT_ENCODER.encode(attachmentId))}`
  )
}

export function readNearAttachedKeyPublicIndex(
  record: NearAttachedKeySlotRecord
): NearAttachedKeyPublicIndex {
  return Object.freeze({
    version: record.version,
    slotId: record.slotId,
    keyDomainId: record.keyDomainId,
    accountId: record.accountId,
    attachmentId: record.attachmentId,
    credentialGenerationId: record.credentialGenerationId,
    scheme: record.scheme,
    origin: record.origin,
    publicKey: record.publicKey,
    signer: Object.freeze({
      kind: 'attached-key' as const,
      attachmentId: record.attachmentId,
      origin: record.origin
    })
  })
}

export function parseNearAttachedKeySlotRecord(value: unknown): NearAttachedKeySlotRecord {
  const slotId = readSlotId(value)
  try {
    if (!isRecord(value) || !hasSlotFields(value)) {
      throw new NearAttachedKeySlotError(slotId)
    }
    if (value.version !== NEAR_ATTACHED_KEY_SLOT_VERSION) {
      throw new NearAttachedKeySlotError(slotId)
    }
    const keyDomainId = parseKeyDomainId(value.keyDomainId)
    const accountId = parseBoundedId(value.accountId, 'accountId')
    const attachmentId = parseBoundedId(value.attachmentId, 'attachmentId')
    const credentialGenerationId = parseCredentialGenerationId(value.credentialGenerationId)
    const scheme = parseScheme(value.scheme)
    const origin = parseOrigin(value.origin)
    const publicKey = parsePublicKey(value.publicKey, scheme)
    const authenticatedVault = parseWrappedVault(value.authenticatedVault)
    const recoveryPhrase = readRecoveryPhrase(value)
    const computedId = nearAttachedKeySlotId({
      keyDomainId,
      accountId,
      attachmentId,
      credentialGenerationId
    })
    if (value.slotId !== computedId) throw new NearAttachedKeySlotError(slotId)
    return Object.freeze({
      version: NEAR_ATTACHED_KEY_SLOT_VERSION,
      slotId: computedId,
      keyDomainId,
      accountId,
      attachmentId,
      credentialGenerationId,
      scheme,
      origin,
      publicKey,
      authenticatedVault,
      recoveryPhrase
    })
  } catch (error) {
    if (error instanceof NearAttachedKeySlotError) throw error
    throw new NearAttachedKeySlotError(slotId)
  }
}

export async function saveNearAttachedKeySlot(input: {
  readonly store: NearAttachedKeySlotStore
  readonly password: string
  readonly keyDomainId: string
  readonly accountId: string
  readonly attachmentId: string
  readonly credentialGenerationId: string
  readonly scheme: NearAttachedKeyScheme
  readonly origin: NearAttachedKeyOrigin
  readonly publicKey: string
  readonly vault: RawEncryptedVault
  readonly recoveryPhrase?: string
}): Promise<NearAttachedKeySlotRecord> {
  assertPassword(input.password)
  const authenticated = await authenticatePrivateKeyCredentialEnvelope(
    slotEnvelope(input, encodeVault(input.vault)),
    input.password
  )
  const recoveryPhrase =
    input.recoveryPhrase === undefined
      ? null
      : await sealNearAttachedRecoveryPhrase(input, input.recoveryPhrase)
  const record = parseNearAttachedKeySlotRecord({
    version: NEAR_ATTACHED_KEY_SLOT_VERSION,
    slotId: nearAttachedKeySlotId(input),
    keyDomainId: input.keyDomainId,
    accountId: input.accountId,
    attachmentId: input.attachmentId,
    credentialGenerationId: input.credentialGenerationId,
    scheme: input.scheme,
    origin: input.origin,
    publicKey: input.publicKey,
    authenticatedVault: authenticated.encryptedPayload,
    ...(recoveryPhrase ? { recoveryPhrase } : {})
  })
  await input.store.put(record)
  return record
}

export async function openNearAttachedKeyVault(input: {
  readonly keyDomainId: string
  readonly accountId: string
  readonly attachmentId: string
  readonly credentialGenerationId: string
  readonly authenticatedVault: Uint8Array
  readonly password: string
}): Promise<RawEncryptedVault> {
  assertPassword(input.password)
  const payload = await unwrapPrivateKeyCredentialEnvelope(
    slotEnvelope(input, input.authenticatedVault),
    input.password
  )
  try {
    return decodeVault(payload)
  } catch {
    throw new NearAttachedKeySlotError(
      nearAttachedKeySlotId({
        keyDomainId: input.keyDomainId,
        accountId: input.accountId,
        attachmentId: input.attachmentId,
        credentialGenerationId: input.credentialGenerationId
      })
    )
  }
}

export function openNearAttachedKeySlot(
  record: NearAttachedKeySlotRecord,
  password: string
): Promise<RawEncryptedVault> {
  return openNearAttachedKeyVault({
    keyDomainId: record.keyDomainId,
    accountId: record.accountId,
    attachmentId: record.attachmentId,
    credentialGenerationId: record.credentialGenerationId,
    authenticatedVault: record.authenticatedVault,
    password
  })
}

export async function openNearAttachedRecoveryPhrase(
  record: NearAttachedKeySlotRecord,
  password: string
): Promise<string | null> {
  if (record.recoveryPhrase === null) return null
  assertPassword(password)
  let payload: Uint8Array
  try {
    payload = await unwrapPrivateKeyCredentialEnvelope(
      slotEnvelope(
        {
          keyDomainId: record.keyDomainId,
          accountId: record.accountId,
          attachmentId: record.attachmentId,
          credentialGenerationId: record.credentialGenerationId
        },
        record.recoveryPhrase
      ),
      password
    )
  } catch {
    throw new NearAttachedKeySlotError(record.slotId)
  }
  return decryptRecoveryPhrase(payload, password, record.slotId)
}

export async function rewrapNearAttachedKeySlots(input: {
  readonly store: NearAttachedKeySlotStore
  readonly currentPassword: string
  readonly newPassword: string
  readonly changes: readonly NearAttachedKeyPasswordChange[]
  readonly committed: boolean
  readonly rewrapVault: (
    vault: RawEncryptedVault,
    currentPassword: string,
    newPassword: string
  ) => Promise<RawEncryptedVault>
}): Promise<void> {
  assertPassword(input.currentPassword)
  assertPassword(input.newPassword)
  if (!input.committed) {
    for (const change of input.changes) {
      const slots = await input.store.listByKeyDomain(change.keyDomainId)
      const presentTargets = new Set(
        slots
          .filter(slot => slot.credentialGenerationId === change.targetCredentialGenerationId)
          .map(slotIdentity)
      )
      for (const slot of slots) {
        if (slot.credentialGenerationId !== change.sourceCredentialGenerationId) continue
        if (presentTargets.has(slotIdentity(slot))) continue
        const vault = await openNearAttachedKeySlot(slot, input.currentPassword)
        const recoveryPhrase = await openNearAttachedRecoveryPhrase(slot, input.currentPassword)
        const rewrapped = await input.rewrapVault(vault, input.currentPassword, input.newPassword)
        await saveNearAttachedKeySlot({
          store: input.store,
          password: input.newPassword,
          keyDomainId: slot.keyDomainId,
          accountId: slot.accountId,
          attachmentId: slot.attachmentId,
          credentialGenerationId: change.targetCredentialGenerationId,
          scheme: slot.scheme,
          origin: slot.origin,
          publicKey: slot.publicKey,
          vault: rewrapped,
          ...(recoveryPhrase === null ? {} : { recoveryPhrase })
        })
      }
    }
    return
  }
  for (const change of input.changes) {
    const slots = await input.store.listByKeyDomain(change.keyDomainId)
    for (const slot of slots) {
      if (slot.credentialGenerationId === change.targetCredentialGenerationId) continue
      await input.store.delete(slot.slotId)
    }
  }
}

export async function deleteNearAttachedKeySlots(
  store: NearAttachedKeySlotStore,
  scope: {
    readonly walletId: string
    readonly accountId?: string
  }
): Promise<void> {
  await store.deleteByScope({
    keyDomainId: scope.walletId,
    ...(scope.accountId === undefined ? {} : { accountId: scope.accountId })
  })
}

export class MemoryNearAttachedKeySlotStore implements NearAttachedKeySlotStore {
  private readonly records = new Map<string, unknown>()

  async get(slotId: string): Promise<NearAttachedKeySlotRecord | null> {
    const value = this.records.get(slotId)
    if (value === undefined) return null
    return parseNearAttachedKeySlotRecord(value)
  }

  async listByKeyDomain(keyDomainId: string): Promise<readonly NearAttachedKeySlotRecord[]> {
    const records: NearAttachedKeySlotRecord[] = []
    for (const value of this.records.values()) {
      const record = readNearAttachedKeyListedSlot(value)
      if (record?.keyDomainId === keyDomainId) records.push(record)
    }
    return Object.freeze(records)
  }

  async listAll(): Promise<readonly NearAttachedKeySlotRecord[]> {
    const records: NearAttachedKeySlotRecord[] = []
    for (const value of this.records.values()) {
      const record = readNearAttachedKeyListedSlot(value)
      if (record) records.push(record)
    }
    return Object.freeze(records)
  }

  async put(record: NearAttachedKeySlotRecord): Promise<void> {
    const parsed = parseNearAttachedKeySlotRecord(record)
    this.records.set(parsed.slotId, parsed)
  }

  async delete(slotId: string): Promise<void> {
    this.records.delete(slotId)
  }

  seed(value: unknown): void {
    const slotId = readSlotId(value)
    if (slotId === null) throw new NearAttachedKeySlotError(null)
    this.records.set(slotId, value)
  }

  async deleteByScope(scope: {
    readonly keyDomainId: string
    readonly accountId?: string
  }): Promise<void> {
    for (const [slotId, value] of this.records) {
      const fields = readScope(value)
      if (!fields || fields.keyDomainId !== scope.keyDomainId) continue
      if (scope.accountId !== undefined && fields.accountId !== scope.accountId) continue
      this.records.delete(slotId)
    }
  }
}

function slotEnvelope(
  input: {
    readonly keyDomainId: string
    readonly accountId: string
    readonly attachmentId: string
    readonly credentialGenerationId: string
  },
  encryptedPayload: Uint8Array
): EncryptedCredentialEnvelopeRecord {
  return Object.freeze({
    schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
    transactionId: SLOT_ENVELOPE_TRANSACTION_ID,
    aad: Object.freeze({
      schemaVersion: CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
      engine: 'multichain' as const,
      keyDomainId: parseKeyDomainId(input.keyDomainId),
      credentialGenerationId: parseCredentialGenerationId(input.credentialGenerationId),
      credentialRef: nearAttachedCredentialRef(input.accountId, input.attachmentId),
      formatVersion: 1
    }),
    encryptedPayload,
    createdAt: SLOT_ENVELOPE_CREATED_AT
  })
}

function slotIdentity(record: NearAttachedKeySlotRecord): string {
  return `${record.accountId}\0${record.attachmentId}`
}

function assertPassword(password: string): void {
  if (
    typeof password !== 'string' ||
    password.length === 0 ||
    TEXT_ENCODER.encode(password).byteLength > 1024 * 1024
  ) {
    throw new Error('NEAR attached key password is invalid')
  }
}

function parsePublicKey(value: unknown, scheme: NearAttachedKeyScheme): string {
  if (typeof value !== 'string') throw new NearAttachedKeySlotError(null)
  const key = parseNearAnyPublicKey(value)
  if (key.scheme !== scheme) throw new NearAttachedKeySlotError(null)
  return key.publicKey
}

function parseScheme(value: unknown): NearAttachedKeyScheme {
  if (value !== 'ed25519' && value !== 'ml-dsa-65') throw new NearAttachedKeySlotError(null)
  return value
}

function parseOrigin(value: unknown): NearAttachedKeyOrigin {
  if (value !== 'generated' && value !== 'imported') throw new NearAttachedKeySlotError(null)
  return value
}

function parseBoundedId(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 512 ||
    value.trim() !== value
  ) {
    throw new Error(`Invalid NEAR attached key ${label}`)
  }
  return value
}

function parseWrappedVault(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new NearAttachedKeySlotError(null)
  const offset = WRAPPER_MAGIC.byteLength + AUTHENTICATION_TAG_BYTES
  if (
    value.byteLength <= offset ||
    value.byteLength > 256 * 1024 ||
    !WRAPPER_MAGIC.every((byte, index) => value[index] === byte)
  ) {
    throw new NearAttachedKeySlotError(null)
  }
  return new Uint8Array(value)
}

export function readNearAttachedKeyListedSlot(value: unknown): NearAttachedKeySlotRecord | null {
  try {
    return parseNearAttachedKeySlotRecord(value)
  } catch (error) {
    if (error instanceof NearAttachedKeySlotError) return null
    throw error
  }
}

function readSlotId(value: unknown): string | null {
  if (!isRecord(value) || typeof value.slotId !== 'string') return null
  return value.slotId
}

function readScope(
  value: unknown
): { readonly slotId: string; readonly keyDomainId: string; readonly accountId: string } | null {
  if (
    !isRecord(value) ||
    typeof value.slotId !== 'string' ||
    typeof value.keyDomainId !== 'string' ||
    typeof value.accountId !== 'string'
  ) {
    return null
  }
  return {
    slotId: value.slotId,
    keyDomainId: value.keyDomainId,
    accountId: value.accountId
  }
}

function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value)
  return actual.length === expected.length && expected.every(key => actual.includes(key))
}

function hasSlotFields(value: Record<string, unknown>): boolean {
  const expected = new Set<string>(SLOT_FIELDS)
  if (Object.prototype.hasOwnProperty.call(value, 'recoveryPhrase')) expected.add('recoveryPhrase')
  const actual = Object.keys(value)
  return actual.length === expected.size && actual.every(key => expected.has(key))
}

function readRecoveryPhrase(value: Record<string, unknown>): Uint8Array | null {
  if (!Object.prototype.hasOwnProperty.call(value, 'recoveryPhrase')) return null
  if (value.recoveryPhrase === null) return null
  return parseWrappedVault(value.recoveryPhrase)
}

async function sealNearAttachedRecoveryPhrase(
  input: {
    readonly keyDomainId: string
    readonly accountId: string
    readonly attachmentId: string
    readonly credentialGenerationId: string
    readonly password: string
  },
  phrase: string
): Promise<Uint8Array> {
  const encrypted = await encryptRecoveryPhrase(phrase, input.password)
  const authenticated = await authenticatePrivateKeyCredentialEnvelope(
    slotEnvelope(input, encrypted),
    input.password
  )
  return authenticated.encryptedPayload
}

async function encryptRecoveryPhrase(phrase: string, password: string): Promise<Uint8Array> {
  const normalized = phrase.trim()
  const words = normalized.split(' ')
  if ((words.length !== 12 && words.length !== 24) || words.some(word => word.length === 0)) {
    throw new NearAttachedKeySlotError(null)
  }
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = TEXT_ENCODER.encode(normalized)
  try {
    const key = await deriveRecoveryPhraseKey(password, salt)
    const encrypted = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        key,
        plaintext as BufferSource
      )
    )
    return TEXT_ENCODER.encode(
      JSON.stringify({
        v: 1,
        salt: base64url(salt),
        iv: base64url(iv),
        data: base64url(encrypted)
      })
    )
  } catch (error) {
    if (error instanceof NearAttachedKeySlotError) throw error
    throw new NearAttachedKeySlotError(null)
  } finally {
    plaintext.fill(0)
  }
}

async function decryptRecoveryPhrase(
  payload: Uint8Array,
  password: string,
  slotId: string
): Promise<string> {
  assertPassword(password)
  let plaintext: Uint8Array | null = null
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)) as unknown
    if (!isRecord(parsed) || parsed.v !== 1) throw new NearAttachedKeySlotError(slotId)
    if (!hasExactKeys(parsed, ['v', 'salt', 'iv', 'data'])) {
      throw new NearAttachedKeySlotError(slotId)
    }
    if (
      typeof parsed.salt !== 'string' ||
      typeof parsed.iv !== 'string' ||
      typeof parsed.data !== 'string'
    ) {
      throw new NearAttachedKeySlotError(slotId)
    }
    const salt = decodeBase64Url(parsed.salt)
    const iv = decodeBase64Url(parsed.iv)
    const data = decodeBase64Url(parsed.data)
    if (salt.byteLength !== 16 || iv.byteLength !== 12 || data.byteLength === 0) {
      throw new NearAttachedKeySlotError(slotId)
    }
    const key = await deriveRecoveryPhraseKey(password, salt)
    plaintext = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        key,
        data as BufferSource
      )
    )
    const phrase = new TextDecoder('utf-8', { fatal: true }).decode(plaintext)
    const words = phrase.split(' ')
    if ((words.length !== 12 && words.length !== 24) || words.some(word => word.length === 0)) {
      throw new NearAttachedKeySlotError(slotId)
    }
    return phrase
  } catch (error) {
    if (error instanceof NearAttachedKeySlotError) throw error
    throw new NearAttachedKeySlotError(slotId)
  } finally {
    plaintext?.fill(0)
  }
}

async function deriveRecoveryPhraseKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(password) as BufferSource,
    'PBKDF2',
    false,
    ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: 100_000,
      hash: 'SHA-256'
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

function decodeBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4))
  const binary = atob(`${padded}${pad}`)
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}
