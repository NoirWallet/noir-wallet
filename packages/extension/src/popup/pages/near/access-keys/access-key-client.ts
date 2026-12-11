/**
 * Extension-page client for NEAR access-key messages.
 * The background decides policy. This module only builds requests and parses
 * `{ ok, result }` or `{ ok: false, error }` into catalog keys.
 */
import { request } from '@/lib/runtime-request'
import type { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'

export type NearAccessKeyCopyKey = keyof typeof nearAccessKeyMessages

export interface NearAccessKeyScope {
  readonly walletId: string
  readonly accountId: string
}

export type NearAccessKeySchemeName = 'ed25519' | 'ml-dsa-65'
export type NearAccessKeyAddSourceName = 'wallet-seed' | 'draft'
export type NearAccessKeyPresenceName = 'on-chain' | 'not-added' | 'not-on-device'
export type NearAccessKeyPermissionName = 'full-access' | 'function-call'
export type NearAccessKeyActionName = 'set-primary' | 'export' | 'revoke'
export type NearAccessKeySecurityName = 'classical' | 'quantum-ready' | 'post-quantum-protected'
export type NearAccessKeyBlockReason =
  | 'ledger'
  | 'pea'
  | 'account-not-on-chain'
  | 'insufficient-balance'

export type NearAccessKeyRevokeReasonName =
  | 'primary'
  | 'no-remaining-signable-key'
  | 'hash-only'
  | 'not-on-chain'
  | 'function-call'
  | 'unsupported-key'
  | 'ledger'
  | 'pea'

export interface ParsedNearAccessKeySigner {
  readonly kind: 'derived' | 'attached'
  readonly origin: 'generated' | 'imported' | null
}

export interface ParsedNearAccessKeyView {
  readonly scheme: NearAccessKeySchemeName | 'secp256k1'
  readonly publicKey: string
  readonly permission: NearAccessKeyPermissionName
  readonly presence: NearAccessKeyPresenceName
  readonly primary: boolean
  readonly signer: ParsedNearAccessKeySigner | null
  readonly nearAccountId: string | null
  readonly addedAt: number | null
  readonly actions: readonly NearAccessKeyActionName[]
  readonly hasRecoveryPhrase?: boolean
  readonly revoke:
    | { readonly allowed: true }
    | { readonly allowed: false; readonly reason: NearAccessKeyRevokeReasonName }
}

export interface ParsedAddOption {
  readonly scheme: NearAccessKeySchemeName
  readonly source: 'wallet-seed' | 'new-mnemonic'
  readonly seedUsedElsewhere: boolean
}

export type ParsedAddOptions =
  | { readonly available: false; readonly reason: NearAccessKeyBlockReason }
  | { readonly available: true; readonly options: readonly ParsedAddOption[] }

export interface ParsedNearAccessKeyList {
  readonly views: readonly ParsedNearAccessKeyView[]
  readonly securityStatus: NearAccessKeySecurityName
  readonly addOptions: ParsedAddOptions
  readonly balanceCoversAdd: boolean
  readonly accountOnChain: boolean
  readonly otherWalletPrimaryPublicKeys: readonly string[]
}

export interface ParsedNearAccessKeyDraft {
  readonly draftId: string
  readonly words: readonly string[]
  readonly confirmIndexes: readonly [number, number]
}

export type ParsedSetPrimary =
  | { readonly kind: 'primary'; readonly primaryPublicKey: string }
  | { readonly kind: 'operation'; readonly opId: string }

export type NearAccessKeyResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly messageKey: NearAccessKeyCopyKey }

export type NearAccessKeyRequest =
  | (NearAccessKeyScope & { readonly type: 'network/access-key'; action: 'list'; chain: 'near' })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'draft-create'
      chain: 'near'
      readonly scheme: NearAccessKeySchemeName
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'draft-discard'
      chain: 'near'
      readonly draftId: string
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'add'
      chain: 'near'
      readonly password: string
      readonly source: 'wallet-seed'
      readonly answers: readonly [string, string]
      readonly confirmIndexes: readonly [number, number]
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'add'
      chain: 'near'
      readonly password: string
      readonly source: 'draft'
      readonly draftId: string
      readonly answers: readonly [string, string]
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'import'
      chain: 'near'
      readonly privateKey: string
      readonly password: string
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'verify-password'
      chain: 'near'
      readonly password: string
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'import-hardware'
      chain: 'near'
      readonly publicKey: string
      readonly derivationPath: string
      readonly password: string
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'add-hardware'
      chain: 'near'
      readonly publicKey: string
      readonly derivationPath: string
      readonly password: string
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'export'
      chain: 'near'
      readonly publicKey: string
      readonly password: string
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'export-phrase'
      chain: 'near'
      readonly publicKey: string
      readonly password: string
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'wallet-phrase'
      chain: 'near'
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'set-primary'
      chain: 'near'
      readonly publicKey: string
      readonly password: string
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'revoke'
      chain: 'near'
      readonly publicKey: string
      readonly password: string
    })
  | (NearAccessKeyScope & {
      readonly type: 'network/access-key'
      action: 'op-status'
      chain: 'near'
      readonly opId: string
    })

export type NearAccessKeySender = (message: NearAccessKeyRequest) => Promise<unknown>

export type NearAccessKeyOpPhaseName = 'adding' | 'confirming'

export const NEAR_ACCESS_KEY_OP_POLL_MS = 2_000
const MAX_POLLS = 60

const COPY_BY_CODE: Readonly<Record<string, NearAccessKeyCopyKey>> = {
  'incorrect-password': 'incorrectPassword',
  locked: 'incorrectPassword',
  'key-not-on-account': 'keyNotForAccount',
  'already-added': 'keyAlreadyAdded',
  'invalid-private-key': 'invalidKeyFormat',
  'confirmation-mismatch': 'confirmationMismatch',
  'account-not-on-chain': 'addNearToAddKey',
  'insufficient-balance': 'addNearToAddKey',
  ledger: 'ledgerReadOnly',
  pea: 'peaReadOnly',
  primary: 'revokeReasonPrimary',
  'no-remaining-signable-key': 'revokeReasonLastKey',
  'hash-only': 'revokeReasonHashOnly',
  'unsupported-key': 'revokeReasonUnsupported',
  'primary-unavailable': 'primaryUnavailable'
}

export function nearAccessKeyMessageKey(code: string): NearAccessKeyCopyKey {
  return COPY_BY_CODE[code] ?? 'requestFailed'
}

export function nearAccessKeyListMessage(scope: NearAccessKeyScope): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'list',
    chain: 'near',
    walletId: scope.walletId,
    accountId: scope.accountId
  }
}

export function nearAccessKeyDraftCreateMessage(input: {
  readonly scope: NearAccessKeyScope
  readonly scheme: NearAccessKeySchemeName
}): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'draft-create',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    scheme: input.scheme
  }
}

export function nearAccessKeyDraftDiscardMessage(input: {
  readonly scope: NearAccessKeyScope
  readonly draftId: string
}): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'draft-discard',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    draftId: input.draftId
  }
}

export function nearAccessKeyAddMessage(
  input:
    | {
        readonly scope: NearAccessKeyScope
        readonly password: string
        readonly source: 'wallet-seed'
        readonly answers: readonly [string, string]
        readonly confirmIndexes: readonly [number, number]
      }
    | {
        readonly scope: NearAccessKeyScope
        readonly password: string
        readonly source: 'draft'
        readonly draftId: string
        readonly answers: readonly [string, string]
      }
): NearAccessKeyRequest {
  if (input.source === 'wallet-seed') {
    return {
      type: 'network/access-key',
      action: 'add',
      chain: 'near',
      walletId: input.scope.walletId,
      accountId: input.scope.accountId,
      password: input.password,
      source: 'wallet-seed',
      answers: input.answers,
      confirmIndexes: input.confirmIndexes
    }
  }
  return {
    type: 'network/access-key',
    action: 'add',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    password: input.password,
    source: 'draft',
    draftId: input.draftId,
    answers: input.answers
  }
}

export function nearAccessKeyImportMessage(input: {
  readonly scope: NearAccessKeyScope
  readonly privateKey: string
  readonly password: string
}): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'import',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    privateKey: input.privateKey,
    password: input.password
  }
}

export function nearAccessKeyVerifyPasswordMessage(input: {
  readonly scope: NearAccessKeyScope
  readonly password: string
}): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'verify-password',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    password: input.password
  }
}

export function nearAccessKeyImportHardwareMessage(input: {
  readonly scope: NearAccessKeyScope
  readonly publicKey: string
  readonly derivationPath: string
  readonly password: string
}): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'import-hardware',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    publicKey: input.publicKey,
    derivationPath: input.derivationPath,
    password: input.password
  }
}

export function nearAccessKeyAddHardwareMessage(input: {
  readonly scope: NearAccessKeyScope
  readonly publicKey: string
  readonly derivationPath: string
  readonly password: string
}): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'add-hardware',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    publicKey: input.publicKey,
    derivationPath: input.derivationPath,
    password: input.password
  }
}

export function nearAccessKeyWalletPhraseMessage(scope: NearAccessKeyScope): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'wallet-phrase',
    chain: 'near',
    walletId: scope.walletId,
    accountId: scope.accountId
  }
}

export function nearAccessKeyExportPhraseMessage(input: {
  readonly scope: NearAccessKeyScope
  readonly publicKey: string
  readonly password: string
}): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'export-phrase',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    publicKey: input.publicKey,
    password: input.password
  }
}

export function nearAccessKeyExportMessage(input: {
  readonly scope: NearAccessKeyScope
  readonly publicKey: string
  readonly password: string
}): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'export',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    publicKey: input.publicKey,
    password: input.password
  }
}

export function nearAccessKeySetPrimaryMessage(input: {
  readonly scope: NearAccessKeyScope
  readonly publicKey: string
  readonly password: string
}): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'set-primary',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    publicKey: input.publicKey,
    password: input.password
  }
}

export function nearAccessKeyRevokeMessage(input: {
  readonly scope: NearAccessKeyScope
  readonly publicKey: string
  readonly password: string
}): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'revoke',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    publicKey: input.publicKey,
    password: input.password
  }
}

export function nearAccessKeyOpStatusMessage(input: {
  readonly scope: NearAccessKeyScope
  readonly opId: string
}): NearAccessKeyRequest {
  return {
    type: 'network/access-key',
    action: 'op-status',
    chain: 'near',
    walletId: input.scope.walletId,
    accountId: input.scope.accountId,
    opId: input.opId
  }
}

async function extensionSender(message: NearAccessKeyRequest): Promise<unknown> {
  return request(message)
}

async function sendNearAccessKey<T>(
  message: NearAccessKeyRequest,
  parse: (value: unknown) => T | null,
  send: NearAccessKeySender = extensionSender
): Promise<NearAccessKeyResult<T>> {
  try {
    const response = await send(message)
    const envelope = readEnvelope(response)
    if (!envelope) return { ok: false, messageKey: 'requestFailed' }
    if ('error' in envelope)
      return { ok: false, messageKey: nearAccessKeyMessageKey(envelope.error) }
    const value = parse(envelope.result)
    return value === null ? { ok: false, messageKey: 'requestFailed' } : { ok: true, value }
  } catch {
    return { ok: false, messageKey: 'requestFailed' }
  }
}

export function requestNearAccessKeyList(
  scope: NearAccessKeyScope,
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<ParsedNearAccessKeyList>> {
  return sendNearAccessKey(nearAccessKeyListMessage(scope), parseList, send)
}

export function requestNearAccessKeyDraft(
  input: { readonly scope: NearAccessKeyScope; readonly scheme: NearAccessKeySchemeName },
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<ParsedNearAccessKeyDraft>> {
  return sendNearAccessKey(nearAccessKeyDraftCreateMessage(input), parseDraft, send)
}

export function requestNearAccessKeyDraftDiscard(
  input: { readonly scope: NearAccessKeyScope; readonly draftId: string },
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<{ readonly discarded: true }>> {
  return sendNearAccessKey(nearAccessKeyDraftDiscardMessage(input), parseDiscard, send)
}

export function requestNearAccessKeyAdd(
  input: Parameters<typeof nearAccessKeyAddMessage>[0],
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<{ readonly opId: string }>> {
  return sendNearAccessKey(nearAccessKeyAddMessage(input), parseOp, send)
}

export function requestNearAccessKeyImport(
  input: {
    readonly scope: NearAccessKeyScope
    readonly privateKey: string
    readonly password: string
  },
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<{ readonly publicKey: string }>> {
  return sendNearAccessKey(nearAccessKeyImportMessage(input), parseImported, send)
}

export function requestNearAccessKeyVerifyPassword(
  input: { readonly scope: NearAccessKeyScope; readonly password: string },
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<{ readonly verified: true }>> {
  return sendNearAccessKey(nearAccessKeyVerifyPasswordMessage(input), parseVerified, send)
}

export function requestNearAccessKeyImportHardware(
  input: {
    readonly scope: NearAccessKeyScope
    readonly publicKey: string
    readonly derivationPath: string
    readonly password: string
  },
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<{ readonly publicKey: string }>> {
  return sendNearAccessKey(nearAccessKeyImportHardwareMessage(input), parseImported, send)
}

export function requestNearAccessKeyAddHardware(
  input: {
    readonly scope: NearAccessKeyScope
    readonly publicKey: string
    readonly derivationPath: string
    readonly password: string
  },
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<{ readonly opId: string }>> {
  return sendNearAccessKey(nearAccessKeyAddHardwareMessage(input), parseOp, send)
}

export function requestNearAccessKeyWalletPhrase(
  scope: NearAccessKeyScope,
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<ParsedNearAccessKeyDraft>> {
  return sendNearAccessKey(nearAccessKeyWalletPhraseMessage(scope), parseWalletPhrase, send)
}

export function requestNearAccessKeyExportPhrase(
  input: {
    readonly scope: NearAccessKeyScope
    readonly publicKey: string
    readonly password: string
  },
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<{ readonly words: readonly string[] }>> {
  return sendNearAccessKey(nearAccessKeyExportPhraseMessage(input), parsePhrase, send)
}

export function requestNearAccessKeyExport(
  input: {
    readonly scope: NearAccessKeyScope
    readonly publicKey: string
    readonly password: string
  },
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<{ readonly privateKey: string }>> {
  return sendNearAccessKey(nearAccessKeyExportMessage(input), parseExported, send)
}

export function requestNearAccessKeySetPrimary(
  input: {
    readonly scope: NearAccessKeyScope
    readonly publicKey: string
    readonly password: string
  },
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<ParsedSetPrimary>> {
  return sendNearAccessKey(nearAccessKeySetPrimaryMessage(input), parseSetPrimary, send)
}

export function requestNearAccessKeyRevoke(
  input: {
    readonly scope: NearAccessKeyScope
    readonly publicKey: string
    readonly password: string
  },
  send?: NearAccessKeySender
): Promise<NearAccessKeyResult<{ readonly opId: string }>> {
  return sendNearAccessKey(nearAccessKeyRevokeMessage(input), parseOp, send)
}

export type NearAccessKeyPollResult =
  | { readonly ok: true; readonly status: 'confirmed' }
  | {
      readonly ok: false
      readonly status: 'failed' | 'stopped'
      readonly messageKey: NearAccessKeyCopyKey
    }

export async function pollNearAccessKeyOperation(input: {
  readonly scope: NearAccessKeyScope
  readonly opId: string
  readonly send?: NearAccessKeySender
  readonly onPhase: (phase: NearAccessKeyOpPhaseName) => void
  readonly wait?: (ms: number) => Promise<void>
  readonly pollMs?: number
  readonly shouldContinue?: () => boolean
}): Promise<NearAccessKeyPollResult> {
  const wait = input.wait ?? delay
  const pollMs = input.pollMs ?? NEAR_ACCESS_KEY_OP_POLL_MS
  input.onPhase('adding')
  for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) {
    if (input.shouldContinue && !input.shouldContinue()) {
      return { ok: false, status: 'stopped', messageKey: 'requestFailed' }
    }
    const status = await sendNearAccessKey(
      nearAccessKeyOpStatusMessage({ scope: input.scope, opId: input.opId }),
      parseOpStatus,
      input.send
    )
    if (!status.ok) return { ok: false, status: 'failed', messageKey: status.messageKey }
    if (status.value.status === 'confirmed') return { ok: true, status: 'confirmed' }
    if (status.value.status === 'failed' || status.value.status === 'cancelled') {
      return {
        ok: false,
        status: 'failed',
        messageKey: nearAccessKeyMessageKey(status.value.failureCode ?? 'requestFailed')
      }
    }
    input.onPhase('confirming')
    await wait(pollMs)
  }
  return { ok: false, status: 'failed', messageKey: 'requestFailed' }
}

export async function submitNearAccessKeySetPrimary(input: {
  readonly scope: NearAccessKeyScope
  readonly publicKey: string
  readonly password: string
  readonly send?: NearAccessKeySender
  readonly onPhase: (phase: NearAccessKeyOpPhaseName) => void
  readonly wait?: (ms: number) => Promise<void>
  readonly shouldContinue?: () => boolean
}): Promise<NearAccessKeyPollResult> {
  const started = await requestNearAccessKeySetPrimary(input, input.send)
  if (!started.ok) return { ok: false, status: 'failed', messageKey: started.messageKey }
  if (started.value.kind === 'primary') return { ok: true, status: 'confirmed' }
  return pollNearAccessKeyOperation({
    scope: input.scope,
    opId: started.value.opId,
    send: input.send,
    onPhase: input.onPhase,
    wait: input.wait,
    shouldContinue: input.shouldContinue
  })
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

function readEnvelope(
  value: unknown
): { readonly result: unknown } | { readonly error: string } | null {
  if (!isRecord(value)) return null
  if (value.ok === false && typeof value.error === 'string' && value.error.length > 0) {
    return { error: value.error }
  }
  if (value.ok === true && 'result' in value) return { result: value.result }
  return null
}

function parseList(value: unknown): ParsedNearAccessKeyList | null {
  if (!isRecord(value)) return null
  const views = parseViews(value.views)
  const securityStatus = parseSecurity(value.securityStatus)
  const addOptions = parseAddOptions(value.addOptions)
  const otherWalletPrimaryPublicKeys = parseStringList(value.otherWalletPrimaryPublicKeys)
  if (
    !views ||
    !securityStatus ||
    !addOptions ||
    typeof value.balanceCoversAdd !== 'boolean' ||
    typeof value.accountOnChain !== 'boolean' ||
    !otherWalletPrimaryPublicKeys
  ) {
    return null
  }
  return {
    views,
    securityStatus,
    addOptions,
    balanceCoversAdd: value.balanceCoversAdd,
    accountOnChain: value.accountOnChain,
    otherWalletPrimaryPublicKeys
  }
}

function parseWalletPhrase(value: unknown): ParsedNearAccessKeyDraft | null {
  if (!isRecord(value)) return null
  const words = parseWords(value.words)
  const confirmIndexes = parseConfirmIndexes(value.confirmIndexes)
  if (!words || !confirmIndexes) return null
  return { draftId: 'wallet-seed', words, confirmIndexes }
}

function parsePhrase(value: unknown): { readonly words: readonly string[] } | null {
  if (!isRecord(value)) return null
  const words = parsePhraseWords(value.words)
  return words ? { words } : null
}

function parseDraft(value: unknown): ParsedNearAccessKeyDraft | null {
  if (!isRecord(value) || !isId(value.draftId)) return null
  const words = parseWords(value.words)
  const confirmIndexes = parseConfirmIndexes(value.confirmIndexes)
  if (!words || !confirmIndexes) return null
  return { draftId: value.draftId, words, confirmIndexes }
}

function parseDiscard(value: unknown): { readonly discarded: true } | null {
  if (!isRecord(value) || value.discarded !== true) return null
  return { discarded: true }
}

function parseOp(value: unknown): { readonly opId: string } | null {
  if (!isRecord(value) || !isId(value.opId)) return null
  return { opId: value.opId }
}

function parseVerified(value: unknown): { readonly verified: true } | null {
  if (!isRecord(value) || value.verified !== true) return null
  return { verified: true }
}

function parseImported(value: unknown): { readonly publicKey: string } | null {
  if (!isRecord(value) || !isPublicKey(value.publicKey)) return null
  return { publicKey: value.publicKey }
}

function parseExported(value: unknown): { readonly privateKey: string } | null {
  if (!isRecord(value) || typeof value.privateKey !== 'string' || value.privateKey.length === 0) {
    return null
  }
  if (value.privateKey.length > 20_000) return null
  return { privateKey: value.privateKey }
}

function parseSetPrimary(value: unknown): ParsedSetPrimary | null {
  if (!isRecord(value)) return null
  if (isPublicKey(value.primaryPublicKey)) {
    return { kind: 'primary', primaryPublicKey: value.primaryPublicKey }
  }
  if (isId(value.opId)) return { kind: 'operation', opId: value.opId }
  return null
}

function parseOpStatus(value: unknown): {
  readonly status: 'pending' | 'confirmed' | 'failed' | 'cancelled'
  readonly failureCode?: string
} | null {
  if (!isRecord(value)) return null
  const status = value.status
  if (
    status !== 'pending' &&
    status !== 'confirmed' &&
    status !== 'failed' &&
    status !== 'cancelled'
  ) {
    return null
  }
  if (value.failureCode === undefined) return { status }
  if (typeof value.failureCode !== 'string' || value.failureCode.length === 0) return null
  return { status, failureCode: value.failureCode }
}

function parseViews(value: unknown): readonly ParsedNearAccessKeyView[] | null {
  if (!Array.isArray(value)) return null
  const views: ParsedNearAccessKeyView[] = []
  for (const item of value) {
    const view = parseView(item)
    if (!view) return null
    views.push(view)
  }
  return views
}

function parseView(value: unknown): ParsedNearAccessKeyView | null {
  if (!isRecord(value)) return null
  const scheme = parseViewScheme(value.scheme)
  const permission =
    value.permission === 'full-access' || value.permission === 'function-call'
      ? value.permission
      : null
  const presence =
    value.presence === 'on-chain' ||
    value.presence === 'not-added' ||
    value.presence === 'not-on-device'
      ? value.presence
      : null
  const actions = parseActions(value.actions)
  const revoke = parseRevoke(value.revoke)
  const signer = parseSigner(value.signer)
  if (
    !scheme ||
    !isPublicKey(value.publicKey) ||
    !permission ||
    !presence ||
    typeof value.primary !== 'boolean' ||
    !actions ||
    !revoke ||
    signer === undefined
  ) {
    return null
  }
  return {
    scheme,
    publicKey: value.publicKey,
    permission,
    presence,
    primary: value.primary,
    signer,
    nearAccountId: readNearAccountId(value.localRecord),
    addedAt: readAddedAt(value.localRecord),
    actions,
    hasRecoveryPhrase: value.hasRecoveryPhrase === true,
    revoke
  }
}

function parseSigner(value: unknown): ParsedNearAccessKeySigner | null | undefined {
  if (value === null) return null
  if (!isRecord(value)) return undefined
  if (
    value.kind === 'account' ||
    value.kind === 'wallet-seed' ||
    value.kind === 'mnemonic-vault' ||
    value.kind === 'hardware'
  ) {
    return { kind: 'derived', origin: null }
  }
  if (
    value.kind === 'attached-key' &&
    (value.origin === 'generated' || value.origin === 'imported')
  ) {
    return { kind: 'attached', origin: value.origin }
  }
  return undefined
}

function parseActions(value: unknown): readonly NearAccessKeyActionName[] | null {
  if (!Array.isArray(value)) return null
  const actions: NearAccessKeyActionName[] = []
  for (const item of value) {
    if (item === 'set-primary' || item === 'export' || item === 'revoke') actions.push(item)
    else return null
  }
  return actions
}

function parseRevoke(value: unknown): ParsedNearAccessKeyView['revoke'] | null {
  if (!isRecord(value) || typeof value.allowed !== 'boolean') return null
  if (value.allowed) return { allowed: true }
  const reason = value.reason
  if (
    reason === 'primary' ||
    reason === 'no-remaining-signable-key' ||
    reason === 'hash-only' ||
    reason === 'not-on-chain' ||
    reason === 'function-call' ||
    reason === 'unsupported-key' ||
    reason === 'ledger' ||
    reason === 'pea'
  ) {
    return { allowed: false, reason }
  }
  return null
}

function parseAddOptions(value: unknown): ParsedAddOptions | null {
  if (!isRecord(value) || typeof value.available !== 'boolean') return null
  if (!value.available) {
    const reason = value.reason
    if (
      reason === 'ledger' ||
      reason === 'pea' ||
      reason === 'account-not-on-chain' ||
      reason === 'insufficient-balance'
    ) {
      return { available: false, reason }
    }
    return null
  }
  if (!Array.isArray(value.options)) return null
  const options: ParsedAddOption[] = []
  for (const item of value.options) {
    const option = parseAddOption(item)
    if (!option) return null
    options.push(option)
  }
  return options.length > 0 ? { available: true, options } : null
}

function parseAddOption(value: unknown): ParsedAddOption | null {
  if (!isRecord(value)) return null
  if (value.scheme !== 'ed25519' && value.scheme !== 'ml-dsa-65') return null
  if (value.source !== 'wallet-seed' && value.source !== 'new-mnemonic') return null
  return {
    scheme: value.scheme,
    source: value.source,
    seedUsedElsewhere: value.reason === 'wallet-seed-used-by-other-account'
  }
}

function parseSecurity(value: unknown): NearAccessKeySecurityName | null {
  if (value === 'classical' || value === 'quantum-ready' || value === 'post-quantum-protected')
    return value
  return null
}

function parseViewScheme(value: unknown): ParsedNearAccessKeyView['scheme'] | null {
  if (value === 'ed25519' || value === 'ml-dsa-65' || value === 'secp256k1') return value
  return null
}

function parseWords(value: unknown): readonly string[] | null {
  return parsePhraseWords(value, [24])
}

function parsePhraseWords(
  value: unknown,
  counts: readonly number[] = [12, 24]
): readonly string[] | null {
  const words = parseStringList(value)
  if (
    !words ||
    !counts.includes(words.length) ||
    words.some(word => word.length === 0 || /\s/.test(word))
  ) {
    return null
  }
  return words
}

function parseConfirmIndexes(value: unknown): readonly [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) return null
  const first = value[0]
  const second = value[1]
  if (!isWordIndex(first) || !isWordIndex(second) || first === second) return null
  return [first, second]
}

function parseStringList(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null
  const strings: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') return null
    strings.push(item)
  }
  return strings
}

function readNearAccountId(value: unknown): string | null {
  if (!isRecord(value) || typeof value.nearAccountId !== 'string') return null
  return value.nearAccountId
}

function readAddedAt(value: unknown): number | null {
  if (!isRecord(value) || !Object.prototype.hasOwnProperty.call(value, 'addedAt')) return null
  const addedAt = value.addedAt
  if (typeof addedAt !== 'number' || !Number.isSafeInteger(addedAt) || addedAt < 0) return null
  return addedAt
}

function isWordIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 24
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/\s/.test(value)
}

function isPublicKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4_096
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
